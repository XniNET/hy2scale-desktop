//go:build darwin

package darwin

import (
	"net"
	"net/netip"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

// MDNSResponder: mDNSResponder takes no part on point-to-point interfaces,
// which every utun is; asked over loopback, it tells what this Mac has.
func (p *darwinPlatform) MDNSResponder() string { return "127.0.0.1:5353" }

// OnLink lists the networks of the other interfaces' addresses: the capture
// guard leaves them alone (their routes keep that traffic off the Tun).
func (p *darwinPlatform) OnLink() ([]netip.Prefix, error) {
	return platform.ConnectedNetworks(func(index int) bool {
		_, own := p.tuns.Load(index)
		return own
	})
}

// HostNetworks reads every route not on a Tun opened here: its destination
// (cloned and link-layer entries left out) and its gateway when that is an
// address.
func (p *darwinPlatform) HostNetworks() (platform.HostNetworks, error) {
	var h platform.HostNetworks
	routes, err := dumpRoutes(0)
	if err != nil {
		return h, err
	}
	for _, r := range routes {
		if _, own := p.tuns.Load(r.index); own || r.cloned() || special(r.dst) {
			continue
		}
		if r.dst.Bits() <= 8 && !r.scoped() {
			if ifi, err := net.InterfaceByIndex(r.index); err == nil && tunnelLike(ifi.Name) && ifi.Flags&net.FlagLoopback == 0 {
				h.AddTunnelRoute(ifi.Name, r.dst)
			}
		}
		h.AddPrefix(r.dst)
		if r.gw != nil {
			if a, ok := toAddr(r.gw); ok {
				h.AddGateway(a)
			}
		}
	}
	return h, nil
}
