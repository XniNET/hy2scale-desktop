//go:build windows

package windows

import (
	"net/netip"

	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"
)

// Ignore local and well-known routes, on-link router advertisements and
// on-link host routes to a next hop on the same interface. Keep explicit
// foreign static routes, including on-link ones, as possible shadows.
func shadowedRoutes(luid winipcfg.LUID, rows []winipcfg.MibIPforwardRow2, want map[netip.Prefix]bool) []netip.Prefix {
	if len(want) == 0 {
		return nil
	}
	type nextHop struct {
		luid winipcfg.LUID
		addr netip.Addr
	}
	gateways := map[nextHop]bool{}
	for idx := range rows {
		row := &rows[idx]
		if addr := row.NextHop.Addr().Unmap(); addr.IsValid() && !addr.IsUnspecified() {
			gateways[nextHop{row.InterfaceLUID, addr.WithZone("")}] = true
		}
	}
	shadowed := map[netip.Prefix]bool{}
	for idx := range rows {
		row := &rows[idx]
		if row.InterfaceLUID == luid || row.Protocol == winipcfg.RouteProtocolLocal || row.Origin == winipcfg.RouteOriginWellKnown {
			continue
		}
		prefix := row.DestinationPrefix.Prefix().Masked()
		addr := prefix.Addr()
		if !prefix.IsValid() || shadowed[prefix] || special(prefix) || addr.IsLoopback() || addr.IsLinkLocalUnicast() {
			continue
		}
		if row.NextHop.Addr().IsUnspecified() && (row.Origin == winipcfg.RouteOriginRouterAdvertisement ||
			(prefix.IsSingleIP() && gateways[nextHop{row.InterfaceLUID, addr}])) {
			continue
		}
		for bits := prefix.Bits() - 1; bits >= 0; bits-- {
			if want[netip.PrefixFrom(addr, bits).Masked()] {
				shadowed[prefix] = true
				break
			}
		}
	}
	return sortedPrefixes(shadowed)
}
