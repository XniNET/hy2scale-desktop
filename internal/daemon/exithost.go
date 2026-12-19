package daemon

import (
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/FrankoonG/hy2scale/core/mesh"
	"github.com/xninet/hy2scale-desktop/internal/platform"
)

// exitHostTTL: how long one read of the host's networks is reused (core
// caches its own read as long).
const exitHostTTL = 10 * time.Second

// exitHostSource gives core, as a member exit, the host's networks to
// refuse: interface addresses and prefixes as core reads them itself, plus
// what core reads only on Linux, the routes and their gateways (routes on
// this process's own Tuns left out: a captured destination is still one
// an exit may reach). Nil when the platform cannot read routes.
func exitHostSource(p platform.Platform) func() (mesh.ExitHost, error) {
	reader, ok := p.(platform.HostReader)
	if !ok {
		return nil
	}
	var mu sync.Mutex
	var at time.Time
	var host mesh.ExitHost
	var hostErr error
	return func() (mesh.ExitHost, error) {
		mu.Lock()
		defer mu.Unlock()
		if !at.IsZero() && time.Since(at) < exitHostTTL {
			return host, hostErr
		}
		var h platform.HostNetworks
		var addrs []netip.Addr
		if list, err := net.InterfaceAddrs(); err == nil {
			for _, a := range list {
				if prefix, err := netip.ParsePrefix(a.String()); err == nil {
					addr := prefix.Addr().WithZone("").Unmap()
					if addr.IsValid() && !addr.IsUnspecified() {
						addrs = append(addrs, addr)
					}
					h.AddPrefix(prefix)
				}
			}
		}
		routes, err := reader.HostNetworks()
		for _, prefix := range routes.Prefixes {
			h.AddPrefix(prefix)
		}
		for _, gw := range routes.Gateways {
			h.AddGateway(gw)
		}
		host = mesh.ExitHost{Addrs: addrs, Prefixes: h.Prefixes, Gateways: h.Gateways}
		hostErr, at = err, time.Now()
		return host, hostErr
	}
}
