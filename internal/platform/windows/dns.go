//go:build windows

package windows

import (
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

const (
	tcpipIfKey  = `SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\`
	tcpip6IfKey = `SYSTEM\CurrentControlSet\Services\Tcpip6\Parameters\Interfaces\`
	// nrptBase holds the local Name Resolution Policy Table. Rules set by
	// group policy live elsewhere and, when present, take precedence.
	nrptBase   = `SYSTEM\CurrentControlSet\Services\Dnscache\Parameters\DnsPolicyConfig`
	nrptPrefix = "hy2scale-"
	// nrptMaxNames bounds the namespaces in one rule.
	nrptMaxNames = 50
	// nrptGenericServers: ConfigOptions flag "use GenericDNSServers".
	nrptGenericServers = 0x8
)

var (
	moddnsapi                  = windows.NewLazySystemDLL("dnsapi.dll")
	procDnsFlushResolverCache  = moddnsapi.NewProc("DnsFlushResolverCache")
	modadvapi32                = windows.NewLazySystemDLL("advapi32.dll")
	procRegCreateKeyExW        = modadvapi32.NewProc("RegCreateKeyExW")
	errNoDNSResolverCacheFlush = errors.New("DnsFlushResolverCache failed")
)

func flushDNSCache() error {
	if err := procDnsFlushResolverCache.Find(); err != nil {
		return err
	}
	r, _, err := procDnsFlushResolverCache.Call()
	if r == 0 {
		if err != nil && err != windows.ERROR_SUCCESS {
			return fmt.Errorf("%w: %v", errNoDNSResolverCacheFlush, err)
		}
		return errNoDNSResolverCacheFlush
	}
	return nil
}

// refreshResolver makes the DNS Client service pick up changed settings:
// it flushes the cache and sends the service a parameter-change control
// (refused on some versions; the service also watches its registry).
func refreshResolver() {
	flushDNSCache()
	scm, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return
	}
	defer windows.CloseServiceHandle(scm)
	name, _ := windows.UTF16PtrFromString("Dnscache")
	s, err := windows.OpenService(scm, name, windows.SERVICE_PAUSE_CONTINUE)
	if err != nil {
		return
	}
	defer windows.CloseServiceHandle(s)
	var st windows.SERVICE_STATUS
	windows.ControlService(s, windows.SERVICE_CONTROL_PARAMCHANGE, &st)
}

func familyAddrs(addrs []netip.Addr, v6 bool) []netip.Addr {
	var r []netip.Addr
	for _, a := range addrs {
		a = a.Unmap()
		if a.IsValid() && a.Is6() == v6 {
			r = append(r, a)
		}
	}
	return r
}

// setInterfaceDNS sets the resolvers and search domains of one family on
// the interface and turns off its DNS registration (the adapter's address
// must not end up in the domain's DNS).
func setInterfaceDNS(guid windows.GUID, v6 bool, servers []netip.Addr, search []string, extra uint64) error {
	var list []string
	for _, s := range familyAddrs(servers, v6) {
		list = append(list, s.String())
	}
	ns, err := windows.UTF16PtrFromString(strings.Join(list, ","))
	if err != nil {
		return err
	}
	sl, err := windows.UTF16PtrFromString(strings.Join(search, ","))
	if err != nil {
		return err
	}
	st := &winipcfg.DnsInterfaceSettings{
		Version:    winipcfg.DnsInterfaceSettingsVersion1,
		Flags:      winipcfg.DnsInterfaceSettingsFlagNameserver | winipcfg.DnsInterfaceSettingsFlagSearchList | extra,
		NameServer: ns,
		SearchList: sl,
	}
	if v6 {
		st.Flags |= winipcfg.DnsInterfaceSettingsFlagIPv6
	} else {
		st.Flags |= winipcfg.DnsInterfaceSettingsFlagRegistrationEnabled | winipcfg.DnsInterfaceSettingsFlagRegisterAdapterName
	}
	return winipcfg.SetInterfaceDnsSettings(guid, st)
}

// readInterfaceDNS reads the configured (not the effective) resolvers and
// search domains of one family from the interface's registry key.
func readInterfaceDNS(guid windows.GUID, v6 bool) ([]netip.Addr, []string, error) {
	base := tcpipIfKey
	if v6 {
		base = tcpip6IfKey
	}
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, base+guid.String(), registry.QUERY_VALUE)
	if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	defer k.Close()
	s, _, err := k.GetStringValue("NameServer")
	if err != nil && !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return nil, nil, err
	}
	search, _, err := k.GetStringValue("SearchList")
	if err != nil && !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return nil, nil, err
	}
	split := func(c rune) bool { return c == ',' || c == ' ' || c == ';' }
	var r []netip.Addr
	for _, f := range strings.FieldsFunc(s, split) {
		if a, err := netip.ParseAddr(f); err == nil {
			r = append(r, a.Unmap())
		}
	}
	return r, strings.FieldsFunc(search, split), nil
}

// registrationEnabled reports whether the adapter registers its addresses
// in DNS.
func registrationEnabled(luid winipcfg.LUID) (bool, error) {
	as, err := winipcfg.GetAdaptersAddresses(windows.AF_UNSPEC,
		winipcfg.GAAFlagSkipUnicast|winipcfg.GAAFlagSkipAnycast|winipcfg.GAAFlagSkipMulticast|winipcfg.GAAFlagSkipDNSServer|winipcfg.GAAFlagIncludeAllInterfaces)
	if err != nil {
		return false, err
	}
	for _, a := range as {
		if a.LUID == luid {
			return a.Flags&(winipcfg.IPAAFlagDdnsEnabled|winipcfg.IPAAFlagRegisterAdapterSuffix) != 0, nil
		}
	}
	return false, nil
}

// initInterfaceDNS clears any resolvers left on the adapter's GUID and
// turns off DNS registration and LLMNR on it.
func initInterfaceDNS(t *tun) error {
	for _, v6 := range []bool{false, true} {
		extra := uint64(winipcfg.DnsInterfaceSettingsFlagEnableLLMNR) // EnableLLMNR = 0
		if err := setInterfaceDNS(t.guid, v6, nil, nil, extra); err != nil {
			// Older builds may refuse the LLMNR flag; retry without it.
			if err := setInterfaceDNS(t.guid, v6, nil, nil, 0); err != nil && !v6 {
				return fmt.Errorf("dns: init %s: %w", t.name, err)
			}
		}
	}
	return nil
}

// syncInterfaceDNS makes the adapter's resolvers and search domains equal
// to want and search.
func syncInterfaceDNS(t *tun, want []netip.Addr, search []string) (bool, error) {
	changed := false
	var errs []error
	reg, err := registrationEnabled(t.luid)
	if err != nil {
		errs = append(errs, err)
	}
	for _, v6 := range []bool{false, true} {
		w := familyAddrs(want, v6)
		have, searched, err := readInterfaceDNS(t.guid, v6)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if slices.Equal(have, w) && slices.Equal(searched, search) && (v6 || !reg) {
			continue
		}
		if err := setInterfaceDNS(t.guid, v6, w, search, 0); err != nil {
			if v6 && len(w) == 0 {
				continue // IPv6 unbound from the adapter: nothing to clear
			}
			errs = append(errs, fmt.Errorf("dns: set %s: %w", t.name, err))
			continue
		}
		changed = true
	}
	return changed, errors.Join(errs...)
}

// nrptRule is one NRPT rule as stored in the registry.
type nrptRule struct {
	names   []string
	servers string
}

func nrptKeyPrefix(t *tun) string {
	return nrptPrefix + strings.Trim(t.guid.String(), "{}") + "-"
}

// wantNRPT turns the configured domains into rules that send them (and
// their subdomains) to servers.
func wantNRPT(c platform.Config) []nrptRule {
	if len(c.DNSDomains) == 0 || len(c.DNS) == 0 {
		return nil
	}
	var names []string
	seen := map[string]bool{}
	for _, d := range c.DNSDomains {
		d = strings.Trim(strings.ToLower(strings.TrimSpace(d)), ".")
		if d == "" || seen[d] {
			continue
		}
		seen[d] = true
		names = append(names, d, "."+d) // the name itself and its subdomains
	}
	if len(names) == 0 {
		return nil
	}
	var servers []string
	for _, a := range c.DNS {
		servers = append(servers, a.Unmap().String())
	}
	var rules []nrptRule
	for len(names) > 0 {
		n := min(len(names), nrptMaxNames)
		rules = append(rules, nrptRule{names: names[:n], servers: strings.Join(servers, ";")})
		names = names[n:]
	}
	return rules
}

func nrptMatches(base registry.Key, key string, r nrptRule) bool {
	k, err := registry.OpenKey(base, key, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	names, _, err := k.GetStringsValue("Name")
	if err != nil || !slices.Equal(names, r.names) {
		return false
	}
	servers, _, err := k.GetStringValue("GenericDNSServers")
	if err != nil || servers != r.servers {
		return false
	}
	opts, _, err := k.GetIntegerValue("ConfigOptions")
	if err != nil || opts != nrptGenericServers {
		return false
	}
	ver, _, err := k.GetIntegerValue("Version")
	return err == nil && ver == 2
}

// createVolatileKey creates (or opens) a subkey that the system drops at
// the next boot, so a rule left by a killed process does not outlive the
// session even if no later run removes it.
func createVolatileKey(base registry.Key, path string) (registry.Key, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	if err := procRegCreateKeyExW.Find(); err != nil {
		return 0, err
	}
	const regOptionVolatile = 1
	var h windows.Handle
	var disp uint32
	r, _, _ := procRegCreateKeyExW.Call(uintptr(base), uintptr(unsafe.Pointer(p)), 0, 0,
		regOptionVolatile, uintptr(registry.ALL_ACCESS), 0,
		uintptr(unsafe.Pointer(&h)), uintptr(unsafe.Pointer(&disp)))
	if r != 0 {
		return 0, windows.Errno(r)
	}
	return registry.Key(h), nil
}

func writeNRPT(base registry.Key, key string, r nrptRule) error {
	k, err := createVolatileKey(base, key)
	if err != nil {
		return err
	}
	defer k.Close()
	for _, e := range []error{
		k.SetDWordValue("Version", 2),
		k.SetStringsValue("Name", r.names),
		k.SetStringValue("GenericDNSServers", r.servers),
		k.SetDWordValue("ConfigOptions", nrptGenericServers),
		k.SetStringValue("IPSECCARestriction", ""),
		k.SetStringValue("Comment", "hy2scale"),
		k.SetStringValue("DisplayName", ""),
	} {
		if e != nil {
			return e
		}
	}
	return nil
}

// syncNRPT makes the rules whose key starts with prefix equal to want.
func syncNRPT(prefix string, want []nrptRule) (bool, error) {
	base, _, err := registry.CreateKey(registry.LOCAL_MACHINE, nrptBase,
		registry.ENUMERATE_SUB_KEYS|registry.QUERY_VALUE|registry.CREATE_SUB_KEY|registry.SET_VALUE)
	if err != nil {
		return false, fmt.Errorf("nrpt: %w", err)
	}
	defer base.Close()
	subs, err := base.ReadSubKeyNames(-1)
	if err != nil {
		return false, fmt.Errorf("nrpt: %w", err)
	}
	changed := false
	var errs []error
	keep := map[string]bool{}
	for i, r := range want {
		key := prefix + strconv.Itoa(i)
		keep[strings.ToLower(key)] = true
		if nrptMatches(base, key, r) {
			continue
		}
		registry.DeleteKey(base, key) // a key with stale values may be non-volatile
		if err := writeNRPT(base, key, r); err != nil {
			errs = append(errs, fmt.Errorf("nrpt: write %s: %w", key, err))
			continue
		}
		changed = true
	}
	for _, s := range subs {
		if !strings.HasPrefix(strings.ToLower(s), strings.ToLower(prefix)) || keep[strings.ToLower(s)] {
			continue
		}
		if err := registry.DeleteKey(base, s); err != nil && !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
			errs = append(errs, fmt.Errorf("nrpt: delete %s: %w", s, err))
			continue
		}
		changed = true
	}
	return changed, errors.Join(errs...)
}
