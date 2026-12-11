package overlay

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"

	quic "github.com/apernet/quic-go"
)

func (manager *Manager) SetInboundDial(dial InboundDial) {
	manager.inboundMu.Lock()
	manager.inbound = dial
	manager.inboundMu.Unlock()
}

func (manager *Manager) route(address netip.Addr) *network {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	for _, current := range manager.networks {
		if current.cfg.Enabled && (current.id.IPv4.Contains(address) || current.id.IPv6.Contains(address)) {
			return current
		}
	}
	return nil
}

func (manager *Manager) Covers(address netip.Addr) bool { return manager.route(address) != nil }

func (manager *Manager) Source(target netip.Addr) netip.Addr {
	current := manager.route(target)
	if current == nil {
		return netip.Addr{}
	}
	if target.Is6() {
		return current.id.DeviceIPv6(current.device)
	}
	current.mu.Lock()
	defer current.mu.Unlock()
	return current.id.AllocateIPv4(current.snapshotLocked())[current.device]
}

func (manager *Manager) Dial(ctx context.Context, protocol string, source, target netip.AddrPort) (net.Conn, error) {
	var kind byte
	switch protocol {
	case "tcp":
		kind = protocolTCP
	case "udp":
		kind = protocolUDP
	default:
		return nil, net.UnknownNetworkError(protocol)
	}
	flow, err := manager.open(ctx, kind, source, target)
	if err != nil {
		return nil, err
	}
	return flow, nil
}

func (manager *Manager) Echo(ctx context.Context, source, target netip.Addr) error {
	flow, err := manager.open(ctx, protocolEcho, netip.AddrPortFrom(source, 0), netip.AddrPortFrom(target, 0))
	if err != nil {
		return err
	}
	_ = flow.Close()
	return nil
}

func (manager *Manager) open(ctx context.Context, kind byte, source, target netip.AddrPort) (*relayFlow, error) {
	current := manager.route(target.Addr())
	if current == nil {
		return nil, ErrUnreachable
	}
	current.mu.Lock()
	ipv4 := current.id.AllocateIPv4(current.snapshotLocked())
	var device DeviceID
	var tag Tag
	var plane *relay
	if current.ownsLocked(current.device, source.Addr(), ipv4) && source.Addr().BitLen() == target.Addr().BitLen() {
		for candidate := range current.records {
			if !current.ownsLocked(candidate, target.Addr(), ipv4) {
				continue
			}
			if selected, live := current.peerLocked(candidate, ""); selected != nil {
				plane, device, tag = selected, candidate, live.tag
				break
			}
		}
	}
	current.mu.Unlock()
	if device == "" {
		return nil, ErrUnreachable
	}
	return plane.open(ctx, device, tag, kind, source, target)
}

func (manager *Manager) Resolve(name string) (addresses []netip.Addr, handled bool) {
	labels := strings.Split(strings.ToLower(strings.TrimSuffix(name, ".")), ".")
	manager.mu.Lock()
	defer manager.mu.Unlock()
	for _, current := range manager.networks {
		if !current.cfg.Enabled || labels[len(labels)-1] != current.cfg.Name {
			continue
		}
		if len(labels) != 2 {
			return nil, true
		}
		current.mu.Lock()
		defer current.mu.Unlock()
		var device DeviceID
		for candidate, record := range current.records {
			if record.Name.Value != labels[0] {
				continue
			}
			if device != "" {
				return nil, true
			}
			device = candidate
		}
		if device == "" {
			return nil, true
		}
		return []netip.Addr{current.id.AllocateIPv4(current.snapshotLocked())[device], current.id.DeviceIPv6(device)}, true
	}
	return nil, false
}

type relayFlow struct {
	*quic.Stream
	source, target  netip.AddrPort
	udp             bool
	readMu, writeMu sync.Mutex
}

func (flow *relayFlow) LocalAddr() net.Addr  { return net.UDPAddrFromAddrPort(flow.source) }
func (flow *relayFlow) RemoteAddr() net.Addr { return net.UDPAddrFromAddrPort(flow.target) }
func (flow *relayFlow) CloseWrite() error    { return flow.Stream.Close() }
func (flow *relayFlow) Close() error {
	flow.CancelRead(0)
	return flow.Stream.Close()
}

func (flow *relayFlow) Read(buffer []byte) (int, error) {
	if !flow.udp {
		return flow.Stream.Read(buffer)
	}
	flow.readMu.Lock()
	defer flow.readMu.Unlock()
	var header [2]byte
	if _, err := io.ReadFull(flow.Stream, header[:]); err != nil {
		flow.CancelRead(1)
		return 0, err
	}
	size := int(binary.BigEndian.Uint16(header[:]))
	read, err := io.ReadFull(flow.Stream, buffer[:min(size, len(buffer))])
	if err == nil && read < size {
		_, err = io.CopyN(io.Discard, flow.Stream, int64(size-read))
	}
	if err != nil {
		flow.CancelRead(1)
	}
	return read, err
}

func (flow *relayFlow) Write(buffer []byte) (int, error) {
	if !flow.udp {
		return flow.Stream.Write(buffer)
	}
	if len(buffer) > 65535 {
		return 0, ErrRoomFrameTooLarge
	}
	flow.writeMu.Lock()
	defer flow.writeMu.Unlock()
	var header [2]byte
	binary.BigEndian.PutUint16(header[:], uint16(len(buffer)))
	if _, err := flow.Stream.Write(header[:]); err != nil {
		flow.CancelWrite(1)
		return 0, err
	}
	written, err := flow.Stream.Write(buffer)
	if err != nil {
		flow.CancelWrite(1)
	}
	return written, err
}

func Bridge(ctx context.Context, left, right net.Conn, datagrams bool) {
	closeBoth := func() { left.Close(); right.Close() }
	stop := context.AfterFunc(ctx, closeBoth)
	defer stop()
	defer closeBoth()
	var deadlineMu sync.Mutex
	refresh := func() {
		deadlineMu.Lock()
		defer deadlineMu.Unlock()
		deadline := time.Now().Add(time.Minute)
		left.SetDeadline(deadline)
		right.SetDeadline(deadline)
	}
	copyTo := func(destination, source net.Conn) {
		if datagrams {
			buffer := make([]byte, 65535)
			for {
				size, err := source.Read(buffer)
				if err != nil {
					break
				}
				refresh()
				if _, err := destination.Write(buffer[:size]); err != nil {
					break
				}
			}
			closeBoth()
			return
		}
		if _, err := io.Copy(destination, source); err == nil {
			if closer, ok := destination.(interface{ CloseWrite() error }); ok && closer.CloseWrite() == nil {
				return
			}
		}
		closeBoth()
	}
	if datagrams {
		refresh()
	}
	done := make(chan struct{})
	go func() { defer close(done); copyTo(left, right) }()
	copyTo(right, left)
	<-done
}
