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

// tun is a wintun adapter with one session.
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
	session wintun.Session
	readEv  windows.Handle // wintun's "packets available" event
	closeEv windows.Handle // manual-reset, set once by Close

	// mu: Read and Write hold it shared while they use the session; Close
	// takes it exclusively before ending the session.
	mu     sync.RWMutex
	closed atomic.Bool
	once   sync.Once
}

func (t *tun) Name() string { return t.name }
func (t *tun) Index() int   { return t.index }
func (t *tun) MTU() int     { return int(t.mtu.Load()) }

// Read returns one packet. It blocks until a packet arrives or Close.
func (t *tun) Read(b []byte) (int, error) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	for {
		if t.closed.Load() {
			return 0, os.ErrClosed
		}
		pkt, err := t.session.ReceivePacket()
		switch {
		case err == nil:
			n := copy(b, pkt)
			full := len(pkt)
			t.session.ReleaseReceivePacket(pkt)
			if n < full {
				return n, io.ErrShortBuffer
			}
			return n, nil
		case errors.Is(err, windows.ERROR_NO_MORE_ITEMS):
			windows.WaitForMultipleObjects([]windows.Handle{t.readEv, t.closeEv}, false, windows.INFINITE)
		case errors.Is(err, windows.ERROR_HANDLE_EOF):
			return 0, os.ErrClosed
		default:
			return 0, fmt.Errorf("wintun read: %w", err)
		}
	}
}

// Write sends one packet to the system. A full ring drops the packet, as
// a congested NIC would.
func (t *tun) Write(b []byte) error {
	t.mu.RLock()
	defer t.mu.RUnlock()
	if t.closed.Load() {
		return os.ErrClosed
	}
	pkt, err := t.session.AllocateSendPacket(len(b))
	switch {
	case err == nil:
		copy(pkt, b)
		t.session.SendPacket(pkt)
		return nil
	case errors.Is(err, windows.ERROR_BUFFER_OVERFLOW):
		return nil
	case errors.Is(err, windows.ERROR_HANDLE_EOF):
		return os.ErrClosed
	default:
		return fmt.Errorf("wintun write: %w", err)
	}
}

// Close releases what Apply installed outside the adapter (DNS, NRPT,
// WFP), then removes the adapter, which takes its addresses and routes
// with it.
func (t *tun) Close() error {
	var err error
	t.once.Do(func() {
		if t.p != nil {
			t.p.release(t)
		}
		t.closed.Store(true)
		windows.SetEvent(t.closeEv)
		t.mu.Lock()
		t.session.End()
		err = t.adapter.Close()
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
		session: s,
		readEv:  s.ReadWaitEvent(),
		closeEv: closeEv,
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
