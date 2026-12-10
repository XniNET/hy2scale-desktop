package client

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/FrankoonG/hy2scale/core/policy"
	"github.com/xninets/hy2scale-desktop/internal/engine"
	"github.com/xninets/hy2scale-desktop/internal/netstack"
	"github.com/xninets/hy2scale-desktop/internal/platform"
)

// handler serves the flows the network stack terminates.
type handler Client

func (h *handler) c() *Client { return (*Client)(h) }

func isDNS(dst netip.AddrPort) bool {
	a := dst.Addr()
	return dst.Port() == 53 && (a == DNSAddr4 || a == DNSAddr6)
}

func (h *handler) HandleTCP(src, dst netip.AddrPort, conn *netstack.TCPConn) {
	ctx := context.Background()
	if isDNS(dst) {
		h.c().dns.ServeTCP(ctx, conn)
		return
	}
	t := h.c().flows
	host := h.c().eng.Names().Lookup(dst.Addr())
	up, peeked, d, err := h.c().eng.DialTCP(ctx, engine.Flow{Network: "tcp", Src: src, Dst: dst}, conn)
	fi := describe("tcp", src, dst, host, d)
	if err != nil {
		t.ended(fi, err)
		if deny, reject := engine.IsDeny(err); deny && !reject {
			blackhole(conn)
			return
		}
		conn.Reset() // a reject, or the destination is unreachable
		return
	}
	f := t.add(fi, func() { conn.Close(); up.Close() })
	if len(peeked) > 0 {
		n, err := up.Write(peeked)
		t.count(f, true, n)
		if err != nil {
			up.Close()
			conn.Reset()
			t.done(f, err)
			return
		}
	}
	relayTCP(conn, up, t, f)
	t.done(f, nil)
}

// blackholeFor bounds how long a dropped TCP connection is held.
const blackholeFor = 2 * time.Minute

// blackhole is a silent drop after the handshake (the decision may need
// the client's first bytes, so the handshake is already done): nothing is
// answered and nothing is closed until the client gives up, or until
// blackholeFor, as with a destination that never responds.
func blackhole(conn *netstack.TCPConn) {
	conn.SetDeadline(time.Now().Add(blackholeFor))
	io.Copy(io.Discard, conn)
	conn.Reset()
}

type closeWriter interface{ CloseWrite() error }

// halfCloseGrace bounds how long the surviving direction may run after
// the other one ended (as hy2scale's proxies do): long enough for a
// request/response to finish, short enough that a peer that never sends
// its FIN cannot hold the flow.
const halfCloseGrace = 30 * time.Second

// relayTCP copies both ways. When a direction reaches EOF the other side
// gets a half-close (CloseWrite) so it sees a clean FIN and its response
// still flows back; a connection that cannot carry a half-close (a relay
// stream: hysteria's Close also cancels reading) is left open instead,
// and in both cases the surviving direction is bounded by
// halfCloseGrace. A copy error tears both down.
// a is the device's side, b the upstream; bytes a→b count as up.
func relayTCP(a, b net.Conn, t *flows, f *flow) {
	var wg sync.WaitGroup
	var once sync.Once
	abort := func() { once.Do(func() { a.Close(); b.Close() }) }
	cp := func(dst, src net.Conn) {
		defer wg.Done()
		if _, err := io.Copy(countWriter{w: dst, t: t, f: f, up: dst == b}, src); err != nil {
			abort()
			return
		}
		halfClose(dst)
		src.SetReadDeadline(time.Now().Add(halfCloseGrace))
		dst.SetReadDeadline(time.Now().Add(halfCloseGrace))
	}
	wg.Add(2)
	go cp(a, b)
	go cp(b, a)
	wg.Wait()
	a.Close()
	b.Close()
}

// halfClose ends c's write side only, when it can.
func halfClose(c net.Conn) {
	if cw, ok := c.(closeWriter); ok {
		cw.CloseWrite()
		return
	}
	if nh, ok := c.(interface{ NoHalfClose() bool }); ok && nh.NoHalfClose() {
		return // closing would abort the response still in flight
	}
	c.Close()
}

