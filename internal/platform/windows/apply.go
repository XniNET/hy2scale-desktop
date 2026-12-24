//go:build windows

package windows

import (
	"errors"
	"fmt"
	"net/netip"
	"slices"

	"golang.org/x/sys/windows"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

const (
	// ifMetric is the adapter's interface metric for both families. The
	// lowest value makes our routes win ties with other interfaces' routes
	// for the same prefix and puts our resolvers first.
	ifMetric = 0
	// routeMetric is the metric of the routes Apply installs.
	routeMetric = 0
	// groupMetric is the metric of the adapter's own multicast and limited
	// broadcast routes. With the interface's lowest metric they would win
	// over the LAN's, and a program that picks no interface (discovery of
	// printers, screens, games) would no longer reach the LAN.
	groupMetric = 9000
	minMTU6     = 1280
)

var procFlushIpPathTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("FlushIpPathTable")

// syncInterface sets the per-family interface parameters: fixed metric,
// MTU, and for IPv6 no duplicate address detection and no router
// discovery (nothing answers on the other side of the adapter).
func syncInterface(t *tun) (bool, error) {
	changed := false
	var errs []error
	for _, fam := range []winipcfg.AddressFamily{windows.AF_INET, windows.AF_INET6} {
		row, err := t.luid.IPInterface(fam)
		if err != nil {
			if fam == windows.AF_INET6 && errors.Is(err, windows.ERROR_NOT_FOUND) {
				continue // IPv6 unbound from the adapter
			}
			errs = append(errs, fmt.Errorf("interface %s family %d: %w", t.name, fam, err))
			continue
		}
		mtu := uint32(t.mtu.Load())
		if fam == windows.AF_INET6 && mtu < minMTU6 {
			mtu = row.NLMTU // IPv6 cannot run below 1280; leave it
		}
		ok := !row.UseAutomaticMetric && row.Metric == ifMetric && row.NLMTU == mtu
		if fam == windows.AF_INET6 {
			ok = ok && row.DadTransmits == 0 && row.RouterDiscoveryBehavior == winipcfg.RouterDiscoveryDisabled
		}
		if ok {
			continue
		}
		row.UseAutomaticMetric = false
		row.Metric = ifMetric
		row.NLMTU = mtu
		if fam == windows.AF_INET {
			row.SitePrefixLength = 0 // must be 0 for IPv4 in SetIpInterfaceEntry
		} else {
			row.DadTransmits = 0
			row.RouterDiscoveryBehavior = winipcfg.RouterDiscoveryDisabled
		}
		if err := row.Set(); err != nil {
			errs = append(errs, fmt.Errorf("interface %s family %d: set: %w", t.name, fam, err))
			continue
		}
		changed = true
	}
	return changed, errors.Join(errs...)
}

// managedAddr reports whether an address on our adapter is ours to
// manage: link-local ones belong to the system.
func managedAddr(a netip.Addr) bool {
	return !a.IsLinkLocalUnicast()
}

// addressOwner is the name of another adapter that has address a ("" if
// none does).
func addressOwner(rows []winipcfg.MibUnicastIPAddressRow, a netip.Addr, self winipcfg.LUID) string {
	for i := range rows {
		if rows[i].InterfaceLUID == self || rows[i].Address.Addr().Unmap() != a {
			continue
		}
		if row, err := rows[i].InterfaceLUID.Interface(); err == nil && row.Alias() != "" {
			return row.Alias()
		}
		return "unknown"
	}
	return ""
}

// syncAddrs makes the adapter's addresses equal to want.
func syncAddrs(t *tun, want []netip.Prefix, r *platform.Report) error {
	rows, err := winipcfg.GetUnicastIPAddressTable(windows.AF_UNSPEC)
	if err != nil {
		return fmt.Errorf("addresses: %w", err)
	}
	have := map[netip.Prefix]bool{}
	for i := range rows {
		if rows[i].InterfaceLUID != t.luid {
			continue
		}
		a := rows[i].Address.Addr().Unmap()
		if !managedAddr(a) {
			continue
		}
		have[netip.PrefixFrom(a, int(rows[i].OnLinkPrefixLength))] = true
	}
	wantSet := map[netip.Prefix]bool{}
	for _, p := range want {
		p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits())
		if p.IsValid() {
			wantSet[p] = true
		}
	}
	var errs []error
	// Remove first: the same address with another prefix length must go
	// before it can be added again.
	for _, p := range sortedPrefixes(have) {
		if wantSet[p] {
			continue
		}
		if err := t.luid.DeleteIPAddress(p); err != nil && !errors.Is(err, windows.ERROR_NOT_FOUND) {
			errs = append(errs, fmt.Errorf("address %s: delete: %w", p, err))
			continue
		}
		r.RemovedAddrs = append(r.RemovedAddrs, p)
	}
	for _, p := range sortedPrefixes(wantSet) {
		if have[p] {
			continue
		}
		if err := t.luid.AddIPAddress(p); err != nil && !errors.Is(err, windows.ERROR_OBJECT_ALREADY_EXISTS) {
			errs = append(errs, fmt.Errorf("address %s: add: %w", p, err))
			continue
		} else if err != nil {
			// "already exists" for an address not on this adapter: another
			// adapter has it (another VPN's), and Windows keeps ours off
			if other := addressOwner(rows, p.Addr(), t.luid); other != "" {
				errs = append(errs, fmt.Errorf("address %s is in use on another network adapter (%s)", p.Addr(), other))
				continue
			}
		}
		r.AddedAddrs = append(r.AddedAddrs, p)
	}
	return errors.Join(errs...)
}

