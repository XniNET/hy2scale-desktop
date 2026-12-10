//go:build darwin

package darwin

import (
	"context"
	"encoding/binary"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/platform"
	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

const (
	coalesceWindow = 150 * time.Millisecond
	dnsPollEvery   = 2 * time.Second
	maxDetails     = 4
)

// coalescer collects event kinds and hands them out in batches.
type coalescer struct {
	mu      sync.Mutex
	pending map[platform.EventKind][]string
	signal  chan struct{}
}

func (c *coalescer) add(k platform.EventKind, detail string) {
	c.mu.Lock()
	if c.pending == nil {
		c.pending = map[platform.EventKind][]string{}
	}
	d := c.pending[k]
	if len(d) < maxDetails {
		c.pending[k] = append(d, detail)
	} else if len(d) == maxDetails {
		c.pending[k] = append(d, "...")
	}
	c.mu.Unlock()
	select {
	case c.signal <- struct{}{}:
	default:
	}
}

func (c *coalescer) take() map[platform.EventKind][]string {
	c.mu.Lock()
	defer c.mu.Unlock()
	p := c.pending
	c.pending = nil
	return p
}

// Watch reports routing socket messages (routes, addresses, interfaces),
// DNS configuration changes (libnotify, or a poll of the global DNS state
// when that fails) and changes of the physical uplink. Bursts within
// coalesceWindow become one event per kind.
func (p *darwinPlatform) Watch(ctx context.Context) (<-chan platform.Event, error) {
	fd, err := unix.Socket(unix.AF_ROUTE, unix.SOCK_RAW, unix.AF_UNSPEC)
	if err != nil {
		return nil, fmt.Errorf("routing socket: %w", err)
	}
	unix.CloseOnExec(fd)
	if err := unix.SetNonblock(fd, true); err != nil {
		unix.Close(fd)
		return nil, err
	}
	rtf := os.NewFile(uintptr(fd), "route")

	co := &coalescer{signal: make(chan struct{}, 1)}
	out := make(chan platform.Event, 8)

	go func() {
		b := make([]byte, 1<<16)
		for {
			n, err := rtf.Read(b)
			if err != nil {
				return
			}
			if k, d, ok := classify(b[:n]); ok {
				co.add(k, d)
			}
		}
	}()

	stopDNS := p.watchDNS(co)

	go func() {
		<-ctx.Done()
		rtf.Close()
		stopDNS()
	}()

	go func() {
		defer close(out)
		last, _ := p.Uplink()
		for {
			select {
			case <-ctx.Done():
				return
			case <-co.signal:
			}
			t := time.NewTimer(coalesceWindow)
			select {
			case <-ctx.Done():
				t.Stop()
				return
			case <-t.C:
			}
			batch := co.take()
			if len(batch) == 0 {
				continue
			}
			var evs []platform.Event
			for _, k := range []platform.EventKind{platform.EventInterface, platform.EventAddress, platform.EventRoute, platform.EventDNS} {
				if d, ok := batch[k]; ok {
					evs = append(evs, platform.Event{Kind: k, Detail: strings.Join(d, "; ")})
				}
			}
			if batch[platform.EventRoute] != nil || batch[platform.EventInterface] != nil || batch[platform.EventAddress] != nil {
				if up, err := p.Uplink(); err == nil || last.Index != 0 {
					if up != last {
						evs = append(evs, platform.Event{Kind: platform.EventDefault,
							Detail: fmt.Sprintf("uplink %s(v4=%v v6=%v) -> %s(v4=%v v6=%v)", last.Name, last.V4, last.V6, up.Name, up.V4, up.V6)})
						last = up
					}
				}
			}
			for _, e := range evs {
				select {
				case out <- e:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	return out, nil
}

var rtmNames = map[int]string{
	unix.RTM_ADD: "RTM_ADD", unix.RTM_DELETE: "RTM_DELETE", unix.RTM_CHANGE: "RTM_CHANGE",
	unix.RTM_NEWADDR: "RTM_NEWADDR", unix.RTM_DELADDR: "RTM_DELADDR", unix.RTM_IFINFO: "RTM_IFINFO",
}

// classify maps one routing socket message to an event kind. Cloned and
// link-layer routes (ARP/ND entries) are noise and dropped.
func classify(b []byte) (platform.EventKind, string, bool) {
	if len(b) < 12 {
		return 0, "", false
	}
	typ := int(b[3])
	var kind platform.EventKind
	switch typ {
	case unix.RTM_ADD, unix.RTM_DELETE, unix.RTM_CHANGE:
		flags := int(binary.NativeEndian.Uint32(b[8:12]))
		if flags&(unix.RTF_WASCLONED|unix.RTF_LLINFO) != 0 {
			return 0, "", false
		}
		kind = platform.EventRoute
	case unix.RTM_NEWADDR, unix.RTM_DELADDR:
		kind = platform.EventAddress
	case unix.RTM_IFINFO:
		kind = platform.EventInterface
	default:
		return 0, "", false
	}
	detail := rtmNames[typ]
	if msgs, err := route.ParseRIB(route.RIBTypeRoute, b); err == nil && len(msgs) == 1 {
		switch m := msgs[0].(type) {
		case *route.RouteMessage:
			if r, ok := parseRoute(m); ok {
				detail += fmt.Sprintf(" %s if#%d", r.dst, r.index)
			}
		case *route.InterfaceMessage:
			detail += fmt.Sprintf(" if#%d flags=%#x", m.Index, m.Flags)
		case *route.InterfaceAddrMessage:
			detail += fmt.Sprintf(" if#%d", m.Index)
			if len(m.Addrs) > unix.RTAX_IFA {
				if a, ok := toAddr(m.Addrs[unix.RTAX_IFA]); ok {
					detail += " " + a.String()
				}
			}
		}
	}
	return kind, detail, true
}

// watchDNS subscribes to the resolver configuration notification and
// returns a stop function.
func (p *darwinPlatform) watchDNS(co *coalescer) func() {
	l, err := loadLibs()
	if err == nil {
		var nfd, token int32
		if st := l.NotifyRegisterFD(l.dnsNotifyKey, &nfd, 0, &token); st == 0 {
			// Read from a duplicate so that closing our side and
			// notify_cancel (which closes the original) never race on
			// the same descriptor number.
			if dfd, err := unix.Dup(int(nfd)); err == nil {
				unix.CloseOnExec(dfd)
				_ = unix.SetNonblock(dfd, true)
				f := os.NewFile(uintptr(dfd), "notify")
				go func() {
					b := make([]byte, 64)
					for {
						if _, err := f.Read(b); err != nil {
							return
						}
						co.add(platform.EventDNS, "dns_configuration")
					}
				}()
				var once sync.Once
				return func() {
					once.Do(func() {
						f.Close()
						l.NotifyCancel(token)
					})
				}
			}
			l.NotifyCancel(token)
		}
	}
	// Fallback: poll the global DNS state.
	stop := make(chan struct{})
	go func() {
		last, _ := p.dns.globalDNS()
		t := time.NewTicker(dnsPollEvery)
		defer t.Stop()
		for {
			select {
			case <-stop:
				return
			case <-t.C:
			}
			cur, err := p.dns.globalDNS()
			if err == nil && cur != last {
				co.add(platform.EventDNS, "State:/Network/Global/DNS "+cur)
				last = cur
			}
		}
	}()
	var once sync.Once
	return func() { once.Do(func() { close(stop) }) }
}
