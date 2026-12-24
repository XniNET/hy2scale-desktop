//go:build darwin

package darwin

import (
	"crypto/sha1"
	"fmt"
	"net/netip"
	"os/exec"
	"slices"
	"strings"
	"sync"
)

// DNS is published as a network service of our own in the dynamic store:
//
//	State:/Network/Service/<id>/DNS = {
//	  ServerAddresses:                  [servers],
//	  SupplementalMatchDomains:         [domains] or [""],
//	  SupplementalMatchDomainsNoSearch: 1, or 0 with search domains,
//	}
//
// configd turns it into a supplemental resolver for the domains; the match
// domain "" makes it the default resolver (it is ordered before the primary
// service's resolver). NoSearch keeps the domains out of the search list;
// search domains are match domains without it.
//
// The key is written with SCDynamicStoreAddTemporaryValue: configd removes
// it when our session ends, including when the process dies.

type dnsStore struct {
	mu    sync.Mutex
	l     *sysLibs
	store uintptr
	// ever: every server this process has published. configd updates the
	// global DNS after a key is removed, not at once.
	ever map[netip.Addr]bool
}

func (d *dnsStore) open() error {
	if d.store != 0 {
		return nil
	}
	l, err := loadLibs()
	if err != nil {
		return err
	}
	name := l.str("hy2scale")
	defer l.Release(name)
	s := l.StoreCreate(0, name, 0, 0)
	if s == 0 {
		return fmt.Errorf("SCDynamicStoreCreate: %w", l.scErr())
	}
	d.l, d.store = l, s
	return nil
}

// serviceID derives a stable service ID (UUID form) for a utun name.
func serviceID(ifname string) string {
	h := sha1.Sum([]byte("hy2scale-desktop/dns/" + ifname))
	h[6] = h[6]&0x0f | 0x50
	h[8] = h[8]&0x3f | 0x80
	return strings.ToUpper(fmt.Sprintf("%x-%x-%x-%x-%x", h[0:4], h[4:6], h[6:8], h[8:10], h[10:16]))
}

func dnsKey(ifname string) string {
	return "State:/Network/Service/" + serviceID(ifname) + "/DNS"
}

func normDomains(ds []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, d := range ds {
		d = strings.ToLower(strings.Trim(strings.TrimSpace(d), "."))
		if d == "" || seen[d] {
			continue
		}
		seen[d] = true
		out = append(out, d)
	}
	return out
}

// sync makes the service's DNS key match servers/domains/search (no
// servers = no key) and reports whether it changed anything. The search
// domains are matched as well; with any, so are all domains searched.
func (d *dnsStore) sync(ifname string, servers []netip.Addr, domains, search []string) (bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(servers) == 0 && d.store == 0 {
		return false, nil
	}
	if err := d.open(); err != nil {
		return false, err
	}
	l := d.l
	key := l.str(dnsKey(ifname))
	defer l.Release(key)
	cur := l.StoreCopyValue(d.store, key)
	if cur != 0 {
		defer l.Release(cur)
	}
	if len(servers) == 0 {
		if cur == 0 {
			return false, nil
		}
		if l.StoreRemoveValue(d.store, key) == 0 {
			return false, fmt.Errorf("remove %s: %w", dnsKey(ifname), l.scErr())
		}
		return true, nil
	}
	addrs := make([]string, len(servers))
	for i, a := range servers {
		addrs[i] = a.Unmap().String()
	}
	match := normDomains(domains)
	if len(match) == 0 {
		match = []string{""}
	}
	noSearch := int32(1)
	for _, s := range normDomains(search) {
		noSearch = 0
		if !slices.Contains(match, s) {
			match = append(match, s)
		}
	}
	if d.ever == nil {
		d.ever = map[netip.Addr]bool{}
	}
	// Recorded before the write, so that a key that may exist is never
	// mistaken for the uplink's.
	for _, a := range servers {
		d.ever[a.Unmap()] = true
	}
	want := l.dict(map[string]uintptr{
		"ServerAddresses":                  l.strArray(addrs),
		"SupplementalMatchDomains":         l.strArray(match),
		"SupplementalMatchDomainsNoSearch": l.int32(noSearch),
	})
	defer l.Release(want)
	if cur != 0 && l.Equal(cur, want) != 0 {
		return false, nil
	}
	if cur != 0 {
		// A temporary value can only be added for a key that does not
		// exist; overwriting with SetValue would make it permanent.
		l.StoreRemoveValue(d.store, key)
	}
	if l.StoreAddTemporaryValue(d.store, key, want) == 0 {
		return true, fmt.Errorf("add %s: %w", dnsKey(ifname), l.scErr())
	}
	return true, nil
}

