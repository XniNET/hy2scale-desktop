//go:build windows

package windows

import (
	"context"
	"fmt"
	"runtime"
	"sync"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"

	"github.com/xninets/hy2scale-desktop/internal/platform"
)

// coalesceDelay: changes arriving within this window after the first one
// are delivered together, one Event per kind.
const coalesceDelay = 150 * time.Millisecond

// dnsKeys are watched (with subtrees) for DNS configuration changes:
// per-interface resolvers, the DNS Client parameters including the local
// NRPT, and the group-policy DNS client settings.
var dnsKeys = []string{
	`SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces`,
	`SYSTEM\CurrentControlSet\Services\Tcpip6\Parameters\Interfaces`,
	`SYSTEM\CurrentControlSet\Services\Dnscache\Parameters`,
	`SOFTWARE\Policies\Microsoft\Windows NT\DNSClient`,
}

type watcher struct {
	p    *plat
	out  chan platform.Event
	kick chan struct{}

	mu          sync.Mutex
	pending     map[platform.EventKind]string
	checkUplink bool
}

func (w *watcher) mark(k platform.EventKind, detail string, uplink bool) {
	w.mu.Lock()
	w.pending[k] = detail
	w.checkUplink = w.checkUplink || uplink
	w.mu.Unlock()
	select {
	case w.kick <- struct{}{}:
	default:
	}
}

func notifyName(n winipcfg.MibNotificationType) string {
	switch n {
	case winipcfg.MibAddInstance:
		return "add"
	case winipcfg.MibDeleteInstance:
		return "delete"
	default:
		return "change"
	}
}

func (p *plat) Watch(ctx context.Context) (<-chan platform.Event, error) {
	w := &watcher{
		p:       p,
		out:     make(chan platform.Event, 16),
		kick:    make(chan struct{}, 1),
		pending: map[platform.EventKind]string{},
	}
	var unreg []func()
	cleanup := func() {
		for _, f := range unreg {
			f()
		}
	}
	rc, err := winipcfg.RegisterRouteChangeCallback(func(n winipcfg.MibNotificationType, r *winipcfg.MibIPforwardRow2) {
		pf := r.DestinationPrefix.Prefix()
		w.mark(platform.EventRoute, fmt.Sprintf("route %s %s if %d", notifyName(n), pf, r.InterfaceIndex), pf.Bits() == 0)
	})
	if err != nil {
		return nil, fmt.Errorf("watch routes: %w", err)
	}
	unreg = append(unreg, func() { rc.Unregister() })
	ic, err := winipcfg.RegisterInterfaceChangeCallback(func(n winipcfg.MibNotificationType, i *winipcfg.MibIPInterfaceRow) {
		w.mark(platform.EventInterface, fmt.Sprintf("interface %s if %d family %d", notifyName(n), i.InterfaceIndex, i.Family), true)
	})
	if err != nil {
		cleanup()
		return nil, fmt.Errorf("watch interfaces: %w", err)
	}
	unreg = append(unreg, func() { ic.Unregister() })
	ac, err := winipcfg.RegisterUnicastAddressChangeCallback(func(n winipcfg.MibNotificationType, a *winipcfg.MibUnicastIPAddressRow) {
		w.mark(platform.EventAddress, fmt.Sprintf("address %s %s if %d", notifyName(n), a.Address.Addr(), a.InterfaceIndex), false)
	})
	if err != nil {
		cleanup()
		return nil, fmt.Errorf("watch addresses: %w", err)
	}
	unreg = append(unreg, func() { ac.Unregister() })
	stop, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		cleanup()
		return nil, err
	}
	regDone := make(chan struct{})
	regErr := make(chan error, 1)
	go watchRegistry(stop, regErr, regDone, func(key string) {
		w.mark(platform.EventDNS, "registry "+key, false)
	})
	if err := <-regErr; err != nil {
		windows.CloseHandle(stop)
		cleanup()
		return nil, fmt.Errorf("watch dns: %w", err)
	}

	last, _ := p.Uplink()
	go func() {
		defer close(w.out)
		defer func() {
			windows.SetEvent(stop)
			<-regDone
			windows.CloseHandle(stop)
			cleanup()
		}()
		for {
			select {
			case <-ctx.Done():
				return
			case <-w.kick:
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(coalesceDelay):
			}
			w.mu.Lock()
			pending, check := w.pending, w.checkUplink
			w.pending, w.checkUplink = map[platform.EventKind]string{}, false
			w.mu.Unlock()
			if check {
				if up, _ := p.Uplink(); up != last {
					pending[platform.EventDefault] = fmt.Sprintf("uplink %s (%d) -> %s (%d)", last.Name, last.Index, up.Name, up.Index)
					last = up
				}
			}
			for _, k := range []platform.EventKind{platform.EventInterface, platform.EventAddress, platform.EventRoute, platform.EventDefault, platform.EventDNS} {
				d, ok := pending[k]
				if !ok {
					continue
				}
				select {
				case w.out <- platform.Event{Kind: k, Detail: d}:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	return w.out, nil
}

// watchRegistry waits for changes under dnsKeys until stop is signaled.
// Keys that do not exist are skipped. It reports its setup result on
// ready before waiting.
func watchRegistry(stop windows.Handle, ready chan<- error, done chan<- struct{}, fire func(string)) {
	defer close(done)
	// Without REG_NOTIFY_THREAD_AGNOSTIC a registration ends with the
	// thread that made it; keep the thread anyway.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	const filter = windows.REG_NOTIFY_CHANGE_NAME | windows.REG_NOTIFY_CHANGE_LAST_SET | windows.REG_NOTIFY_THREAD_AGNOSTIC
	type watched struct {
		path string
		key  registry.Key
		ev   windows.Handle
	}
	var ws []watched
	defer func() {
		for _, x := range ws {
			x.key.Close()
			windows.CloseHandle(x.ev)
		}
	}()
	for _, path := range dnsKeys {
		k, err := registry.OpenKey(registry.LOCAL_MACHINE, path, registry.NOTIFY)
		if err != nil {
			continue
		}
		ev, err := windows.CreateEvent(nil, 0, 0, nil)
		if err != nil {
			k.Close()
			ready <- err
			return
		}
		if err := windows.RegNotifyChangeKeyValue(windows.Handle(k), true, filter, ev, true); err != nil {
			k.Close()
			windows.CloseHandle(ev)
			ready <- err
			return
		}
		ws = append(ws, watched{path, k, ev})
	}
	ready <- nil
	handles := []windows.Handle{stop}
	for _, x := range ws {
		handles = append(handles, x.ev)
	}
	for {
		i, err := windows.WaitForMultipleObjects(handles, false, windows.INFINITE)
		if err != nil || i == windows.WAIT_OBJECT_0 {
			return
		}
		n := int(i - windows.WAIT_OBJECT_0 - 1)
		if n < 0 || n >= len(ws) {
			return
		}
		fire(ws[n].path)
		windows.RegNotifyChangeKeyValue(windows.Handle(ws[n].key), true, filter, ws[n].ev, true)
	}
}
