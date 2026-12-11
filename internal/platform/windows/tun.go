//go:build windows

package windows

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sys/windows"
	"golang.zx2c4.com/wintun"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"
)

const (
	// tunnelType is the wintun tunnel type (shown as the adapter's
	// description), shared by every adapter this package creates.
	tunnelType = "hy2scale"
	// ringCapacity is the wintun ring size per direction.
	ringCapacity = 0x800000
	defaultName  = "hy2scale"
	defaultMTU   = 1500
)

// adapterGUID derives a stable GUID from the adapter name, so that a
// restarted client gets the same adapter identity (and the same per-GUID
// settings in the registry) instead of accumulating new network profiles.
func adapterGUID(name string) windows.GUID {
	h := sha256.Sum256([]byte("hy2scale-desktop wintun adapter\x00" + name))
	var g windows.GUID
	g.Data1 = uint32(h[0])<<24 | uint32(h[1])<<16 | uint32(h[2])<<8 | uint32(h[3])
	g.Data2 = uint16(h[4])<<8 | uint16(h[5])
	g.Data3 = (uint16(h[6])<<8|uint16(h[7]))&0x0fff | 0x5000 // version 5 (name-based)
	copy(g.Data4[:], h[8:16])
	g.Data4[0] = g.Data4[0]&0x3f | 0x80 // RFC 4122 variant
	return g
}

// tun is a wintun adapter with a replaceable session.
type tun struct {
	p     *plat
	name  string
	guid  windows.GUID
	luid  winipcfg.LUID
	index int
	// openMTU is the MTU OpenTun set; mtu is the one currently wanted
	// (Config.MTU when non-zero, else openMTU).
	openMTU int
	mtu     atomic.Int32
	adapter *wintun.Adapter
	session *tunSession
	closeEv windows.Handle
	done    chan struct{}

	mu        sync.RWMutex // pins the session and its read event while in use
	readMu    sync.Mutex   // exactly one waiter on the auto-reset read event
	closed    atomic.Bool
	recovered atomic.Bool
	once      sync.Once
}

type tunSession struct {
	device wintun.Session
	readEv windows.Handle
	lost   atomic.Bool
	ready  chan struct{} // closed when a replacement is published
}

func newTunSession(session wintun.Session) *tunSession {
	return &tunSession{device: session, readEv: session.ReadWaitEvent(), ready: make(chan struct{})}
}

func (t *tun) Name() string { return t.name }
func (t *tun) Index() int   { return t.index }
func (t *tun) MTU() int     { return int(t.mtu.Load()) }

// Read returns one packet. It blocks until a packet arrives or Close.
func (t *tun) Read(b []byte) (int, error) {
	t.readMu.Lock()
	defer t.readMu.Unlock()
	for {
		t.mu.RLock()
		if t.closed.Load() {
			t.mu.RUnlock()
			return 0, os.ErrClosed
		}
		session := t.session
		if session.lost.Load() {
			t.mu.RUnlock()
			select {
			case <-session.ready:
			case <-t.done:
				return 0, os.ErrClosed
			}
			continue
		}
		pkt, err := session.device.ReceivePacket()
		switch {
		case err == nil:
			n := copy(b, pkt)
			full := len(pkt)
			session.device.ReleaseReceivePacket(pkt)
			t.mu.RUnlock()
			if n < full {
				return n, io.ErrShortBuffer
			}
			return n, nil
		case errors.Is(err, windows.ERROR_NO_MORE_ITEMS):
			_, err := windows.WaitForMultipleObjects([]windows.Handle{t.closeEv, session.readEv}, false, windows.INFINITE)
			t.mu.RUnlock()
			if err != nil {
				return 0, fmt.Errorf("wintun read wait: %w", err)
			}
		case errors.Is(err, windows.ERROR_HANDLE_EOF):
			t.loseSession(session)
			t.mu.RUnlock()
		default:
			t.mu.RUnlock()
			return 0, fmt.Errorf("wintun read: %w", err)
		}
	}
}

