//go:build darwin

package darwin

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"slices"
	"strings"
	"sync"
	"syscall"

	"github.com/xninet/hy2scale-desktop/internal/platform"
	"golang.org/x/sys/unix"
)

type darwinPlatform struct {
	mu    sync.Mutex // serialises Apply / Release
	dns   dnsStore
	guard *captureGuard
	tuns  sync.Map // ifindex -> name, devices opened here
}

// New returns the macOS platform. It needs root for everything except
// Uplink.
func New() (platform.Platform, error) {
	return &darwinPlatform{}, nil
}

func (p *darwinPlatform) OpenTun(name string, mtu int) (platform.Tun, error) {
	t, err := openUtun(name, mtu)
	if err != nil {
		return nil, err
	}
	p.tuns.Store(t.index, t.name)
	return &ownedTun{utun: t, p: p}, nil
}

type ownedTun struct {
	*utun
	p      *darwinPlatform
	closed bool // under p.mu
}

// Close releases what Apply installed outside the device (the DNS key),
// then closes the device, which takes its addresses and routes with it.
func (t *ownedTun) Close() error {
	t.p.mu.Lock()
	var rerr error
	if !t.closed {
		t.closed = true
		if _, err := t.p.dns.sync(t.name, nil, nil, nil); err != nil {
			rerr = fmt.Errorf("release %s: dns: %w", t.name, err)
		}
	}
	t.p.mu.Unlock()
	err := t.utun.Close()
	t.p.tuns.Delete(t.index)
	return errors.Join(err, rerr)
}

func sortPrefixes(ps []netip.Prefix) {
	slices.SortFunc(ps, func(a, b netip.Prefix) int {
		if c := a.Addr().Compare(b.Addr()); c != 0 {
			return c
		}
		return a.Bits() - b.Bits()
	})
}

func (p *darwinPlatform) Capabilities() platform.Capabilities {
	// No packet filter of our own: BlockOtherDNS is not offered.
	return platform.Capabilities{BlockOtherDNS: false}
}

func (p *darwinPlatform) UplinkDNS() ([]netip.Addr, error) {
	return p.dns.uplinkDNS()
}

// Apply reconciles the interface (up, MTU), addresses, then routes, then
// DNS, each against the state read back from the system. It continues
// past errors and returns them joined, with the report of what it did
// change. Config.BlockOtherDNS is ignored (Capabilities).
func (p *darwinPlatform) Apply(t platform.Tun, c platform.Config) (platform.Report, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	var rep platform.Report
	var errs []error
	name, index := t.Name(), t.Index()
	ot, _ := t.(*ownedTun)
	if ot != nil && ot.closed {
		return rep, fmt.Errorf("apply %s: %w", name, os.ErrClosed)
	}

	st, err := readInterface(index)
	if err != nil {
		return rep, fmt.Errorf("read %s: %w", name, err)
	}
	if !st.exists {
		return rep, fmt.Errorf("interface %s (#%d) does not exist", name, index)
	}
	if changed, err := ensureUp(name); err != nil {
		errs = append(errs, err)
	} else if changed {
		rep.InterfaceChanged = true
	}
	mtu := c.MTU
	if mtu <= 0 && ot != nil {
		mtu = ot.openMTU
	}
	if mtu > 0 {
		if ot != nil {
			ot.mtu.Store(int32(mtu))
		}
		if changed, err := ensureMTU(name, mtu); err != nil {
			errs = append(errs, err)
		} else if changed {
			rep.InterfaceChanged = true
		}
	}

	// Addresses.
	want := map[netip.Prefix]bool{}
	for _, a := range c.Addrs {
		want[netip.PrefixFrom(a.Addr().Unmap(), a.Bits())] = true
	}
	have := map[netip.Prefix]bool{}
	for _, a := range st.addrs {
		have[a] = true
	}
	for _, a := range st.ll {
		if want[a] {
			have[a] = true
		}
	}
	// Remove first: an address present with another prefix length must go
	// before it can be added again.
	for a := range have {
		if want[a] {
			continue
		}
		if err := delAddr(name, a); err != nil {
			errs = append(errs, err)
			continue
		}
		rep.RemovedAddrs = append(rep.RemovedAddrs, a)
	}
	for a := range want {
		if have[a] {
			continue
		}
		if err := addAddr(name, a); err != nil {
			errs = append(errs, err)
			continue
		}
		rep.AddedAddrs = append(rep.AddedAddrs, a)
	}

	// Routes.
	added, removed, shadowed, err := syncRoutes(index, name, withoutDefaultKey(c.Routes))
	rep.AddedRoutes, rep.RemovedRoutes, rep.Shadowed = added, removed, shadowed
	if err != nil {
		errs = append(errs, err)
	}

	// DNS.
	changed, err := p.dns.sync(name, c.DNS, c.DNSDomains, c.DNSSearch)
	rep.DNSChanged = changed
	if err != nil {
		errs = append(errs, fmt.Errorf("dns: %w", err))
	}

	sortPrefixes(rep.AddedAddrs)
	sortPrefixes(rep.RemovedAddrs)
	sortPrefixes(rep.AddedRoutes)
	sortPrefixes(rep.RemovedRoutes)
	return rep, errors.Join(errs...)
}

