package engine

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// resolver resolves names on this device through upstream servers reached
// over the uplink. It must never use the system resolver: once the client
// installs its own DNS, the system resolver is the client itself.
type resolver struct {
	e *Engine
	r *net.Resolver

	mu   sync.Mutex
	next int
}

func newResolver(e *Engine) *resolver {
	rs := &resolver{e: e}
	rs.r = &net.Resolver{PreferGo: true, Dial: rs.dial}
	return rs
}

// upstreams: the configured servers, else those the host reports (the
// uplink's own resolvers, captured before the client installed its DNS).
func (rs *resolver) upstreams() []string {
	var out []string
	add := func(s string) {
		if s = strings.TrimSpace(s); s == "" {
			return
		}
		if _, _, err := net.SplitHostPort(s); err != nil {
			s = net.JoinHostPort(s, "53")
		}
		out = append(out, s)
	}
	for _, s := range strings.Split(rs.e.cfg.Load().DNSUpstreams, ",") {
		add(s)
	}
	if len(out) == 0 && rs.e.opts.Upstreams != nil {
		for _, s := range rs.e.opts.Upstreams() {
			add(s)
		}
	}
	return out
}

// ErrNoUpstream: no DNS upstream is configured or known.
var ErrNoUpstream = errors.New("no DNS upstream: configure one or let the daemon report the uplink's")

// dial ignores the server Go picked from the system configuration and
// dials an upstream over the uplink, rotating on each call.
func (rs *resolver) dial(ctx context.Context, network, _ string) (net.Conn, error) {
	ups := rs.upstreams()
	if len(ups) == 0 {
		return nil, ErrNoUpstream
	}
	rs.mu.Lock()
	i := rs.next % len(ups)
	rs.next++
	rs.mu.Unlock()
	d := net.Dialer{Control: rs.e.opts.Bypass, Timeout: 5 * time.Second}
	return d.DialContext(ctx, network, ups[i])
}

func (rs *resolver) lookup(ctx context.Context, name string) ([]net.IP, error) {
	addrs, err := rs.r.LookupNetIP(ctx, "ip", name)
	if err != nil {
		return nil, err
	}
	out := make([]net.IP, 0, len(addrs))
	for _, a := range addrs {
		out = append(out, net.IP(a.Unmap().AsSlice()))
	}
	return out, nil
}

// Names remembers which name each address was answered for (the client's
// DNS answers), for dst_domain of flows to those addresses.
type Names struct {
	mu sync.RWMutex
	m  map[netip.Addr]nameEntry
}

type nameEntry struct {
	name    string
	expires time.Time
}

// minNameTTL keeps a name a little past short TTLs: applications reuse
// addresses after their TTL ends.
const minNameTTL = 10 * time.Minute

func newNames() *Names { return &Names{m: map[netip.Addr]nameEntry{}} }

// Record notes that name resolved to addrs with ttl.
func (n *Names) Record(name string, addrs []netip.Addr, ttl time.Duration) {
	exp := time.Now().Add(max(ttl, minNameTTL))
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, a := range addrs {
		n.m[a.Unmap()] = nameEntry{name: name, expires: exp}
	}
}

// Lookup returns the name addr was last answered for ("" = none).
func (n *Names) Lookup(addr netip.Addr) string {
	n.mu.RLock()
	en, ok := n.m[addr.Unmap()]
	n.mu.RUnlock()
	if !ok || time.Now().After(en.expires) {
		return ""
	}
	return en.name
}

// Expire drops entries past their time.
func (n *Names) Expire() {
	now := time.Now()
	n.mu.Lock()
	defer n.mu.Unlock()
	for a, en := range n.m {
		if now.After(en.expires) {
			delete(n.m, a)
		}
	}
}

// DialDNS opens a connection to a DNS upstream over the uplink (the
// client's DNS server forwards through it).
func (e *Engine) DialDNS(ctx context.Context, network string) (net.Conn, error) {
	return e.res.dial(ctx, network, "")
}

// LookupHost resolves host with the engine's resolver (over the uplink).
func (e *Engine) LookupHost(ctx context.Context, host string) ([]netip.Addr, error) {
	ips, err := e.res.lookup(ctx, host)
	if err != nil {
		return nil, err
	}
	out := make([]netip.Addr, 0, len(ips))
	for _, ip := range ips {
		if a, ok := netip.AddrFromSlice(ip); ok {
			out = append(out, a.Unmap())
		}
	}
	return out, nil
}
