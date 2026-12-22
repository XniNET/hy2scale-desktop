//go:build darwin

package darwin

import "net/netip"

// The kernel finds the default route of a scoped lookup (a socket bound to
// an interface with IP_BOUND_IF) by the key 0.0.0.0 or ::, which any
// prefix starting there has: with 0.0.0.0/1 on the Tun it takes that one
// for the default, sees another interface than the socket's and answers
// "network is unreachable" to every bound socket. So such a prefix is
// installed as the ranges it is made of, less the lowest one (0.0.0.0/8
// and ::/16, which hold no address to reach).
const (
	lowest4 = 8
	lowest6 = 16
)

// withoutDefaultKey replaces the prefixes that start at 0.0.0.0 or ::.
func withoutDefaultKey(prefixes []netip.Prefix) []netip.Prefix {
	out := make([]netip.Prefix, 0, len(prefixes))
	for _, p := range prefixes {
		p = p.Masked()
		if !p.Addr().IsUnspecified() || p.IsSingleIP() {
			out = append(out, p)
			continue
		}
		lowest := lowest6
		if p.Addr().Is4() {
			lowest = lowest4
		}
		for bits := p.Bits() + 1; bits <= lowest; bits++ {
			// the upper half of the /(bits-1) that starts at zero
			b := p.Addr().AsSlice()
			b[(bits-1)/8] |= 0x80 >> ((bits - 1) % 8)
			a, _ := netip.AddrFromSlice(b)
			out = append(out, netip.PrefixFrom(a, bits))
		}
	}
	return out
}
