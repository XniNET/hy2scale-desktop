//go:build windows

package windows

import (
	"errors"
	"net/netip"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"

	"github.com/xninets/hy2scale-desktop/internal/platform"
)

var errNoUplink = errors.New("platform/windows: no default route on a physical interface")

const ifTypeSoftwareLoopback = 24

// uplinkCandidate reports whether an interface can be the physical uplink:
// up, and not a loopback, tunnel or user-mode virtual adapter (wintun,
// other VPNs' TUN adapters) and not one of ours.
func uplinkCandidate(row *winipcfg.MibIfRow2, own map[uint64]bool) bool {
	if own[uint64(row.InterfaceLUID)] || row.OperStatus != winipcfg.IfOperStatusUp {
		return false
	}
	switch row.Type {
	case ifTypeSoftwareLoopback, winipcfg.IfTypeTunnel, winipcfg.IfTypePropVirtual:
		return false
	}
	return true
}

// findUplink picks the candidate interface with the best default route:
// IPv4 first, IPv6 when there is no IPv4 default. The effective metric is
// route metric plus interface metric, as the stack computes it.
func findUplink(own map[uint64]bool) (platform.Uplink, error) {
	ifs, err := winipcfg.GetIfTable2Ex(winipcfg.MibIfEntryNormalWithoutStatistics)
	if err != nil {
		return platform.Uplink{}, err
	}
	byLUID := map[winipcfg.LUID]*winipcfg.MibIfRow2{}
	for i := range ifs {
		byLUID[ifs[i].InterfaceLUID] = &ifs[i]
	}
	type best struct {
		luid   winipcfg.LUID
		metric uint64
		ok     bool
	}
	var b [2]best
	has := [2]map[winipcfg.LUID]bool{{}, {}}
	for fi, fam := range []winipcfg.AddressFamily{windows.AF_INET, windows.AF_INET6} {
		ipifs, err := winipcfg.GetIPInterfaceTable(fam)
		if err != nil {
			continue
		}
		ifMetric := map[winipcfg.LUID]uint32{}
		for i := range ipifs {
			ifMetric[ipifs[i].InterfaceLUID] = ipifs[i].Metric
		}
		routes, err := winipcfg.GetIPForwardTable2(fam)
		if err != nil {
			continue
		}
		for i := range routes {
			r := &routes[i]
			if r.DestinationPrefix.PrefixLength != 0 {
				continue
			}
			row := byLUID[r.InterfaceLUID]
			if row == nil || !uplinkCandidate(row, own) {
				continue
			}
			im, ok := ifMetric[r.InterfaceLUID]
			if !ok {
				continue // family not bound to the interface
			}
			has[fi][r.InterfaceLUID] = true
			m := uint64(r.Metric) + uint64(im)
			if !b[fi].ok || m < b[fi].metric {
				b[fi] = best{r.InterfaceLUID, m, true}
			}
		}
	}
	var luid winipcfg.LUID
	switch {
	case b[0].ok:
		luid = b[0].luid
	case b[1].ok:
		luid = b[1].luid
	default:
		return platform.Uplink{}, errNoUplink
	}
	row := byLUID[luid]
	return platform.Uplink{
		Name:  row.Alias(),
		Index: int(row.InterfaceIndex),
		V4:    has[0][luid],
		V6:    has[1][luid],
	}, nil
}

// uplinkDNS returns the resolvers of the uplink interface as the stack
// reports them (configured or from DHCP / router advertisements). Our own
// adapters are never the uplink, so their resolvers never appear. The
// site-local placeholders Windows lists for an interface without IPv6
// resolvers (the deprecated site-local well-known DNS addresses 1 to 3 of
// RFC 3879 / draft-ietf-ipv6-dns-discovery) are left out.
func uplinkDNS(own map[uint64]bool) ([]netip.Addr, error) {
	up, err := findUplink(own)
	if err != nil {
		return nil, err
	}
	as, err := winipcfg.GetAdaptersAddresses(windows.AF_UNSPEC,
		winipcfg.GAAFlagSkipUnicast|winipcfg.GAAFlagSkipAnycast|winipcfg.GAAFlagSkipMulticast|winipcfg.GAAFlagSkipFriendlyName)
	if err != nil {
		return nil, err
	}
	var out []netip.Addr
	for _, a := range as {
		if int(a.IfIndex) != up.Index || own[uint64(a.LUID)] {
			continue
		}
		for d := a.FirstDNSServerAddress; d != nil; d = d.Next {
			if ip, ok := sockaddrAddr(d.Address); ok && !dnsPlaceholder(ip) {
				out = append(out, ip)
			}
		}
	}
	return out, nil
}

// sockaddrAddr converts a SOCKET_ADDRESS, keeping the zone of an IPv6
// link-local address (needed to reach it).
func sockaddrAddr(sa windows.SocketAddress) (netip.Addr, bool) {
	if sa.Sockaddr == nil {
		return netip.Addr{}, false
	}
	switch sa.Sockaddr.Addr.Family {
	case windows.AF_INET:
		p := (*syscall.RawSockaddrInet4)(unsafe.Pointer(sa.Sockaddr))
		return netip.AddrFrom4(p.Addr), true
	case windows.AF_INET6:
		p := (*syscall.RawSockaddrInet6)(unsafe.Pointer(sa.Sockaddr))
		a := netip.AddrFrom16(p.Addr).Unmap()
		if a.Is6() && a.IsLinkLocalUnicast() && p.Scope_id != 0 {
			a = a.WithZone(strconv.FormatUint(uint64(p.Scope_id), 10))
		}
		return a, true
	}
	return netip.Addr{}, false
}

// dnsPlaceholder: the three well-known site-local DNS placeholders
// (prefix FEC0:0:0:FFFF, interface IDs 1 to 3), built from bytes.
func dnsPlaceholder(a netip.Addr) bool {
	if !a.Is6() || a.Is4In6() {
		return false
	}
	b := a.As16()
	prefix := [14]byte{0xfe, 0xc0, 0, 0, 0, 0, 0xff, 0xff}
	return [14]byte(b[:14]) == prefix && b[14] == 0 && b[15] >= 1 && b[15] <= 3
}
