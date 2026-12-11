package client

import (
	"context"
	"errors"
	"net"
	"net/netip"

	"github.com/xninets/hy2scale-desktop/internal/overlay"
	"github.com/xninets/hy2scale-desktop/internal/platform"
)

type ruleSession struct {
	ctx    context.Context
	cancel context.CancelFunc
}

func (c *Client) enableRulesLocked(name string, mtu int, mode string) (err error) {
	ctx, cancel := context.WithCancel(c.runCtx)
	c.rules.Store(&ruleSession{ctx: ctx, cancel: cancel})
	defer func() {
		if err != nil {
			c.rules.Store(nil)
			cancel()
			err = errors.Join(err, c.refreshOverlayLocked())
		}
	}()
	if c.sess == nil {
		return c.connectLocked(name, mtu, mode)
	}
	var guard platform.CaptureGuard
	if mode == OnLossBlock {
		var ok bool
		guard, ok = c.plat.(platform.CaptureGuard)
		if !ok {
			return errors.New("capture guard unavailable on this platform")
		}
	}
	if c.eng.Config().DNSUpstreams == "" {
		if err := c.refreshUplinkDNS(); err != nil {
			return err
		}
	}
	var updates []dohResult
	if c.eng.Config().DNS.BlockDoHEnabled() {
		updates = c.resolveDoH(ctx)
	}
	c.mu.Lock()
	c.updateDoHLocked(updates)
	c.onLoss, c.guard = mode, guard
	err = c.applyLocked("capture on", false)
	c.mu.Unlock()
	if err == nil {
		c.plat.FlushDNSCache()
	}
	return err
}

func (c *Client) SetOverlay(manager *overlay.Manager) error {
	c.connMu.Lock()
	defer c.connMu.Unlock()
	c.eng.SetMemberManager(manager)
	if previous := c.overlay.Swap(manager); previous != nil && previous != manager {
		previous.SetInboundDial(nil)
		c.bindOverlayDiscovery(previous, nil)
	}
	if manager != nil && c.sess != nil {
		manager.SetInboundDial(c.sess.inbound)
		c.bindOverlayDiscovery(manager, c.sess)
	}
	if c.runCtx == nil || c.runCtx.Err() != nil {
		return nil
	}
	return c.refreshOverlayLocked()
}

func (c *Client) refreshOverlayLocked() error {
	if !c.hasOverlay() && c.rules.Load() == nil {
		c.closeTunLocked()
		return nil
	}
	if c.sess == nil {
		if c.rules.Load() != nil {
			return errNotRunning
		}
		return c.connectLocked(c.opts.TunName, c.opts.MTU, OnLossOpen)
	}
	if err := c.apply("network", false); err != nil {
		return err
	}
	c.plat.FlushDNSCache()
	return nil
}

func (c *Client) hasOverlay() bool {
	if manager := c.overlay.Load(); manager != nil {
		for _, network := range manager.List() {
			if network.Enabled {
				return true
			}
		}
	}
	return false
}

func (c *Client) overlayPrefixes() []netip.Prefix {
	var prefixes []netip.Prefix
	if manager := c.overlay.Load(); manager != nil {
		for _, network := range manager.List() {
			if network.Enabled {
				prefixes = append(prefixes, network.IPv4Prefix, network.IPv6Prefix)
			}
		}
	}
	return prefixes
}

func (c *Client) overlaySystem(want *platform.Config) {
	manager := c.overlay.Load()
	if manager == nil {
		return
	}
	var domains []string
	for _, network := range manager.List() {
		if !network.Enabled {
			continue
		}
		domains = append(domains, network.Name)
		want.Routes = append(want.Routes, network.IPv4Prefix, network.IPv6Prefix)
		want.Addrs = append(want.Addrs, netip.PrefixFrom(network.IPv4, 32), netip.PrefixFrom(network.IPv6, 128))
	}
	if len(domains) == 0 {
		return
	}
	if c.rules.Load() == nil {
		want.Routes = append(want.Routes, always()...)
		want.DNS = []netip.Addr{DNSAddr4, DNSAddr6}
		want.DNSDomains = domains
	} else {
		want.Routes = append(want.Routes, overlay.DiscoveryRoutes()...)
	}
}

func (h *handler) HandleDiscovery(src, dst netip.AddrPort, payload []byte) bool {
	manager := h.client.overlay.Load()
	if manager == nil || h.ctx.Err() != nil {
		return false
	}
	return manager.ForwardDiscovery(overlay.DiscoveryDatagram{Source: src, Destination: dst, Payload: payload},
		h.client.rules.Load() != nil, src.Addr() == TunAddr4 || src.Addr() == TunAddr6)
}

func (c *Client) bindOverlayDiscovery(manager *overlay.Manager, sess *session) {
	if sess == nil || sess.injectDiscovery == nil {
		manager.SetDiscoveryReceiver(nil)
		return
	}
	manager.SetDiscoveryReceiver(func(datagram overlay.DiscoveryDatagram) {
		if c.overlay.Load() == manager && manager.MatchesDiscovery(datagram.Destination, c.rules.Load() != nil) {
			_ = sess.injectDiscovery(datagram.Source, datagram.Destination, datagram.Payload)
		}
	})
}

func overlayExitRoutes(manager *overlay.Manager) []netip.Prefix {
	return splitDefaultRoutes(manager.ExitPrefixes())
}

func splitDefaultRoutes(prefixes []netip.Prefix) []netip.Prefix {
	var routes []netip.Prefix
	for _, prefix := range prefixes {
		switch {
		case prefix.Bits() != 0:
			routes = append(routes, prefix)
		case prefix.Addr().Is4():
			routes = append(routes, netip.PrefixFrom(netip.IPv4Unspecified(), 1), netip.PrefixFrom(netip.AddrFrom4([4]byte{128}), 1))
		default:
			routes = append(routes, netip.PrefixFrom(netip.IPv6Unspecified(), 1), netip.PrefixFrom(netip.AddrFrom16([16]byte{128}), 1))
		}
	}
	return routes
}

func (c *Client) lookupLocal(name string) ([]netip.Addr, bool) {
	if manager := c.overlay.Load(); manager != nil {
		return manager.Resolve(name)
	}
	return nil, false
}

func (h *handler) overlaySource(manager *overlay.Manager, source, target netip.AddrPort) netip.AddrPort {
	if source.Addr() != TunAddr4 && source.Addr() != TunAddr6 {
		return source
	}
	if address := manager.Source(target.Addr()); address.IsValid() {
		return netip.AddrPortFrom(address, source.Port())
	}
	return source
}

func (c *Client) dialRuleDNS(ctx context.Context, protocol string) (net.Conn, error) {
	if c.rules.Load() == nil {
		return nil, errors.New("rule capture is off")
	}
	return c.eng.DialDNS(ctx, protocol)
}

func (c *Client) closeTunLocked() {
	if c.sess == nil {
		return
	}
	if manager := c.overlay.Load(); manager != nil {
		manager.SetInboundDial(nil)
		c.bindOverlayDiscovery(manager, nil)
	}
	sess := c.sess
	c.sess = nil
	sess.cancel()
	<-sess.done
}
