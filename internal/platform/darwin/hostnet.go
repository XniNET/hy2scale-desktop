//go:build darwin

package darwin

import (
	"github.com/xninet/hy2scale-desktop/internal/platform"
)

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
		h.AddPrefix(r.dst)
		if r.gw != nil {
			if a, ok := toAddr(r.gw); ok {
				h.AddGateway(a)
			}
		}
	}
	return h, nil
}
