//go:build darwin

package darwin

import (
	"net/netip"

	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

func shadowedRoutes(index int, routes []kroute, want map[netip.Prefix]bool) []netip.Prefix {
	if len(want) == 0 {
		return nil
	}
	type nextHop struct {
		index int
		addr  netip.Addr
	}
	gateways := map[nextHop]bool{}
	for _, row := range routes {
		if row.flags&(unix.RTF_UP|unix.RTF_GATEWAY) == unix.RTF_UP|unix.RTF_GATEWAY {
			if addr, ok := toAddr(row.gw); ok {
				gateways[nextHop{row.index, addr}] = true
			}
		}
	}
	seen := map[netip.Prefix]bool{}
	var shadowed []netip.Prefix
	for _, row := range routes {
		prefix := row.dst
		if row.index == index || seen[prefix] || !shadowCandidate(row) {
			continue
		}
		addr := prefix.Addr()
		if prefix.IsSingleIP() && row.flags&unix.RTF_GATEWAY == 0 && gateways[nextHop{row.index, addr}] {
			continue
		}
		for bits := prefix.Bits() - 1; bits >= 0; bits-- {
			if want[netip.PrefixFrom(addr, bits).Masked()] {
				seen[prefix] = true
				shadowed = append(shadowed, prefix)
				break
			}
		}
	}
	sortPrefixes(shadowed)
	return shadowed
}

// Only unscoped, active gateway or static routes can shadow unbound traffic.
// Ignore kernel-local routes, connected non-static routes, and cloned or
// resolved neighbor entries. shadowedRoutes also excludes on-link gateway hosts.
func shadowCandidate(row kroute) bool {
	addr := row.dst.Addr()
	const systemFlags = unix.RTF_CONDEMNED | unix.RTF_LOCAL | unix.RTF_BROADCAST | unix.RTF_MULTICAST | unix.RTF_ROUTER | unix.RTF_WASCLONED | unix.RTF_PROXY
	if row.flags&unix.RTF_UP == 0 || row.flags&systemFlags != 0 || row.scoped() || row.cloned() ||
		!row.dst.IsValid() || special(row.dst) || addr.IsLoopback() || addr.IsLinkLocalUnicast() {
		return false
	}
	if row.flags&unix.RTF_LLINFO != 0 {
		if link, ok := row.gw.(*route.LinkAddr); ok && len(link.Addr) != 0 {
			return false
		}
	}
	return row.flags&(unix.RTF_GATEWAY|unix.RTF_STATIC) != 0
}
