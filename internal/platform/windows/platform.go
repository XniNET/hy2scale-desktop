//go:build windows

// Package windows implements platform.Platform with wintun (the device),
// iphlpapi through winipcfg (addresses, routes, interface DNS, change
// notifications), the local NRPT (per-domain DNS) and a dynamic WFP
// session (DNS leak block).
//
// What survives the process: wintun removes the adapter, and with it its
// addresses and routes, when the process exits; the WFP session is
// dynamic. NRPT rules are registry keys: they are volatile (gone at the
// next boot) and New removes any left by an earlier process. Interface DNS
// settings are stored per adapter GUID and only take effect while the
// adapter exists; OpenTun clears them.
package windows

import (
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"sync"
	"syscall"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

type tunState struct {
	block   *dnsBlock
	guard   *captureGuard
	closing bool
}

type plat struct {
	mu   sync.Mutex
	tuns map[*tun]*tunState
}

// New returns the Windows platform. It removes NRPT rules left by an
// earlier process. wintun.dll is loaded from the executable's directory
// when the first Tun is opened.
func New() (platform.Platform, error) {
	p := &plat{tuns: map[*tun]*tunState{}}
	if err := removeStaleNRPT(); err != nil {
		return nil, err
	}
	return p, nil
}

// removeStaleNRPT deletes every NRPT rule this package may have written.
func removeStaleNRPT() error {
	changed, err := syncNRPT(nrptPrefix, nil)
	if changed {
		refreshResolver()
	}
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	return err
}

func (p *plat) OpenTun(name string, mtu int) (platform.Tun, error) {
	t, err := openTun(p, name, mtu)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	p.tuns[t] = &tunState{}
	p.mu.Unlock()
	return t, nil
}

func (p *plat) own(t platform.Tun) (*tun, error) {
	wt, ok := t.(*tun)
	if !ok || wt.p != p {
		return nil, errors.New("platform/windows: tun not opened by this platform")
	}
	if wt.closed.Load() {
		return nil, fmt.Errorf("platform/windows: %s: %w", wt.name, windows.ERROR_INVALID_HANDLE)
	}
	return wt, nil
}

func (p *plat) Apply(t platform.Tun, c platform.Config) (platform.Report, error) {
	wt, err := p.own(t)
	if err != nil {
		return platform.Report{}, err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	st := p.tuns[wt]
	if st == nil {
		return platform.Report{}, errors.New("platform/windows: tun closed")
	}
	return p.apply(wt, st, c)
}

func (p *plat) Release(t platform.Tun) error {
	wt, ok := t.(*tun)
	if !ok || wt.p != p {
		return errors.New("platform/windows: tun not opened by this platform")
	}
	return p.release(wt)
}

// release removes the NRPT rules, the interface resolvers and the WFP
// session of t.
func (p *plat) release(t *tun) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	var errs []error
	if st := p.tuns[t]; st != nil && st.block != nil {
		st.block.close()
		st.block = nil
	}
	changed, err := syncNRPT(nrptKeyPrefix(t), nil)
	if err != nil {
		errs = append(errs, err)
	}
	if !t.closed.Load() {
		c, err := syncInterfaceDNS(t, nil, nil)
		if err != nil {
			errs = append(errs, err)
		}
		changed = changed || c
	}
	if changed {
		refreshResolver()
	}
	return errors.Join(errs...)
}

func (p *plat) forget(t *tun) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if st := p.tuns[t]; st != nil && st.block != nil {
		st.block.close()
	}
	delete(p.tuns, t)
}

func (p *plat) ownLUIDs() map[uint64]bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	m := map[uint64]bool{}
	for t := range p.tuns {
		m[uint64(t.luid)] = true
	}
	return m
}

func (p *plat) Uplink() (platform.Uplink, error) {
	return findUplink(p.ownLUIDs())
}

func (p *plat) Capabilities() platform.Capabilities {
	return platform.Capabilities{BlockOtherDNS: true}
}

func (p *plat) UplinkDNS() ([]netip.Addr, error) {
	return uplinkDNS(p.ownLUIDs())
}

const (
	ipUnicastIf   = 31 // IP_UNICAST_IF
	ipv6UnicastIf = 31 // IPV6_UNICAST_IF
)

// BypassControl binds each socket to the current uplink with
// IP_UNICAST_IF / IPV6_UNICAST_IF, which makes the stack route it out of
// that interface regardless of more specific routes into a Tun.
func (p *plat) BypassControl() func(network, address string, c syscall.RawConn) error {
	return func(network, address string, c syscall.RawConn) error {
		up, err := p.Uplink()
		if err != nil {
			return err
		}
		var serr error
		err = c.Control(func(fd uintptr) {
			serr = bindUnicastIf(windows.Handle(fd), strings.HasSuffix(network, "6"), up.Index)
		})
		if err != nil {
			return err
		}
		return serr
	}
}

func bindUnicastIf(fd windows.Handle, v6 bool, index int) error {
	// IPv4 takes the index in network byte order, IPv6 in host order.
	idx4 := int(uint32(index)>>24 | uint32(index)>>8&0xff00 | uint32(index)<<8&0xff0000 | uint32(index)<<24)
	if !v6 {
		if err := windows.SetsockoptInt(fd, windows.IPPROTO_IP, ipUnicastIf, idx4); err != nil {
			return fmt.Errorf("IP_UNICAST_IF %d: %w", index, err)
		}
		return nil
	}
	if err := windows.SetsockoptInt(fd, windows.IPPROTO_IPV6, ipv6UnicastIf, index); err != nil {
		return fmt.Errorf("IPV6_UNICAST_IF %d: %w", index, err)
	}
	// Dual-stack socket: IPv4-mapped traffic follows IP_UNICAST_IF.
	windows.SetsockoptInt(fd, windows.IPPROTO_IP, ipUnicastIf, idx4)
	return nil
}

func (p *plat) FlushDNSCache() error {
	return flushDNSCache()
}
