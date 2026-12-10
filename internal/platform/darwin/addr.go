//go:build darwin

package darwin

import (
	"encoding/binary"
	"fmt"
	"math/bits"
	"net/netip"
	"syscall"
	"unsafe"

	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

const (
	// netinet6/in6_var.h; sizes for LP64 (in6_aliasreq 128, in6_ifreq 288).
	siocAIFADDRIn6 = 0x8080691a // _IOW('i', 26, struct in6_aliasreq)
	siocDIFADDRIn6 = 0x81206919 // _IOW('i', 25, struct in6_ifreq)

	in6IffNodad         = 0x0020     // IN6_IFF_NODAD
	nd6InfiniteLifetime = 0xffffffff // ND6_INFINITE_LIFETIME
)

// ifState is an interface's flags and addresses as the kernel reports them.
type ifState struct {
	exists bool
	flags  int
	addrs  []netip.Prefix // excluding IPv6 link-local
	ll     []netip.Prefix // IPv6 link-local
}

// readInterface reads one interface's flags and addresses (NET_RT_IFLIST).
func readInterface(index int) (ifState, error) {
	var st ifState
	b, err := route.FetchRIB(unix.AF_UNSPEC, route.RIBTypeInterface, index)
	if err != nil {
		return st, err
	}
	msgs, err := route.ParseRIB(route.RIBTypeInterface, b)
	if err != nil {
		return st, err
	}
	for _, m := range msgs {
		switch m := m.(type) {
		case *route.InterfaceMessage:
			if m.Index == index {
				st.exists = true
				st.flags = m.Flags
			}
		case *route.InterfaceAddrMessage:
			if m.Index != index || len(m.Addrs) <= unix.RTAX_IFA {
				continue
			}
			a, ok := toAddr(m.Addrs[unix.RTAX_IFA])
			if !ok {
				continue
			}
			bitsN := a.BitLen()
			if mk := m.Addrs[unix.RTAX_NETMASK]; mk != nil {
				if n, ok := maskBits(mk, a.Is6()); ok {
					bitsN = n
				}
			}
			p := netip.PrefixFrom(a, bitsN)
			if a.Is6() && a.IsLinkLocalUnicast() {
				st.ll = append(st.ll, p)
			} else {
				st.addrs = append(st.addrs, p)
			}
		}
	}
	return st, nil
}

func toAddr(a route.Addr) (netip.Addr, bool) {
	switch a := a.(type) {
	case *route.Inet4Addr:
		return netip.AddrFrom4(a.IP), true
	case *route.Inet6Addr:
		return netip.AddrFrom16(a.IP), true
	}
	return netip.Addr{}, false
}

// maskBits converts a netmask address to a prefix length.
func maskBits(a route.Addr, v6 bool) (int, bool) {
	var b []byte
	switch a := a.(type) {
	case *route.Inet4Addr:
		if v6 {
			return 0, false
		}
		b = a.IP[:]
	case *route.Inet6Addr:
		if !v6 {
			return 0, false
		}
		b = a.IP[:]
	default:
		return 0, false
	}
	n := 0
	for _, x := range b {
		if x == 0xff {
			n += 8
			continue
		}
		n += bits.LeadingZeros8(^x)
		break
	}
	return n, true
}

func sockaddr4(a netip.Addr) [16]byte {
	var s [16]byte
	s[0] = 16
	s[1] = unix.AF_INET
	a4 := a.As4()
	copy(s[4:8], a4[:])
	return s
}

func sockaddr6(a netip.Addr) [28]byte {
	var s [28]byte
	s[0] = 28
	s[1] = unix.AF_INET6
	a16 := a.As16()
	copy(s[8:24], a16[:])
	return s
}

func maskAddr(bitsN, total int) netip.Addr {
	var b [16]byte
	for i := 0; i < bitsN; i++ {
		b[i/8] |= 0x80 >> (i % 8)
	}
	if total == 32 {
		return netip.AddrFrom4([4]byte(b[:4]))
	}
	return netip.AddrFrom16(b)
}

// addAddr adds p to the interface. IPv4 on a utun (point-to-point) uses the
// address itself as the destination, with the prefix length as the mask.
func addAddr(ifname string, p netip.Prefix) error {
	a := p.Addr()
	if a.Is4() {
		fd, err := inetSocket(unix.AF_INET)
		if err != nil {
			return err
		}
		defer unix.Close(fd)
		// struct ifaliasreq: name[16], addr, broadaddr (dst), mask.
		var req [64]byte
		copy(req[0:16], ifname)
		s := sockaddr4(a)
		copy(req[16:32], s[:])
		copy(req[32:48], s[:])
		m := sockaddr4(maskAddr(p.Bits(), 32))
		copy(req[48:64], m[:])
		if err := ioctl(fd, unix.SIOCAIFADDR, unsafe.Pointer(&req[0])); err != nil {
			return fmt.Errorf("SIOCAIFADDR %s %s: %w", ifname, p, err)
		}
		return nil
	}
	fd, err := inetSocket(unix.AF_INET6)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	// struct in6_aliasreq: name[16], addr(28), dstaddr(28), prefixmask(28),
	// flags int32, lifetime {expire, preferred int64; vltime, pltime uint32}.
	var req [128]byte
	copy(req[0:16], ifname)
	s := sockaddr6(a)
	copy(req[16:44], s[:])
	m := sockaddr6(maskAddr(p.Bits(), 128))
	copy(req[72:100], m[:])
	binary.NativeEndian.PutUint32(req[100:104], in6IffNodad)
	binary.NativeEndian.PutUint32(req[120:124], nd6InfiniteLifetime)
	binary.NativeEndian.PutUint32(req[124:128], nd6InfiniteLifetime)
	if err := ioctl(fd, siocAIFADDRIn6, unsafe.Pointer(&req[0])); err != nil {
		return fmt.Errorf("SIOCAIFADDR_IN6 %s %s: %w", ifname, p, err)
	}
	return nil
}

func delAddr(ifname string, p netip.Prefix) error {
	a := p.Addr()
	if a.Is4() {
		fd, err := inetSocket(unix.AF_INET)
		if err != nil {
			return err
		}
		defer unix.Close(fd)
		var req [32]byte // struct ifreq
		copy(req[0:16], ifname)
		s := sockaddr4(a)
		copy(req[16:32], s[:])
		if err := ioctl(fd, unix.SIOCDIFADDR, unsafe.Pointer(&req[0])); err != nil {
			return fmt.Errorf("SIOCDIFADDR %s %s: %w", ifname, p, err)
		}
		return nil
	}
	fd, err := inetSocket(unix.AF_INET6)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	var req [288]byte // struct in6_ifreq
	copy(req[0:16], ifname)
	s := sockaddr6(a)
	copy(req[16:44], s[:])
	if err := ioctl(fd, siocDIFADDRIn6, unsafe.Pointer(&req[0])); err != nil {
		if err == syscall.EADDRNOTAVAIL {
			return nil
		}
		return fmt.Errorf("SIOCDIFADDR_IN6 %s %s: %w", ifname, p, err)
	}
	return nil
}
