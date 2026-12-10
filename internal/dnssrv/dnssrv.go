// Package dnssrv is the client's DNS server: the system's resolver while
// the client runs. It forwards each query to an upstream reached over the
// uplink, and before it returns an answer it reports the name and the
// addresses it resolved to, so that the client can record the name for
// rules and install host routes when the policy may send flows to those
// addresses anywhere but the default route. The answer leaves only after
// that report returns: the application connects after it gets the answer,
// and its first packet must already be routed.
package dnssrv

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/netip"
	"strings"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// Server answers DNS queries.
type Server struct {
	// Dial opens a connection to an upstream ("udp" or "tcp").
	Dial func(ctx context.Context, network string) (net.Conn, error)
	// OnAnswer is called with each answered name (lower case, no trailing
	// dot), its A/AAAA addresses and the smallest TTL, before the answer
	// is returned. An error turns the answer into SERVFAIL.
	OnAnswer func(name string, addrs []netip.Addr, ttl time.Duration) error
	// Timeout of one upstream exchange (0 = 5 s).
	Timeout time.Duration
}

func (s *Server) timeout() time.Duration {
	if s.Timeout > 0 {
		return s.Timeout
	}
	return 5 * time.Second
}

// Exchange answers one query message.
func (s *Server) Exchange(ctx context.Context, query []byte) ([]byte, error) {
	var q dnsmessage.Message
	if err := q.Unpack(query); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, s.timeout())
	defer cancel()
	resp, err := s.forward(ctx, "udp", query)
	if err == nil && truncated(resp) {
		resp, err = s.forward(ctx, "tcp", query)
	}
	if err != nil {
		return failure(q, dnsmessage.RCodeServerFailure), nil
	}
	var m dnsmessage.Message
	if err := m.Unpack(resp); err != nil || m.ID != q.ID {
		return failure(q, dnsmessage.RCodeServerFailure), nil
	}
	if s.OnAnswer != nil && len(q.Questions) == 1 {
		name := normalize(q.Questions[0].Name.String())
		addrs, ttl := addresses(m)
		if len(addrs) > 0 {
			if err := s.OnAnswer(name, addrs, ttl); err != nil {
				return failure(q, dnsmessage.RCodeServerFailure), nil
			}
		}
	}
	return resp, nil
}

func normalize(n string) string { return strings.TrimSuffix(strings.ToLower(n), ".") }

func truncated(resp []byte) bool {
	var h dnsmessage.Header
	var p dnsmessage.Parser
	if hh, err := p.Start(resp); err == nil {
		h = hh
	}
	return h.Truncated
}

// addresses collects the A / AAAA records of an answer and its smallest
// TTL (CNAME chains included: the addresses belong to the asked name).
func addresses(m dnsmessage.Message) ([]netip.Addr, time.Duration) {
	var out []netip.Addr
	var ttl uint32
	first := true
	for _, a := range m.Answers {
		var ip netip.Addr
		switch r := a.Body.(type) {
		case *dnsmessage.AResource:
			ip = netip.AddrFrom4(r.A)
		case *dnsmessage.AAAAResource:
			ip = netip.AddrFrom16(r.AAAA)
		default:
			continue
		}
		out = append(out, ip)
		if first || a.Header.TTL < ttl {
			ttl, first = a.Header.TTL, false
		}
	}
	return out, time.Duration(ttl) * time.Second
}

func failure(q dnsmessage.Message, rc dnsmessage.RCode) []byte {
	m := dnsmessage.Message{Header: dnsmessage.Header{ID: q.ID, Response: true, OpCode: q.OpCode,
		RecursionDesired: q.RecursionDesired, RecursionAvailable: true, RCode: rc}, Questions: q.Questions}
	b, _ := m.Pack()
	return b
}

// forward sends query to an upstream over network and returns the answer.
func (s *Server) forward(ctx context.Context, network string, query []byte) ([]byte, error) {
	c, err := s.Dial(ctx, network)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	if dl, ok := ctx.Deadline(); ok {
		c.SetDeadline(dl)
	}
	if network == "udp" {
		if _, err := c.Write(query); err != nil {
			return nil, err
		}
		buf := make([]byte, 65535)
		n, err := c.Read(buf)
		if err != nil {
			return nil, err
		}
		return buf[:n], nil
	}
	return exchangeTCP(c, query)
}

func exchangeTCP(c net.Conn, query []byte) ([]byte, error) {
	b := make([]byte, 2+len(query))
	binary.BigEndian.PutUint16(b, uint16(len(query)))
	copy(b[2:], query)
	if _, err := c.Write(b); err != nil {
		return nil, err
	}
	var l [2]byte
	if _, err := io.ReadFull(c, l[:]); err != nil {
		return nil, err
	}
	resp := make([]byte, binary.BigEndian.Uint16(l[:]))
	_, err := io.ReadFull(c, resp)
	return resp, err
}

// ServeUDP answers the datagrams of one UDP flow (one query each) until it
// is idle for a minute or ctx ends.
func (s *Server) ServeUDP(ctx context.Context, c net.Conn) {
	defer c.Close()
	buf := make([]byte, 65535)
	for ctx.Err() == nil {
		c.SetReadDeadline(time.Now().Add(time.Minute))
		n, err := c.Read(buf)
		if err != nil {
			return
		}
		q := append([]byte(nil), buf[:n]...)
		go func() {
			if resp, err := s.Exchange(ctx, q); err == nil {
				c.Write(resp)
			}
		}()
	}
}

// ServeTCP answers the length-framed queries of one TCP connection.
func (s *Server) ServeTCP(ctx context.Context, c net.Conn) {
	defer c.Close()
	for ctx.Err() == nil {
		c.SetReadDeadline(time.Now().Add(2 * time.Minute))
		var l [2]byte
		if _, err := io.ReadFull(c, l[:]); err != nil {
			return
		}
		q := make([]byte, binary.BigEndian.Uint16(l[:]))
		if _, err := io.ReadFull(c, q); err != nil {
			return
		}
		resp, err := s.Exchange(ctx, q)
		if err != nil {
			return
		}
		out := make([]byte, 2+len(resp))
		binary.BigEndian.PutUint16(out, uint16(len(resp)))
		copy(out[2:], resp)
		if _, err := c.Write(out); err != nil {
			return
		}
	}
}

// ErrNoDial: the server has no upstream dialler.
var ErrNoDial = errors.New("dnssrv: no upstream")