// udpIdle ends a UDP flow with no traffic either way.
const udpIdle = 2 * time.Minute

func (h *handler) HandleUDP(src, dst netip.AddrPort, conn net.Conn) {
	ctx := context.Background()
	if isDNS(dst) {
		h.c().dns.ServeUDP(ctx, conn)
		return
	}
	defer conn.Close()
	t := h.c().flows
	host := h.c().eng.Names().Lookup(dst.Addr())
	up, d, err := h.c().eng.DialUDP(ctx, engine.Flow{Network: "udp", Src: src, Dst: dst})
	fi := describe("udp", src, dst, host, d)
	if err != nil {
		t.ended(fi, err)
		if deny, reject := engine.IsDeny(err); deny && reject {
			if ns := h.c().stack(); ns != nil {
				ns.Unreachable(src, dst, 17)
			}
		}
		return // dropped, or unreachable
	}
	defer up.Close()
	f := t.add(fi, func() { conn.Close(); up.Close() })
	defer t.done(f, nil)
	var last atomicTime
	last.touch()
	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) {
		buf := make([]byte, 65535)
		for {
			src.SetReadDeadline(time.Now().Add(udpIdle))
			n, err := src.Read(buf)
			if err != nil {
				if ne, ok := err.(net.Error); ok && ne.Timeout() && time.Since(last.get()) < udpIdle {
					continue // the other direction is alive
				}
				done <- struct{}{}
				return
			}
			last.touch()
			if _, err := dst.Write(buf[:n]); err != nil {
				done <- struct{}{}
				return
			}
			t.count(f, dst == up, n)
		}
	}
	go cp(up, conn)
	go cp(conn, up)
	<-done
}

type atomicTime struct {
	mu sync.Mutex
	t  time.Time
}

func (a *atomicTime) touch() { a.mu.Lock(); a.t = time.Now(); a.mu.Unlock() }
func (a *atomicTime) get() time.Time {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.t
}

func (h *handler) HandleEcho(e *netstack.Echo) {
	if e.Dst == DNSAddr4 || e.Dst == DNSAddr6 || e.Dst == TunAddr4 || e.Dst == TunAddr6 {
		e.Reply(nil)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, d, err := h.c().eng.DialEcho(ctx, e.Src, e.Dst)
	if err != nil {
		return // denied or the exit is unreachable: no reply, as on a real network
	}
	if conn == nil {
		h.c().echoHere(ctx, e, d)
		return
	}
	defer conn.Close()
	// hy2scale echo flow: 2-byte sequence number + data, both ways
	msg := make([]byte, 2+len(e.Data))
	binary.BigEndian.PutUint16(msg, e.Seq)
	copy(msg[2:], e.Data)
	if _, err := conn.Write(msg); err != nil {
		return
	}
	conn.SetReadDeadline(time.Now().Add(4 * time.Second))
	buf := make([]byte, 65535)
	n, err := conn.Read(buf)
	if err != nil || n < 2 || binary.BigEndian.Uint16(buf) != e.Seq {
		return
	}
	e.Reply(append([]byte(nil), buf[2:n]...))
}

// echoHere answers an echo whose decision is the default route with a
// real ping from this device over the uplink (captured destinations reach
// this when the capture set is larger than the policy needs). A platform
// without a pinger gets no reply: a false reply would claim reachability
// nobody checked.
func (c *Client) echoHere(ctx context.Context, e *netstack.Echo, d policy.Decision) {
	p, ok := c.plat.(platform.Pinger)
	if !ok {
		return
	}
	ttl := 0
	if e.TTL > 1 {
		ttl = int(e.TTL) - 1 // this device is one hop
	}
	data, err := p.Ping(ctx, e.Dst, e.Seq, e.Data, ttl)
	if err != nil {
		return
	}
	e.Reply(data)
}

// stack returns the running network stack (nil when stopped).
func (c *Client) stack() *netstack.Stack {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ns
}