// globalDNS returns the current State:/Network/Global/DNS servers (used to
// detect changes when notifications are unavailable).
func (d *dnsStore) globalDNS() (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.open(); err != nil {
		return "", err
	}
	l := d.l
	key := l.str("State:/Network/Global/DNS")
	defer l.Release(key)
	v := l.StoreCopyValue(d.store, key)
	if v == 0 {
		return "", nil
	}
	defer l.Release(v)
	k := l.str("ServerAddresses")
	defer l.Release(k)
	return strings.Join(l.strings(l.DictionaryGetValue(v, k)), ","), nil
}

// uplinkDNS reads the resolvers of the primary network service from its
// own DNS keys (Setup: overrides State:, as configd merges them). The
// global DNS configuration is only a fallback: configd derives it from
// the resolvers in effect, which include ours while it is installed.
// Resolvers this process publishes or has published are left out, and a
// source made only of them is skipped.
func (d *dnsStore) uplinkDNS() ([]netip.Addr, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.open(); err != nil {
		return nil, err
	}
	var sources []string
	if id := d.primaryService(); id != "" {
		sources = append(sources,
			"Setup:/Network/Service/"+id+"/DNS",
			"State:/Network/Service/"+id+"/DNS")
	}
	sources = append(sources, "State:/Network/Global/DNS")
	for _, src := range sources {
		var out []netip.Addr
		for _, s := range d.serverAddresses(src) {
			a, err := netip.ParseAddr(s)
			if err != nil || d.ever[a.Unmap()] {
				continue
			}
			out = append(out, a.Unmap())
		}
		if len(out) > 0 {
			return out, nil
		}
	}
	return nil, nil
}

// primaryService returns the ID of the primary IPv4 service, else IPv6.
func (d *dnsStore) primaryService() string {
	l := d.l
	k := l.str("PrimaryService")
	defer l.Release(k)
	for _, g := range []string{"State:/Network/Global/IPv4", "State:/Network/Global/IPv6"} {
		key := l.str(g)
		v := l.StoreCopyValue(d.store, key)
		l.Release(key)
		if v == 0 {
			continue
		}
		id, ok := l.goStr(l.DictionaryGetValue(v, k))
		l.Release(v)
		if ok && id != "" {
			return id
		}
	}
	return ""
}

// serverAddresses reads ServerAddresses of a DNS dictionary key.
func (d *dnsStore) serverAddresses(key string) []string {
	l := d.l
	kr := l.str(key)
	defer l.Release(kr)
	v := l.StoreCopyValue(d.store, kr)
	if v == 0 {
		return nil
	}
	defer l.Release(v)
	k := l.str("ServerAddresses")
	defer l.Release(k)
	return l.strings(l.DictionaryGetValue(v, k))
}

func flushDNSCache() error {
	var errs []string
	if out, err := exec.Command("/usr/bin/dscacheutil", "-flushcache").CombinedOutput(); err != nil {
		errs = append(errs, fmt.Sprintf("dscacheutil: %v %s", err, strings.TrimSpace(string(out))))
	}
	if out, err := exec.Command("/usr/bin/killall", "-HUP", "mDNSResponder").CombinedOutput(); err != nil {
		errs = append(errs, fmt.Sprintf("killall mDNSResponder: %v %s", err, strings.TrimSpace(string(out))))
	}
	if len(errs) > 0 {
		return fmt.Errorf("flush DNS cache: %s", strings.Join(errs, "; "))
	}
	return nil
}
