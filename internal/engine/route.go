package engine

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"strings"

	"github.com/FrankoonG/hy2scale/core/exit"
	"github.com/FrankoonG/hy2scale/core/policy"
	"github.com/FrankoonG/hy2scale/core/proto"
)

// Flow is one connection of this device handed to the engine.
type Flow struct {
	Network string // "tcp" or "udp"
	Src     netip.AddrPort
	Dst     netip.AddrPort
}

// ErrIfaceUnavailable: an iface terminal names an interface this device
// cannot dial through.
var ErrIfaceUnavailable = policy.ErrIfaceUnavailable

// conn is the policy's view of f.
func (e *Engine) conn(f Flow) *policy.Conn {
	return &policy.Conn{
		SrcKind: policy.KindLocal,
		SrcIP:   f.Src.Addr(),
		SrcPort: f.Src.Port(),
		Proto:   f.Network,
		DstIP:   f.Dst.Addr().Unmap(),
		DstPort: f.Dst.Port(),
		DomainOf: func(ip netip.Addr) string {
			return e.Names().Lookup(ip)
		},
		GeoIP: e.GeoIP(),
	}
}

// Decide evaluates the policy for c, starting at the direct entry.
func (e *Engine) Decide(ctx context.Context, c *policy.Conn) policy.Decision {
	return e.pol.Evaluate(ctx, c, policy.Direct)
}

// routeOf turns an exit decision into an exit route (as hy2scale does).
func routeOf(d policy.Decision) exit.Route {
	t := d.Terminal
	o := exit.Owner{}
	if n := len(d.Chain); n > 0 {
		h := d.Chain[n-1]
		o.Policy, o.PolicyName, o.Rule, o.RuleName = h.Policy, h.PolicyName, h.Rule, h.RuleName
	}
	return exit.Route{Exit: t.Paths[0], Paths: t.Paths, Mode: t.Mode, Quality: t.Quality,
		Owner: &o, Iface: t.ExitIface, Expand: t.Expand}
}

// deny turns a deny decision into its error.
func deny(d policy.Decision) error {
	return &policy.DenyError{Reject: d.Terminal.Reject, Reason: d.Reason}
}

// IsDeny reports whether err is a policy deny, and whether it asks for a
// reject (RST / unreachable) rather than a silent drop.
func IsDeny(err error) (deny, reject bool) {
	var de *policy.DenyError
	if errors.As(err, &de) {
		return true, de.Reject
	}
	return false, false
}

// dialHere executes a default or iface terminal from this device.
func (e *Engine) dialHere(ctx context.Context, t policy.Terminal, network, addr string) (net.Conn, error) {
	if t.Type == policy.TermIface {
		return nil, ErrIfaceUnavailable
	}
	return e.dialBypass(ctx, network, addr)
}

// DialTCP dials the TCP flow f whose client side is client. When the
// destination may carry a name (TLS, HTTP), the client's first bytes are
// read to recover it; they are returned and the caller must write them to
// the returned connection before relaying.
func (e *Engine) DialTCP(ctx context.Context, f Flow, client net.Conn) (up net.Conn, peeked []byte, d policy.Decision, err error) {
	c := e.conn(f)
	dst := f.Dst.String()
	waited := false
	if exit.WantSniff(dst) {
		peeked, waited = exit.PeekHello(client, nil)
	}
	decided := false
	decide := func() policy.Decision {
		if !decided {
			d, decided = e.Decide(ctx, c), true
		}
		return d
	}
	route := func(addr string) (exit.Route, error) {
		if !decided {
			if h, _, err := net.SplitHostPort(addr); err == nil && net.ParseIP(strings.Trim(h, "[]")) == nil {
				c.Sniffed = policy.NormalizeDomain(h)
			}
		}
		switch d := decide(); d.Terminal.Type {
		case policy.TermDeny:
			return exit.Route{}, deny(d)
		case policy.TermExit:
			return routeOf(d), nil
		}
		return exit.Route{}, nil
	}
	here := func(ctx context.Context, addr string) (net.Conn, error) {
		return e.dialHere(ctx, decide().Terminal, "tcp", addr)
	}
	up, err = e.exit.DialSniffed(policy.WithDecided(ctx), route, here, dst, peeked, waited, true)
	return up, peeked, decide(), err
}

// DialUDP dials the UDP flow f (one Write = one datagram).
func (e *Engine) DialUDP(ctx context.Context, f Flow) (net.Conn, policy.Decision, error) {
	d := e.Decide(ctx, e.conn(f))
	ctx = policy.WithDecided(ctx)
	dst := f.Dst.String()
	switch d.Terminal.Type {
	case policy.TermDeny:
		return nil, d, deny(d)
	case policy.TermExit:
		c, err := e.exit.Dial(ctx, routeOf(d), "udp", dst)
		return c, d, err
	}
	c, err := e.dialHere(ctx, d.Terminal, "udp", dst)
	return c, d, err
}

// DialEcho opens an ICMP echo flow to dst when the decision is an exit:
// the exit node pings for real (hy2scale echo flows). Each datagram is a
// 2-byte sequence number followed by the echo data, both ways. A default
// decision returns (nil, d, nil): the caller pings from this device.
func (e *Engine) DialEcho(ctx context.Context, src, dst netip.Addr) (net.Conn, policy.Decision, error) {
	c := e.conn(Flow{Network: "icmp", Src: netip.AddrPortFrom(src, 0), Dst: netip.AddrPortFrom(dst, 0)})
	d := e.Decide(ctx, c)
	switch d.Terminal.Type {
	case policy.TermDeny:
		return nil, d, deny(d)
	case policy.TermExit:
		target := echoTarget(dst)
		conn, err := e.exit.Dial(policy.WithDecided(ctx), routeOf(d), "udp", target)
		return conn, d, err
	}
	return nil, d, nil
}

func echoTarget(dst netip.Addr) string {
	return proto.WithEcho(net.JoinHostPort(dst.String(), strconv.Itoa(0)), true)
}

// Explain decides a hypothetical flow without dialing it.
func (e *Engine) Explain(ctx context.Context, network, host string, ip netip.Addr, port uint16) policy.Decision {
	decision, _, _ := e.ExplainTarget(ctx, network, host, ip, port)
	return decision
}

// ExplainTarget returns the decision and the exact destination address it
// used, so callers can explain capture for the same hypothetical flow.
// A name is resolved once unless an address is already supplied. On a
// resolution error the decision can still match name-only rules.
func (e *Engine) ExplainTarget(ctx context.Context, network, host string, ip netip.Addr, port uint16) (policy.Decision, netip.Addr, error) {
	var err error
	if !ip.IsValid() && host != "" {
		var addrs []netip.Addr
		addrs, err = e.LookupHost(ctx, host)
		if err == nil {
			if len(addrs) == 0 {
				err = errors.New(host + ": no address")
			} else {
				ip = addrs[0]
			}
		}
	}
	ip = ip.Unmap().WithZone("")
	conn := e.conn(Flow{Network: network, Dst: netip.AddrPortFrom(ip, port)})
	conn.DstHost = host
	return e.Decide(ctx, conn), ip, err
}
