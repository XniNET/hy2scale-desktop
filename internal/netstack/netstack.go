// Package netstack terminates the TCP connections and UDP flows that the
// system sends into the TUN, with the gVisor network stack, and hands them
// to a Handler as ordinary connections. ICMP echo requests are taken out
// before the stack sees them: the stack would answer them itself for any
// address, faking reachability; the Handler decides how they are answered.
package netstack

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/netip"
	"sync"

	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv6"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

// Device is the packet side (platform.Tun satisfies it).
type Device interface {
	Read(b []byte) (int, error)
	Write(b []byte) error
	MTU() int
}

// Handler receives what the stack terminates. Each call runs in its own
// goroutine and owns its connection.
type Handler interface {
	// HandleTCP: a connection from src to dst; the handshake is done.
	HandleTCP(src, dst netip.AddrPort, c *TCPConn)
	// HandleUDP: the first datagram of a flow from src to dst arrived; c
	// reads and writes the flow's datagrams.
	HandleUDP(src, dst netip.AddrPort, c net.Conn)
	// HandleEcho: an ICMP echo request; call e.Reply to answer it (once,
	// any time; never to leave it unanswered).
	HandleEcho(e *Echo)
}

// TCPConn is a terminated TCP connection.
type TCPConn struct {
	*gonet.TCPConn
	ep tcpip.Endpoint
}

// Reset aborts the connection with a RST (a reject).
func (c *TCPConn) Reset() {
	c.ep.Abort()
}

// Stack is one running network stack on a device.
type Stack struct {
	dev Device
	h   Handler
	s   *stack.Stack
	ep  *channel.Endpoint

	wmu sync.Mutex // serialises device writes
}

const nicID = 1

// New builds the stack on dev; Run starts it.
func New(dev Device, h Handler) (*Stack, error) {
	s := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol, ipv6.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol},
	})
	ep := channel.New(1024, uint32(dev.MTU()), "")
	if err := s.CreateNIC(nicID, ep); err != nil {
		return nil, errors.New(err.String())
	}
	// Take every destination: the stack stands in for the whole network.
	s.SetPromiscuousMode(nicID, true)
	s.SetSpoofing(nicID, true)
	s.SetRouteTable([]tcpip.Route{
		{Destination: header.IPv4EmptySubnet, NIC: nicID},
		{Destination: header.IPv6EmptySubnet, NIC: nicID},
	})
	sack := tcpip.TCPSACKEnabled(true)
	s.SetTransportProtocolOption(tcp.ProtocolNumber, &sack)
	ns := &Stack{dev: dev, h: h, s: s, ep: ep}
	tf := tcp.NewForwarder(s, 0, 2048, ns.onTCP)
	s.SetTransportProtocolHandler(tcp.ProtocolNumber, tf.HandlePacket)
	uf := udp.NewForwarder(s, ns.onUDP)
	s.SetTransportProtocolHandler(udp.ProtocolNumber, uf.HandlePacket)
	return ns, nil
}

// Run moves packets between the device and the stack until ctx ends or
// the device fails.
func (ns *Stack) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		for {
			pkt := ns.ep.ReadContext(ctx)
			if pkt == nil {
				return
			}
			b := pkt.ToView().AsSlice()
			ns.write(b)
			pkt.DecRef()
		}
	}()
	buf := make([]byte, 65535)
	for {
		n, err := ns.dev.Read(buf)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		if n == 0 {
			continue
		}
		p := buf[:n]
		if e := parseEcho(p); e != nil {
			e.ns = ns
			go ns.h.HandleEcho(e)
			continue
		}
		var proto tcpip.NetworkProtocolNumber
		switch p[0] >> 4 {
		case 4:
			proto = header.IPv4ProtocolNumber
		case 6:
			proto = header.IPv6ProtocolNumber
		default:
			continue
		}
		pkt := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(append([]byte(nil), p...))})
		ns.ep.InjectInbound(proto, pkt)
		pkt.DecRef()
	}
}

// Close stops the stack.
func (ns *Stack) Close() {
	ns.ep.Close()
	ns.s.Close()
}

func (ns *Stack) write(b []byte) {
	ns.wmu.Lock()
	ns.dev.Write(b)
	ns.wmu.Unlock()
}

func addrPort(a tcpip.Address, port uint16) netip.AddrPort {
	ip, _ := netip.AddrFromSlice(a.AsSlice())
	return netip.AddrPortFrom(ip.Unmap(), port)
}

func (ns *Stack) onTCP(r *tcp.ForwarderRequest) {
	id := r.ID()
	var wq waiter.Queue
	ep, err := r.CreateEndpoint(&wq)
	if err != nil {
		r.Complete(true)
		return
	}
	r.Complete(false)
	ep.SocketOptions().SetKeepAlive(true)
	c := &TCPConn{TCPConn: gonet.NewTCPConn(&wq, ep), ep: ep}
	src := addrPort(id.RemoteAddress, id.RemotePort)
	dst := addrPort(id.LocalAddress, id.LocalPort)
	go ns.h.HandleTCP(src, dst, c)
}

func (ns *Stack) onUDP(r *udp.ForwarderRequest) {
	id := r.ID()
	var wq waiter.Queue
	ep, err := r.CreateEndpoint(&wq)
	if err != nil {
		return
	}
	c := gonet.NewUDPConn(&wq, ep)
	src := addrPort(id.RemoteAddress, id.RemotePort)
	dst := addrPort(id.LocalAddress, id.LocalPort)
	go ns.h.HandleUDP(src, dst, c)
}

