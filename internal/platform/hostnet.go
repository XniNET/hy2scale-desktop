package platform

import (
	"net/netip"
	"slices"
)

// HostReader is implemented by platforms that can read the host's networks
// from the routing table: what a member exit on this device must refuse
// (core reads only interface addresses outside Linux).
type HostReader interface {
	// HostNetworks reports the destination of every route except those on
	// this process's own Tuns, and every gateway those routes point at.
	HostNetworks() (HostNetworks, error)
}

// OnLinkReader is implemented by platforms that can list the networks
// attached to the host's other interfaces (on-link routes, not on this
// process's Tuns). Traffic to them takes those interfaces, not a Tun's
// wider routes, so the capture guard leaves them alone.
type OnLinkReader interface {
	OnLink() ([]netip.Prefix, error)
}

// HostNetworks are the networks the host reaches through its own
// interfaces and routes.
type HostNetworks struct {
	Prefixes []netip.Prefix
	Gateways []netip.Addr
}

// A route shorter than these is a catch-all another VPN or proxy installs
// (the IPv4 halves, the IPv6 global /3), not a network the host is on;
// the same bounds as core.
const (
	hostMinBits4 = 8
	hostMinBits6 = 32
)

// AddPrefix keeps p (masked, unzoned) unless it is a catch-all or already kept.
func (h *HostNetworks) AddPrefix(p netip.Prefix) {
	if !p.IsValid() {
		return
	}
	a := p.Addr().WithZone("").Unmap()
	if a.Is4() && p.Bits() < hostMinBits4 || a.Is6() && p.Bits() < hostMinBits6 {
		return
	}
	if p, err := a.Prefix(p.Bits()); err == nil && !slices.Contains(h.Prefixes, p) {
		h.Prefixes = append(h.Prefixes, p)
	}
}

// AddGateway keeps a (unzoned) unless it is unspecified or already kept.
func (h *HostNetworks) AddGateway(a netip.Addr) {
	if a = a.WithZone("").Unmap(); a.IsValid() && !a.IsUnspecified() && !slices.Contains(h.Gateways, a) {
		h.Gateways = append(h.Gateways, a)
	}
}