// Write sends one packet to the system. A full ring or a recovering session
// drops the packet, without blocking protocol processing on a disabled NIC.
func (t *tun) Write(b []byte) error {
	t.mu.RLock()
	defer t.mu.RUnlock()
	if t.closed.Load() {
		return os.ErrClosed
	}
	session := t.session
	if session.lost.Load() {
		return nil
	}
	pkt, err := session.device.AllocateSendPacket(len(b))
	switch {
	case err == nil:
		copy(pkt, b)
		session.device.SendPacket(pkt)
		return nil
	case errors.Is(err, windows.ERROR_BUFFER_OVERFLOW):
		return nil
	case errors.Is(err, windows.ERROR_HANDLE_EOF):
		t.loseSession(session)
		return nil
	default:
		return fmt.Errorf("wintun write: %w", err)
	}
}

// loseSession runs under the shared lock. Wake a waiting reader even if
// Write discovered the loss first, then let one worker retire the ring.
func (t *tun) loseSession(session *tunSession) {
	if session.lost.CompareAndSwap(false, true) {
		windows.SetEvent(session.readEv)
		go t.recoverSession(session)
	}
}

func (t *tun) recoverSession(lost *tunSession) {
	t.mu.Lock()
	if t.closed.Load() {
		t.mu.Unlock()
		return
	}
	lost.device.End()
	lost.device = wintun.Session{}
	t.mu.Unlock()

	// A disabled adapter can stay down indefinitely. Keep the same Tun and
	// cap the backoff at one second rather than dropping its blocked reader.
	for delay := 50 * time.Millisecond; ; delay = min(2*delay, time.Second) {
		timer := time.NewTimer(delay)
		select {
		case <-t.done:
			timer.Stop()
			return
		case <-timer.C:
		}
		t.mu.Lock()
		if t.closed.Load() {
			t.mu.Unlock()
			return
		}
		if row, err := t.luid.Interface(); err == nil && row.AdminStatus == winipcfg.NetIfAdminStatusUp {
			if session, err := t.adapter.StartSession(ringCapacity); err == nil {
				t.session = newTunSession(session)
				t.recovered.Store(true)
				close(lost.ready)
				t.mu.Unlock()
				return
			}
		}
		t.mu.Unlock()
	}
}

// Close releases what Apply installed outside the adapter (DNS, NRPT,
// WFP), then removes the adapter, which takes its addresses and routes
// with it.
func (t *tun) Close() error {
	var err error
	t.once.Do(func() {
		if t.p != nil {
			err = t.p.closeCaptureGuard(t)
			t.p.release(t)
		}
		t.closed.Store(true)
		close(t.done)
		windows.SetEvent(t.closeEv)
		t.mu.Lock()
		if t.session.device != (wintun.Session{}) {
			t.session.device.End()
		}
		err = errors.Join(err, t.adapter.Close())
		t.mu.Unlock()
		windows.CloseHandle(t.closeEv)
		if t.p != nil {
			t.p.forget(t)
		}
	})
	return err
}

// openTun creates the adapter and its session and applies the interface
// settings that do not depend on a Config.
func openTun(p *plat, name string, mtu int) (*tun, error) {
	if name == "" {
		name = defaultName
	}
	if mtu <= 0 {
		mtu = defaultMTU
	}
	guid := adapterGUID(name)
	a, err := wintun.CreateAdapter(name, tunnelType, &guid)
	if err != nil {
		return nil, fmt.Errorf("wintun: create adapter %q: %w", name, err)
	}
	s, err := a.StartSession(ringCapacity)
	if err != nil {
		a.Close()
		return nil, fmt.Errorf("wintun: start session: %w", err)
	}
	closeEv, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		s.End()
		a.Close()
		return nil, err
	}
	t := &tun{
		p:       p,
		name:    name,
		guid:    guid,
		luid:    winipcfg.LUID(a.LUID()),
		openMTU: mtu,
		adapter: a,
		session: newTunSession(s),
		closeEv: closeEv,
		done:    make(chan struct{}),
	}
	t.mtu.Store(int32(mtu))
	if row, err := t.luid.Interface(); err == nil {
		t.index = int(row.InterfaceIndex)
		if alias := row.Alias(); alias != "" {
			t.name = alias
		}
	} else {
		t.Close()
		return nil, fmt.Errorf("wintun: interface row: %w", err)
	}
	// Per-GUID DNS settings survive in the registry when a previous
	// process died; start from none and without DNS registration.
	if err := initInterfaceDNS(t); err != nil {
		t.Close()
		return nil, err
	}
	if _, err := syncInterface(t); err != nil {
		t.Close()
		return nil, err
	}
	return t, nil
}