// syncRoutes makes the static (NetMgmt) routes on the adapter equal to
// want. Routes the system derives from addresses (Local) are left alone.
// Every route is bound to the adapter, so it goes away with it.
func syncRoutes(t *tun, want []netip.Prefix, r *platform.Report) error {
	rows, err := winipcfg.GetIPForwardTable2(windows.AF_UNSPEC)
	if err != nil {
		return fmt.Errorf("routes: %w", err)
	}
	have := map[netip.Prefix]bool{}
	present := map[netip.Prefix]bool{} // any protocol: already routed into the adapter
	other := map[netip.Prefix]winipcfg.LUID{}
	for i := range rows {
		p := rows[i].DestinationPrefix.Prefix()
		p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits())
		if rows[i].InterfaceLUID != t.luid {
			if !special(p) {
				other[p] = rows[i].InterfaceLUID
			}
			continue
		}
		present[p] = true
		if rows[i].Protocol == winipcfg.RouteProtocolNetMgmt {
			have[p] = true
		}
	}
	wantSet := map[netip.Prefix]bool{}
	for _, p := range want {
		p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits()).Masked()
		if p.IsValid() {
			wantSet[p] = true
		}
	}
	r.Shadowed = shadowedRoutes(t.luid, rows, wantSet)
	var errs []error
	regrouped := false
	for i := range rows {
		row := &rows[i]
		p := row.DestinationPrefix.Prefix()
		if row.InterfaceLUID != t.luid || row.Protocol == winipcfg.RouteProtocolNetMgmt ||
			row.Metric == groupMetric || !group(p) {
			continue
		}
		row.Metric = groupMetric
		if err := row.Set(); err != nil && !errors.Is(err, windows.ERROR_NOT_FOUND) {
			errs = append(errs, fmt.Errorf("route %s: metric: %w", p, err))
		} else {
			regrouped = true
		}
	}
	if regrouped {
		// the system goes on using the paths it chose by the old metrics
		for _, family := range []uintptr{windows.AF_INET, windows.AF_INET6} {
			if procFlushIpPathTable.Find() == nil {
				procFlushIpPathTable.Call(family)
			}
		}
	}
	for _, p := range sortedPrefixes(have) {
		if wantSet[p] {
			continue
		}
		if err := t.luid.DeleteRoute(p, unspecified(p)); err != nil && !errors.Is(err, windows.ERROR_NOT_FOUND) {
			errs = append(errs, fmt.Errorf("route %s: delete: %w", p, err))
			continue
		}
		r.RemovedRoutes = append(r.RemovedRoutes, p)
	}
	for _, p := range sortedPrefixes(wantSet) {
		if have[p] {
			continue
		}
		if l, ok := other[p]; ok && !present[p] {
			errs = append(errs, fmt.Errorf("route %s: add: already routed to interface %s", p, ifaceName(l)))
			continue
		}
		err := t.luid.AddRoute(p, unspecified(p), routeMetric)
		if errors.Is(err, windows.ERROR_OBJECT_ALREADY_EXISTS) && present[p] {
			continue // the system's own route for an address prefix already does it
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("route %s: add: %w", p, err))
			continue
		}
		r.AddedRoutes = append(r.AddedRoutes, p)
	}
	return errors.Join(errs...)
}

