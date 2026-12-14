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
// is on the uplink's own networks, else through the uplink's gateway.

// replyTable holds the captured prefixes that lie on the uplink's own
// networks (answered on the link, without a gateway).
const replyTable = "hy2scale_capture_link"

// replyUplink is what the reply rules need of the uplink.
type replyUplink struct {
	Name     string
	GW4, GW6 netip.Addr     // default gateways (invalid: none, or not usable here)
	Nets     []netip.Prefix // the uplink's own networks
}

// key identifies the rules made from u (a change means reloading them).
func (u replyUplink) key() string {
	nets := make([]string, 0, len(u.Nets))
	for _, n := range u.Nets {
		nets = append(nets, n.String())
	}
	return fmt.Sprintf("%s|%s|%s|%s", u.Name, u.GW4, u.GW6, strings.Join(nets, ","))
}

// replyRules are the anchor's reply rules for u, before the guard's own.
// Nothing without an uplink.
func replyRules(u replyUplink) string {
	if u.Name == "" {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "pass in quick on %s reply-to %s from <%s> to (%s) keep state\n", u.Name, u.Name, replyTable, u.Name)
	for _, gw := range []netip.Addr{u.GW4, u.GW6} {
		if !gw.IsValid() {
			continue
		}
		fam := "inet"
		if gw.Is6() {
			fam = "inet6"
		}
		fmt.Fprintf(&b, "pass in quick on %s reply-to (%s %s) %s from <%s> to (%s) keep state\n", u.Name, u.Name, gw, fam, guardTable, u.Name)
	}
	return b.String()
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
	if routes, err := dumpRoutes(unix.RTF_GATEWAY); err == nil {
		for _, r := range routes {
			if r.index != up.Index || r.dst.Bits() != 0 || r.flags&unix.RTF_UP == 0 || r.cloned() {
				continue
			}
			gw, ok := toAddr(r.gw)
			if !ok || !gw.IsValid() {
				continue
			}
			if gw.Is4() && !u.GW4.IsValid() {
				u.GW4 = gw
			}
			if gw.Is6() && !u.GW6.IsValid() && gw.IsGlobalUnicast() && !gw.IsLinkLocalUnicast() {
				u.GW6 = gw
			}
		}
	}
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
	sortPrefixes(u.Nets)
	u.Nets = slices.Compact(u.Nets)
	return u
}