// Release removes the DNS service of t. Addresses and routes are bound to
// the utun and go away when it is closed.
func (p *darwinPlatform) Release(t platform.Tun) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	_, err := p.dns.sync(t.Name(), nil, nil, nil)
	return err
}

// tunnelLike reports interfaces that are never a physical uplink.
func tunnelLike(name string) bool {
	for _, pre := range []string{"utun", "ipsec", "ppp", "gif", "stf", "lo", "tun", "tap", "wg", "awdl", "llw", "anpi", "ap"} {
		if strings.HasPrefix(name, pre) {
			return true
		}
	}
	return false
}

func (p *darwinPlatform) Uplink() (platform.Uplink, error) {
	routes, err := dumpRoutes(unix.RTF_GATEWAY)
	if err != nil {
		return platform.Uplink{}, err
	}
	type cand struct {
		index  int
		scoped bool
	}
	var c4, c6 []cand
	names := map[int]string{}
	for _, r := range routes {
		if r.dst.Bits() != 0 || r.flags&unix.RTF_UP == 0 || r.cloned() {
			continue
		}
		if _, ours := p.tuns.Load(r.index); ours {
			continue
		}
		name, ok := names[r.index]
		if !ok {
			ifi, err := net.InterfaceByIndex(r.index)
			if err != nil {
				continue
			}
			name = ifi.Name
			names[r.index] = name
		}
		if tunnelLike(name) {
			continue
		}
		c := cand{r.index, r.scoped()}
		if r.dst.Addr().Is4() {
			c4 = append(c4, c)
		} else {
			c6 = append(c6, c)
		}
	}
	pick := func(cs []cand) int {
		for _, c := range cs {
			if !c.scoped {
				return c.index
			}
		}
		if len(cs) > 0 {
			return cs[0].index
		}
		return 0
	}
	has := func(cs []cand, i int) bool {
		for _, c := range cs {
			if c.index == i {
				return true
			}
		}
		return false
	}
	idx := pick(c4)
	if idx == 0 {
		idx = pick(c6)
	}
	if idx == 0 {
		return platform.Uplink{}, errors.New("no physical default route")
	}
	return platform.Uplink{Name: names[idx], Index: idx, V4: has(c4, idx), V6: has(c6, idx)}, nil
}

func (p *darwinPlatform) BypassControl() func(network, address string, c syscall.RawConn) error {
	return func(network, address string, c syscall.RawConn) error {
		if strings.HasPrefix(network, "unix") {
			return nil
		}
		up, err := p.Uplink()
		if err != nil {
			return fmt.Errorf("bypass: %w", err)
		}
		var serr error
		err = c.Control(func(fd uintptr) {
			if socketIs6(int(fd), network) {
				serr = unix.SetsockoptInt(int(fd), unix.IPPROTO_IPV6, unix.IPV6_BOUND_IF, up.Index)
			} else {
				serr = unix.SetsockoptInt(int(fd), unix.IPPROTO_IP, unix.IP_BOUND_IF, up.Index)
			}
		})
		if err != nil {
			return err
		}
		if serr != nil {
			return fmt.Errorf("bypass: bind to %s: %w", up.Name, serr)
		}
		return nil
	}
}

// socketIs6 reports whether the socket is AF_INET6 (dual-stack sockets
// included; IPV6_BOUND_IF binds their IPv4 traffic too).
func socketIs6(fd int, network string) bool {
	if sa, err := unix.Getsockname(fd); err == nil {
		switch sa.(type) {
		case *unix.SockaddrInet6:
			return true
		case *unix.SockaddrInet4:
			return false
		}
	}
	return strings.HasSuffix(network, "6")
}

func (p *darwinPlatform) FlushDNSCache() error { return flushDNSCache() }
