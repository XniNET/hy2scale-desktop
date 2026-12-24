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
	tunnels := map[winipcfg.LUID]string{} // "" when it is no tunnel
	for i := range rows {
		row := &rows[i]
		if own[row.InterfaceLUID] {
			continue
		}
		if row.DestinationPrefix.PrefixLength <= 8 {
			name, seen := tunnels[row.InterfaceLUID]
			if !seen {
				name = otherTunnel(row.InterfaceLUID)
				tunnels[row.InterfaceLUID] = name
			}
			h.AddTunnelRoute(name, row.DestinationPrefix.Prefix())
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

// otherTunnel names an interface that is up and a tunnel or a user-mode
// virtual adapter (wintun); "" for any other.
func otherTunnel(luid winipcfg.LUID) string {
	row, err := luid.Interface()
	if err != nil || row.OperStatus != winipcfg.IfOperStatusUp {
		return ""
	}
	switch row.Type {
	case winipcfg.IfTypeTunnel, winipcfg.IfTypePropVirtual:
		return row.Alias()
	}
	return ""
}

// OnLink lists the networks of the other interfaces' addresses.
func (p *plat) OnLink() ([]netip.Prefix, error) {
	p.mu.Lock()
	own := map[int]bool{}
	for t := range p.tuns {
		own[t.index] = true
	}
	p.mu.Unlock()
	return platform.ConnectedNetworks(func(index int) bool { return own[index] })
}
