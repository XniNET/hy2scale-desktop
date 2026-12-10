//go:build windows

package windows

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"time"

	"golang.org/x/sys/windows"
)

const (
	ipTTL    = 4 // IP_TTL
	ipv6Hops = 4 // IPV6_UNICAST_HOPS
)

// Ping sends an echo request over the uplink from a raw ICMP socket bound
// to the uplink's address and interface (IP_UNICAST_IF), so a destination
// routed into the adapter is still pinged directly. Needs administrator
// rights, which the service has.
func (p *plat) Ping(ctx context.Context, dst netip.Addr, seq uint16, data []byte, ttl int) ([]byte, error) {
	up, err := p.Uplink()
	if err != nil {
		return nil, err
	}
	dst = dst.Unmap()
	v6 := dst.Is6()
	src, err := uplinkAddr(up.Index, v6)
	if err != nil {
		return nil, err
	}
	af, proto, typ, reply := int32(windows.AF_INET), int32(windows.IPPROTO_ICMP), byte(8), byte(0)
	if v6 {
		af, proto, typ, reply = windows.AF_INET6, windows.IPPROTO_ICMPV6, 128, 129
	}
	s, err := windows.Socket(int(af), windows.SOCK_RAW, int(proto))
	if err != nil {
		return nil, err
	}
	defer windows.Closesocket(s)
	var bindSA, dstSA windows.Sockaddr
	if v6 {
		bindSA, dstSA = &windows.SockaddrInet6{Addr: src.As16()}, &windows.SockaddrInet6{Addr: dst.As16()}
		err = windows.SetsockoptInt(s, windows.IPPROTO_IPV6, ipv6UnicastIf, up.Index)
		if err == nil && ttl > 0 {
			err = windows.SetsockoptInt(s, windows.IPPROTO_IPV6, ipv6Hops, ttl)
		}
	} else {
		bindSA, dstSA = &windows.SockaddrInet4{Addr: src.As4()}, &windows.SockaddrInet4{Addr: dst.As4()}
		var nb [4]byte
		binary.BigEndian.PutUint32(nb[:], uint32(up.Index)) // IPv4 wants network byte order
		err = windows.SetsockoptInt(s, windows.IPPROTO_IP, ipUnicastIf, int(binary.LittleEndian.Uint32(nb[:])))
		if err == nil && ttl > 0 {
			err = windows.SetsockoptInt(s, windows.IPPROTO_IP, ipTTL, ttl)
		}
	}
	if err != nil {
		return nil, err
	}
	if err := windows.Bind(s, bindSA); err != nil {
		return nil, fmt.Errorf("bind %s: %w", src, err)
	}
	const id = 0x4832
	msg := make([]byte, 8+len(data))
	msg[0] = typ
	binary.BigEndian.PutUint16(msg[4:], id)
	binary.BigEndian.PutUint16(msg[6:], seq)
	copy(msg[8:], data)
	if !v6 { // raw ICMPv6 sockets compute the checksum themselves
		binary.BigEndian.PutUint16(msg[2:], icmpChecksum(msg))
	}
	if err := windows.Sendto(s, msg, 0, dstSA); err != nil {
		return nil, err
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(5 * time.Second)
	}
	buf := make([]byte, 65536)
	for {
		left := time.Until(deadline)
		if left <= 0 || ctx.Err() != nil {
			return nil, context.DeadlineExceeded
		}
		windows.SetsockoptInt(s, windows.SOL_SOCKET, windows.SO_RCVTIMEO, int(left/time.Millisecond)+1)
		n, from, err := windows.Recvfrom(s, buf, 0)
		if err != nil {
			if errors.Is(err, windows.WSAETIMEDOUT) {
				continue
			}
			return nil, err
		}
		if !sameAddr(from, dst) {
			continue
		}
		b := buf[:n]
		if !v6 && n > 0 && b[0]>>4 == 4 { // raw IPv4 sockets include the IP header
			b = b[int(b[0]&0x0f)*4:]
		}
		if len(b) < 8 || b[0] != reply || binary.BigEndian.Uint16(b[4:]) != id ||
			binary.BigEndian.Uint16(b[6:]) != seq || !bytes.Equal(b[8:], data) {
			continue
		}
		return append([]byte(nil), b[8:]...), nil
	}
}

// uplinkAddr is a unicast address of the interface in the family.
func uplinkAddr(index int, v6 bool) (netip.Addr, error) {
	ifi, err := net.InterfaceByIndex(index)
	if err != nil {
		return netip.Addr{}, err
	}
	addrs, err := ifi.Addrs()
	if err != nil {
		return netip.Addr{}, err
	}
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		ip, ok := netip.AddrFromSlice(ipn.IP)
		if !ok {
			continue
		}
		ip = ip.Unmap()
		if ip.Is6() == v6 && !ip.IsLinkLocalUnicast() {
			return ip, nil
		}
	}
	return netip.Addr{}, fmt.Errorf("uplink %s has no address of the family", ifi.Name)
}

func sameAddr(sa windows.Sockaddr, a netip.Addr) bool {
	switch s := sa.(type) {
	case *windows.SockaddrInet4:
		return netip.AddrFrom4(s.Addr) == a
	case *windows.SockaddrInet6:
		return netip.AddrFrom16(s.Addr) == a
	}
	return false
}

func icmpChecksum(b []byte) uint16 {
	var sum uint32
	for i := 0; i+1 < len(b); i += 2 {
		sum += uint32(binary.BigEndian.Uint16(b[i:]))
	}
	if len(b)%2 == 1 {
		sum += uint32(b[len(b)-1]) << 8
	}
	for sum>>16 != 0 {
		sum = sum&0xffff + sum>>16
	}
	return ^uint16(sum)
}
