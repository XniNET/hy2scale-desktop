//go:build darwin

package darwin

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"net/netip"
	"time"

	"golang.org/x/sys/unix"
)

// Ping sends an echo request over the uplink with an ICMP datagram socket
// bound to it (IP_BOUND_IF), so a destination routed into the utun is
// still pinged directly; the capture guard lets it out (ping_pass.go).
func (p *darwinPlatform) Ping(ctx context.Context, dst netip.Addr, seq uint16, data []byte, ttl int) ([]byte, error) {
	up, err := p.Uplink()
	if err != nil {
		return nil, err
	}
	dst = dst.Unmap()
	if err := p.passPing(dst); err != nil {
		return nil, err
	}
	v6 := dst.Is6()
	af, proto, typ, reply := unix.AF_INET, unix.IPPROTO_ICMP, byte(8), byte(0)
	if v6 {
		af, proto, typ, reply = unix.AF_INET6, unix.IPPROTO_ICMPV6, 128, 129
	}
	fd, err := unix.Socket(af, unix.SOCK_DGRAM, proto)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)
	if v6 {
		err = unix.SetsockoptInt(fd, unix.IPPROTO_IPV6, unix.IPV6_BOUND_IF, up.Index)
		if err == nil && ttl > 0 {
			err = unix.SetsockoptInt(fd, unix.IPPROTO_IPV6, unix.IPV6_UNICAST_HOPS, ttl)
		}
	} else {
		err = unix.SetsockoptInt(fd, unix.IPPROTO_IP, unix.IP_BOUND_IF, up.Index)
		if err == nil && ttl > 0 {
			err = unix.SetsockoptInt(fd, unix.IPPROTO_IP, unix.IP_TTL, ttl)
		}
	}
	if err != nil {
		return nil, err
	}
	// The identifier is the kernel's business on datagram sockets; the
	// reply is matched by sequence number and data.
	msg := make([]byte, 8+len(data))
	msg[0] = typ
	binary.BigEndian.PutUint16(msg[6:], seq)
	copy(msg[8:], data)
	if !v6 { // the kernel computes the ICMPv6 checksum itself
		binary.BigEndian.PutUint16(msg[2:], icmpChecksum(msg))
	}
	var sa unix.Sockaddr
	if v6 {
		sa = &unix.SockaddrInet6{Addr: dst.As16()}
	} else {
		sa = &unix.SockaddrInet4{Addr: dst.As4()}
	}
	if err := unix.Sendto(fd, msg, 0, sa); err != nil {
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
		tv := unix.NsecToTimeval(left.Nanoseconds())
		unix.SetsockoptTimeval(fd, unix.SOL_SOCKET, unix.SO_RCVTIMEO, &tv)
		n, from, err := unix.Recvfrom(fd, buf, 0)
		if err != nil {
			if errors.Is(err, unix.EAGAIN) || errors.Is(err, unix.EINTR) {
				continue
			}
			return nil, err
		}
		if !sameAddr(from, dst) {
			continue
		}
		b := buf[:n]
		if !v6 && n > 0 && b[0]>>4 == 4 { // IPv4 datagram sockets include the IP header
			b = b[int(b[0]&0x0f)*4:]
		}
		if len(b) < 8 || b[0] != reply || binary.BigEndian.Uint16(b[6:]) != seq || !bytes.Equal(b[8:], data) {
			continue
		}
		return append([]byte(nil), b[8:]...), nil
	}
}

func sameAddr(sa unix.Sockaddr, a netip.Addr) bool {
	switch s := sa.(type) {
	case *unix.SockaddrInet4:
		return netip.AddrFrom4(s.Addr) == a
	case *unix.SockaddrInet6:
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
