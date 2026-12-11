package engine

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"sync"

	"github.com/FrankoonG/hy2scale/core/policy"
)

// DialProxyTCP uses the destination supplied by the proxy client, without sniffing.
func (e *Engine) DialProxyTCP(ctx context.Context, source netip.AddrPort, host string, port uint16, listener netip.AddrPort) (net.Conn, policy.Decision, []string, error) {
	ip, _ := netip.ParseAddr(host)
	conn := e.conn(Flow{Network: "tcp", Src: source, Dst: netip.AddrPortFrom(ip, port)})
	lookup := sync.OnceValues(func() ([]netip.Addr, error) {
		if ip.IsValid() {
			return []netip.Addr{ip}, nil
		}
		return e.LookupHost(ctx, host)
	})
	if !ip.IsValid() {
		conn.DstHost = host
		conn.Resolve = func(context.Context, string) (netip.Addr, error) {
			resolved, err := lookup()
			if len(resolved) > 0 {
				return resolved[0], err
			}
			return netip.Addr{}, err
		}
	}
	decision := e.Decide(ctx, conn)
	ctx = policy.WithDecided(ctx)
	switch decision.Terminal.Type {
	case policy.TermDeny:
		return nil, decision, nil, deny(decision)
	case policy.TermExit:
		upstream, err := e.exit.Dial(ctx, routeOf(decision), "tcp", net.JoinHostPort(host, strconv.Itoa(int(port))))
		if err != nil {
			return nil, decision, nil, err
		}
		return upstream, decision, e.dialVia(upstream, decision), nil
	case policy.TermIface:
		return nil, decision, nil, ErrIfaceUnavailable
	}
	resolved, err := lookup()
	if err != nil {
		return nil, decision, nil, err
	}
	lastErr := errors.New("proxy destination has no address")
	for _, address := range resolved {
		if port == listener.Port() && address.Unmap() == listener.Addr().Unmap() {
			lastErr = errors.New("proxy destination points back to the listener")
			continue
		}
		target := netip.AddrPortFrom(address, port).String()
		var upstream net.Conn
		if address.Unmap().IsLoopback() {
			upstream, err = (&net.Dialer{}).DialContext(ctx, "tcp", target)
		} else {
			upstream, err = e.dialHere(ctx, decision.Terminal, "tcp", target)
		}
		if err == nil {
			return upstream, decision, nil, nil
		}
		lastErr = err
	}
	return nil, decision, nil, lastErr
}