// special reports destinations the system puts on every interface by
// itself (multicast, IPv6 link-local, limited broadcast); another
// interface having them is no conflict.
func special(p netip.Prefix) bool {
	a := p.Addr()
	return a.IsMulticast() || (a.Is6() && a.IsLinkLocalUnicast()) ||
		a == netip.AddrFrom4([4]byte{255, 255, 255, 255})
}

// group reports the multicast range and the limited broadcast address.
func group(p netip.Prefix) bool {
	a := p.Addr().Unmap()
	return a.IsMulticast() || a == netip.AddrFrom4([4]byte{255, 255, 255, 255})
}

// ifaceName names an interface for an error message.
func ifaceName(l winipcfg.LUID) string {
	if row, err := l.Interface(); err == nil {
		return fmt.Sprintf("%q (#%d)", row.Alias(), row.InterfaceIndex)
	}
	return fmt.Sprintf("LUID %#x", uint64(l))
}

func unspecified(p netip.Prefix) netip.Addr {
	if p.Addr().Is4() {
		return netip.IPv4Unspecified()
	}
	return netip.IPv6Unspecified()
}

func sortedPrefixes(m map[netip.Prefix]bool) []netip.Prefix {
	r := make([]netip.Prefix, 0, len(m))
	for p := range m {
		r = append(r, p)
	}
	slices.SortFunc(r, func(a, b netip.Prefix) int {
		if c := a.Addr().Compare(b.Addr()); c != 0 {
			return c
		}
		return a.Bits() - b.Bits()
	})
	return r
}

// apply reconciles everything for one tun. Each part runs even when an
// earlier one failed; the errors are joined.
func (p *plat) apply(t *tun, st *tunState, c platform.Config) (platform.Report, error) {
	var r platform.Report
	var errs []error
	mtu := c.MTU
	if mtu <= 0 {
		mtu = t.openMTU
	}
	t.mtu.Store(int32(mtu))
	ifChanged, err := syncInterface(t)
	if err != nil {
		errs = append(errs, err)
	}
	r.InterfaceChanged = ifChanged
	if err := syncAddrs(t, c.Addrs, &r); err != nil {
		errs = append(errs, err)
	}
	if err := syncRoutes(t, c.Routes, &r); err != nil {
		errs = append(errs, err)
	}

	// DNS: without domains the resolvers go on the adapter (all queries);
	// with domains only NRPT rules point those names at them.
	var ifDNS []netip.Addr
	if len(c.DNSDomains) == 0 {
		ifDNS = c.DNS
	}
	dnsChanged, err := syncInterfaceDNS(t, ifDNS, c.DNSSearch)
	if err != nil {
		errs = append(errs, err)
	}
	nrptChanged, err := syncNRPT(nrptKeyPrefix(t), wantNRPT(c))
	if err != nil {
		errs = append(errs, err)
	}
	if dnsChanged || nrptChanged {
		r.DNSChanged = true
		refreshResolver()
	}

	fwChanged, err := syncFirewall(st, c)
	if err != nil {
		errs = append(errs, err)
	}
	r.FirewallChanged = fwChanged
	r.InterfaceRecovered = t.recovered.Swap(false)
	r.InterfaceChanged = r.InterfaceChanged || r.InterfaceRecovered
	return r, errors.Join(errs...)
}

// syncFirewall keeps the DNS block session in line with c. A session that
// lost a filter, or that allows other servers, is replaced by a new one
// before the old one is closed, so the block has no gap.
func syncFirewall(st *tunState, c platform.Config) (bool, error) {
	want := c.BlockOtherDNS && len(c.DNS) > 0
	if !want {
		if st.block == nil {
			return false, nil
		}
		st.block.close()
		st.block = nil
		return true, nil
	}
	if st.block != nil && sameAddrs(st.block.allowed, c.DNS) && st.block.intact() {
		return false, nil
	}
	nb, err := openDNSBlock(c.DNS)
	if err != nil {
		return false, fmt.Errorf("firewall: %w", err)
	}
	st.block.close()
	st.block = nb
	return true, nil
}
