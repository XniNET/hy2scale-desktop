//go:build darwin

package darwin

import (
	"errors"
	"fmt"
	"net/netip"
	"os"
	"sync/atomic"

	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

// kroute is one route as read from the kernel.
type kroute struct {
	dst   netip.Prefix
	index int
	flags int
	gw    route.Addr
}

// cloned: a route the kernel cloned or a link-layer (ARP/ND) entry. A
// static route is never one of them: macOS also sets RTF_LLINFO on IPv6
// host routes added to a point-to-point interface (flags UHLS), and
// skipping those made every Apply add them again.
func (r kroute) cloned() bool {
	return r.flags&unix.RTF_STATIC == 0 && r.flags&(unix.RTF_WASCLONED|unix.RTF_LLINFO) != 0
}

func (r kroute) scoped() bool { return r.flags&unix.RTF_IFSCOPE != 0 }

// dumpRoutes reads the routing table. flags != 0 restricts it to routes
// carrying all those flags (NET_RT_FLAGS).
func dumpRoutes(flags int) ([]kroute, error) {
	typ, arg := route.RIBTypeRoute, 0
	if flags != 0 {
		typ, arg = route.RIBType(unix.NET_RT_FLAGS), flags
	}
	b, err := route.FetchRIB(unix.AF_UNSPEC, typ, arg)
	if err != nil {
		return nil, err
	}
	msgs, err := route.ParseRIB(typ, b)
	if err != nil {
		return nil, fmt.Errorf("parse routing table: %w", err)
	}
	out := make([]kroute, 0, len(msgs))
	for _, m := range msgs {
		rm, ok := m.(*route.RouteMessage)
		if !ok {
			continue
		}
		if r, ok := parseRoute(rm); ok {
			out = append(out, r)
		}
	}
	return out, nil
}

func parseRoute(rm *route.RouteMessage) (kroute, bool) {
	if len(rm.Addrs) <= unix.RTAX_DST || rm.Addrs[unix.RTAX_DST] == nil {
		return kroute{}, false
	}
	a, ok := toAddr(rm.Addrs[unix.RTAX_DST])
	if !ok {
		return kroute{}, false
	}
	n := a.BitLen()
	if rm.Flags&unix.RTF_HOST == 0 {
		if len(rm.Addrs) > unix.RTAX_NETMASK && rm.Addrs[unix.RTAX_NETMASK] != nil {
			if b, ok := maskBits(rm.Addrs[unix.RTAX_NETMASK], a.Is6()); ok {
				n = b
			}
		} else if a.IsUnspecified() {
			n = 0
		}
	}
	r := kroute{dst: netip.PrefixFrom(a, n).Masked(), index: rm.Index, flags: rm.Flags}
	if len(rm.Addrs) > unix.RTAX_GATEWAY {
		r.gw = rm.Addrs[unix.RTAX_GATEWAY]
	}
	return r, true
}

// special reports destinations the kernel manages by itself on interfaces
// (multicast, IPv6 link-local, limited broadcast); they are never
// reconciled.
func special(p netip.Prefix) bool {
	a := p.Addr()
	return a.IsMulticast() || (a.Is6() && a.IsLinkLocalUnicast()) ||
		a == netip.AddrFrom4([4]byte{255, 255, 255, 255})
}

var rtSeq atomic.Int32

// rtSocket is a write-only routing socket for RTM_ADD / RTM_DELETE.
type rtSocket struct{ fd int }

func openRtSocket() (*rtSocket, error) {
	fd, err := unix.Socket(unix.AF_ROUTE, unix.SOCK_RAW, unix.AF_UNSPEC)
	if err != nil {
		return nil, fmt.Errorf("routing socket: %w", err)
	}
	unix.CloseOnExec(fd)
	_ = unix.Shutdown(fd, unix.SHUT_RD)
	return &rtSocket{fd: fd}, nil
}

func (s *rtSocket) Close() { unix.Close(s.fd) }

func inetAddr(a netip.Addr) route.Addr {
	if a.Is4() {
		return &route.Inet4Addr{IP: a.As4()}
	}
	return &route.Inet6Addr{IP: a.As16()}
}

// request sends RTM_ADD or RTM_DELETE for an interface route p on the
// interface (index, name): the gateway is the interface's link address, so
// the route goes away with the interface.
func (s *rtSocket) request(typ int, p netip.Prefix, index int, name string) error {
	p = p.Masked()
	flags := unix.RTF_UP | unix.RTF_STATIC
	addrs := []route.Addr{unix.RTAX_DST: inetAddr(p.Addr())}
	if typ == unix.RTM_ADD {
		addrs = append(addrs, &route.LinkAddr{Index: index, Name: name})
	} else {
		addrs = append(addrs, nil)
	}
	if p.IsSingleIP() {
		flags |= unix.RTF_HOST
	} else {
		addrs = append(addrs, inetAddr(maskAddr(p.Bits(), p.Addr().BitLen())))
	}
	m := &route.RouteMessage{
		Version: unix.RTM_VERSION,
		Type:    typ,
		Flags:   flags,
		ID:      uintptr(os.Getpid()),
		Seq:     int(rtSeq.Add(1)),
		Addrs:   addrs,
	}
	b, err := m.Marshal()
	if err != nil {
		return err
	}
	_, err = unix.Write(s.fd, b)
	return err
}

// syncRoutes makes the interface routes on (index, name) equal to want.
// Kernel-owned, cloned and scoped routes are left alone; explicit static
// multicast routes on our TUN are reconciled like normal capture routes.
func syncRoutes(index int, name string, want []netip.Prefix) (added, removed, shadowed []netip.Prefix, err error) {
	all, err := dumpRoutes(0)
	if err != nil {
		return nil, nil, nil, err
	}
	wantSet := make(map[netip.Prefix]bool, len(want))
	for _, p := range want {
		wantSet[p.Masked()] = true
	}
	shadowed = shadowedRoutes(index, all, wantSet)
	present := map[netip.Prefix]bool{}
	other := map[netip.Prefix]int{} // unscoped routes on other interfaces
	var stale []netip.Prefix
	for _, r := range all {
		if r.cloned() || r.scoped() {
			continue
		}
		if r.index != index {
			if !special(r.dst) || r.flags&unix.RTF_STATIC != 0 {
				other[r.dst] = r.index
			}
			continue
		}
		if special(r.dst) && !(r.dst.Addr().IsMulticast() && r.flags&unix.RTF_STATIC != 0) {
			continue
		}
		present[r.dst] = true
		if !wantSet[r.dst] && r.flags&unix.RTF_STATIC != 0 {
			stale = append(stale, r.dst)
		}
	}
	var missing []netip.Prefix
	for p := range wantSet {
		if !present[p] {
			missing = append(missing, p)
		}
	}
	if len(missing) == 0 && len(stale) == 0 {
		return nil, nil, shadowed, nil
	}
	s, err := openRtSocket()
	if err != nil {
		return nil, nil, shadowed, err
	}
	defer s.Close()
	var errs []error
	for _, p := range stale {
		if e := s.request(unix.RTM_DELETE, p, index, name); e != nil && e != unix.ESRCH {
			errs = append(errs, fmt.Errorf("delete route %s: %w", p, e))
			continue
		}
		removed = append(removed, p)
	}
	for _, p := range missing {
		if oi, ok := other[p]; ok {
			errs = append(errs, fmt.Errorf("add route %s: already routed to interface #%d", p, oi))
			continue
		}
		if e := s.request(unix.RTM_ADD, p, index, name); e != nil {
			errs = append(errs, fmt.Errorf("add route %s: %w", p, e))
			continue
		}
		added = append(added, p)
	}
	return added, removed, shadowed, errors.Join(errs...)
}
