//go:build darwin

package darwin

import (
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"

	"golang.org/x/sys/unix"
)

// Replies to connections from captured destinations. macOS picks a reply's
// route by its destination alone (weak host): a host route that sends a
// destination into the utun also takes the replies to connections that
// destination opens to this Mac (SSH, file sharing, a server it runs), and
// they are lost in the tunnel. The capture anchor keeps them on the
// interface they came in on: a connection arriving on the uplink from a
// captured address gets reply-to the uplink, straight to the peer when it
// is on the uplink's own networks, else through the router the uplink's
// routes name for it: the default gateway, or another one a static route
// gives. The rule's state also carries the packets this Mac sends next, so
// a wrong router here would cut off a node reached through that route.

// replyTable holds the captured prefixes that lie on the uplink's own
// networks (answered on the link, without a gateway).
const replyTable = "hy2scale_capture_link"

// replyUplink is what the reply rules need of the uplink.
type replyUplink struct {
	Name     string
	GW4, GW6 netip.Addr     // default gateways (invalid: none, or not usable here)
	Nets     []netip.Prefix // the uplink's own networks
	Via      []replyVia     // networks behind a router of their own, most specific first
}

// replyVia: a network the uplink reaches through a router of its own.
type replyVia struct {
	Dst netip.Prefix
	GW  netip.Addr
}

// key identifies the rules made from u (a change means reloading them).
func (u replyUplink) key() string {
	nets := make([]string, 0, len(u.Nets))
	for _, n := range u.Nets {
		nets = append(nets, n.String())
	}
	return fmt.Sprintf("%s|%s|%s|%s|%v", u.Name, u.GW4, u.GW6, strings.Join(nets, ","), u.Via)
}

// replyRules are the anchor's reply rules for u, before the guard's own.
// Nothing without an uplink.
func replyRules(u replyUplink) string {
	if u.Name == "" {
		return ""
	}
	var b strings.Builder
	via := func(inside bool) {
		for _, v := range u.Via {
			if inNets(v.Dst, u.Nets) == inside {
				fmt.Fprintf(&b, "pass in quick on %s reply-to (%s %s) %s from %s to (%s) keep state\n",
					u.Name, u.Name, v.GW, family(v.GW), v.Dst, u.Name)
			}
		}
	}
	// the most specific route decides, as in the kernel's table
	via(true)
	fmt.Fprintf(&b, "pass in quick on %s reply-to %s from <%s> to (%s) keep state\n", u.Name, u.Name, replyTable, u.Name)
	via(false)
	for _, gw := range []netip.Addr{u.GW4, u.GW6} {
		if !gw.IsValid() {
			continue
		}
		fmt.Fprintf(&b, "pass in quick on %s reply-to (%s %s) %s from <%s> to (%s) keep state\n", u.Name, u.Name, gw, family(gw), guardTable, u.Name)
	}
	return b.String()
}

func family(a netip.Addr) string {
	if a.Is6() {
		return "inet6"
	}
	return "inet"
}

// inNets: p is a part of one of nets.
func inNets(p netip.Prefix, nets []netip.Prefix) bool {
	return slices.ContainsFunc(nets, func(n netip.Prefix) bool { return p.Bits() > n.Bits() && n.Contains(p.Addr()) })
}

// onLink: the captured prefixes, narrowed to the uplink's networks (a
// captured prefix inside a network as it is, a network inside a captured
// prefix as the network).
func onLink(prefixes, nets []netip.Prefix) []netip.Prefix {
	var out []netip.Prefix
	for _, p := range prefixes {
		for _, n := range nets {
			if !p.Overlaps(n) {
				continue
			}
			if p.Bits() >= n.Bits() {
				out = append(out, p)
			} else {
				out = append(out, n)
			}
		}
	}
	sortPrefixes(out)
	return slices.Compact(out)
}

// currentReplyUplink reads the uplink, its gateways and networks. An IPv6
// gateway is used only when global (a link-local one needs a scope pf
// cannot take here); without one, off-link IPv6 sources are not covered.
func (p *darwinPlatform) currentReplyUplink() replyUplink {
	up, err := p.Uplink()
	if err != nil {
		return replyUplink{}
	}
	u := replyUplink{Name: up.Name}
	if ifi, err := net.InterfaceByIndex(up.Index); err == nil {
		if addrs, err := ifi.Addrs(); err == nil {
			for _, a := range addrs {
				n, ok := a.(*net.IPNet)
				if !ok {
					continue
				}
				pfx, err := netip.ParsePrefix(n.String())
				if err != nil || pfx.Addr().IsLinkLocalUnicast() {
					continue
				}
				u.Nets = append(u.Nets, pfx.Masked())
			}
		}
	}
	if routes, err := dumpRoutes(0); err == nil {
		u.addRoutes(routes, up.Index)
	}
	sortPrefixes(u.Nets)
	u.Nets = slices.Compact(u.Nets)
	return u
}

// addRoutes takes what the interface's routes say: the default gateways,
// the networks reached through another router, and those a route puts on
// the link itself.
func (u *replyUplink) addRoutes(routes []kroute, index int) {
	var via []replyVia
	for _, r := range routes {
		if r.index != index || r.flags&unix.RTF_UP == 0 || r.cloned() || special(r.dst) || r.dst.Addr().IsLinkLocalUnicast() {
			continue
		}
		if r.flags&unix.RTF_GATEWAY == 0 {
			if r.dst.Bits() > 0 && !inNets(r.dst, u.Nets) && (!r.dst.IsSingleIP() || r.flags&unix.RTF_STATIC != 0) {
				u.Nets = append(u.Nets, r.dst)
			}
			continue
		}
		gw, ok := toAddr(r.gw)
		if !ok || !gw.IsValid() || gw.IsUnspecified() || gw.Is4() != r.dst.Addr().Is4() || (gw.Is6() && !gw.IsGlobalUnicast()) {
			continue
		}
		switch {
		case r.dst.Bits() > 0:
			via = append(via, replyVia{r.dst, gw})
		case gw.Is4() && !u.GW4.IsValid():
			u.GW4 = gw
		case gw.Is6() && !u.GW6.IsValid():
			u.GW6 = gw
		}
	}
	slices.SortFunc(via, func(a, b replyVia) int {
		if c := b.Dst.Bits() - a.Dst.Bits(); c != 0 {
			return c
		}
		if c := a.Dst.Addr().Compare(b.Dst.Addr()); c != 0 {
			return c
		}
		return a.GW.Compare(b.GW)
	})
	via = slices.CompactFunc(via, func(a, b replyVia) bool { return a.Dst == b.Dst })
	// what the rules after it say anyway needs none of its own
	for i, v := range via {
		if (v.GW == u.GW4 || v.GW == u.GW6) && !inNets(v.Dst, u.Nets) &&
			!slices.ContainsFunc(via[i+1:], func(w replyVia) bool { return w.GW != v.GW && inNets(v.Dst, []netip.Prefix{w.Dst}) }) {
			continue
		}
		u.Via = append(u.Via, v)
	}
}