// Echo is one ICMP echo request taken out of the device's packets.
type Echo struct {
	Src, Dst netip.Addr
	ID, Seq  uint16
	Data     []byte
	TTL      uint8 // IPv4 TTL / IPv6 hop limit of the request

	ns   *Stack
	once sync.Once
}

// Reply sends the echo reply (as if from Dst) with data (nil = the
// request's data).
func (e *Echo) Reply(data []byte) {
	e.once.Do(func() {
		if data == nil {
			data = e.Data
		}
		e.ns.write(buildEchoReply(e, data))
	})
}

// parseEcho returns the echo request in p, or nil.
func parseEcho(p []byte) *Echo {
	switch {
	case len(p) >= header.IPv4MinimumSize+8 && p[0]>>4 == 4:
		ip := header.IPv4(p)
		if !ip.IsValid(len(p)) || ip.Protocol() != uint8(header.ICMPv4ProtocolNumber) || ip.More() || ip.FragmentOffset() != 0 {
			return nil
		}
		icmp := header.ICMPv4(ip.Payload())
		if len(icmp) < header.ICMPv4MinimumSize || icmp.Type() != header.ICMPv4Echo {
			return nil
		}
		sa, da := ip.SourceAddress(), ip.DestinationAddress()
		src, _ := netip.AddrFromSlice(sa.AsSlice())
		dst, _ := netip.AddrFromSlice(da.AsSlice())
		return &Echo{Src: src, Dst: dst, ID: icmp.Ident(), Seq: icmp.Sequence(), TTL: ip.TTL(),
			Data: append([]byte(nil), icmp.Payload()...)}
	case len(p) >= header.IPv6MinimumSize+8 && p[0]>>4 == 6:
		ip := header.IPv6(p)
		if !ip.IsValid(len(p)) || ip.TransportProtocol() != header.ICMPv6ProtocolNumber {
			return nil
		}
		icmp := header.ICMPv6(ip.Payload())
		if len(icmp) < header.ICMPv6EchoMinimumSize || icmp.Type() != header.ICMPv6EchoRequest {
			return nil
		}
		sa, da := ip.SourceAddress(), ip.DestinationAddress()
		src, _ := netip.AddrFromSlice(sa.AsSlice())
		dst, _ := netip.AddrFromSlice(da.AsSlice())
		return &Echo{Src: src, Dst: dst, ID: icmp.Ident(), Seq: icmp.Sequence(), TTL: ip.HopLimit(),
			Data: append([]byte(nil), icmp.Payload()...)}
	}
	return nil
}

// buildEchoReply builds the reply packet from e.Dst to e.Src.
func buildEchoReply(e *Echo, data []byte) []byte {
	if e.Src.Is4() {
		b := make([]byte, header.IPv4MinimumSize+header.ICMPv4MinimumSize+len(data))
		ip := header.IPv4(b)
		ip.Encode(&header.IPv4Fields{
			TotalLength: uint16(len(b)), TTL: 64, Protocol: uint8(header.ICMPv4ProtocolNumber),
			SrcAddr: tcpip.AddrFrom4(e.Dst.As4()), DstAddr: tcpip.AddrFrom4(e.Src.As4()),
		})
		ip.SetChecksum(^ip.CalculateChecksum())
		icmp := header.ICMPv4(ip.Payload())
		icmp.SetType(header.ICMPv4EchoReply)
		icmp.SetCode(0)
		icmp.SetIdent(e.ID)
		icmp.SetSequence(e.Seq)
		copy(icmp.Payload(), data)
		icmp.SetChecksum(0)
		icmp.SetChecksum(^checksum(icmp, 0))
		return b
	}
	b := make([]byte, header.IPv6MinimumSize+header.ICMPv6EchoMinimumSize+len(data))
	ip := header.IPv6(b)
	src, dst := tcpip.AddrFrom16(e.Dst.As16()), tcpip.AddrFrom16(e.Src.As16())
	ip.Encode(&header.IPv6Fields{
		PayloadLength: uint16(header.ICMPv6EchoMinimumSize + len(data)), TransportProtocol: header.ICMPv6ProtocolNumber,
		HopLimit: 64, SrcAddr: src, DstAddr: dst,
	})
	icmp := header.ICMPv6(ip.Payload())
	icmp.SetType(header.ICMPv6EchoReply)
	icmp.SetCode(0)
	icmp.SetIdent(e.ID)
	icmp.SetSequence(e.Seq)
	copy(icmp.Payload(), data)
	icmp.SetChecksum(0)
	icmp.SetChecksum(header.ICMPv6Checksum(header.ICMPv6ChecksumParams{
		Header: icmp[:header.ICMPv6EchoMinimumSize], Src: src, Dst: dst, PayloadCsum: checksum(data, 0), PayloadLen: len(data),
	}))
	return b
}

// checksum is the Internet checksum's one's-complement sum of b.
func checksum(b []byte, initial uint32) uint16 {
	sum := initial
	for i := 0; i+1 < len(b); i += 2 {
		sum += uint32(binary.BigEndian.Uint16(b[i:]))
	}
	if len(b)%2 == 1 {
		sum += uint32(b[len(b)-1]) << 8
	}
	for sum>>16 != 0 {
		sum = sum&0xffff + sum>>16
	}
	return uint16(sum)
}
