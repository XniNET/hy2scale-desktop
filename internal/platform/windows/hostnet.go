//go:build windows

package windows

import (
	"net/netip"

	"golang.org/x/sys/windows"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

// HostNetworks reads every route not on a Tun opened here: its destination
// and its next hop when that is an address.
func (p *plat) HostNetworks() (platform.HostNetworks, error) {
	var h platform.HostNetworks
	p.mu.Lock()
	own := map[winipcfg.LUID]bool{}
	for t := range p.tuns {
		own[t.luid] = true
	}
	p.mu.Unlock()
	rows, err := winipcfg.GetIPForwardTable2(windows.AF_UNSPEC)
	if err != nil {
		return h, err
	}
	for i := range rows {
		row := &rows[i]
		if own[row.InterfaceLUID] {
			continue
		}
		dst := row.DestinationPrefix.Prefix().Masked()
		if special(dst) {
			continue
		}
		h.AddPrefix(dst)
		h.AddGateway(row.NextHop.Addr())
	}
	return h, nil
}

// OnLink lists the on-link networks of the other interfaces: routes with
// no next hop that are neither a default route nor a single address (and
// not multicast, link-local or broadcast).
func (p *plat) OnLink() ([]netip.Prefix, error) {
	p.mu.Lock()
	own := map[winipcfg.LUID]bool{}
	for t := range p.tuns {
		own[t.luid] = true
	}
	p.mu.Unlock()
	rows, err := winipcfg.GetIPForwardTable2(windows.AF_UNSPEC)
	if err != nil {
		return nil, err
	}
	seen := map[netip.Prefix]bool{}
	for i := range rows {
		row := &rows[i]
		if own[row.InterfaceLUID] || !row.NextHop.Addr().IsUnspecified() {
			continue
		}
		dst := row.DestinationPrefix.Prefix()
		dst = netip.PrefixFrom(dst.Addr().Unmap(), dst.Bits()).Masked()
		if !dst.IsValid() || dst.Bits() == 0 || dst.IsSingleIP() || special(dst) ||
			dst.Addr().IsLoopback() || dst.Addr().IsLinkLocalUnicast() {
			continue
		}
		seen[dst] = true
	}
	return sortedPrefixes(seen), nil
}
