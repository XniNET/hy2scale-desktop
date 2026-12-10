//go:build darwin

package darwin

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

const (
	sysprotoControl = 2 // SYSPROTO_CONTROL
	utunOptIfname   = 2 // UTUN_OPT_IFNAME
	utunControl     = "com.apple.net.utun_control"
)

// utun is a utun device. Every packet on the control socket carries a
// 4-byte protocol family header (AF_INET / AF_INET6, network byte order).
type utun struct {
	f     *os.File
	rc    syscall.RawConn
	name  string
	index int
	// openMTU is the MTU OpenTun set; mtu is the one currently wanted
	// (Config.MTU when non-zero, else openMTU).
	openMTU int
	mtu     atomic.Int32

	closeOnce sync.Once
	closeErr  error
}

func (u *utun) Name() string { return u.name }
func (u *utun) Index() int   { return u.index }
func (u *utun) MTU() int     { return int(u.mtu.Load()) }

func (u *utun) Read(b []byte) (int, error) {
	var hdr [4]byte
	var n int
	var err error
	rerr := u.rc.Read(func(fd uintptr) bool {
		n, err = unix.Readv(int(fd), [][]byte{hdr[:], b})
		return err != unix.EAGAIN
	})
	if rerr != nil {
		return 0, rerr
	}
	if err != nil {
		return 0, os.NewSyscallError("readv", err)
	}
	if n < 4 {
		return 0, fmt.Errorf("utun %s: short read (%d bytes)", u.name, n)
	}
	return n - 4, nil
}

func (u *utun) Write(b []byte) error {
	if len(b) == 0 {
		return errors.New("utun: empty packet")
	}
	var hdr [4]byte
	switch b[0] >> 4 {
	case 4:
		hdr[3] = unix.AF_INET
	case 6:
		hdr[3] = unix.AF_INET6
	default:
		return fmt.Errorf("utun: not an IP packet (version %d)", b[0]>>4)
	}
	var err error
	werr := u.rc.Write(func(fd uintptr) bool {
		_, err = unix.Writev(int(fd), [][]byte{hdr[:], b})
		return err != unix.EAGAIN
	})
	if werr != nil {
		return werr
	}
	if err != nil {
		return os.NewSyscallError("writev", err)
	}
	return nil
}

// Close closes the control socket; the kernel then removes the device with
// its addresses and every route bound to it.
func (u *utun) Close() error {
	u.closeOnce.Do(func() { u.closeErr = u.f.Close() })
	return u.closeErr
}

// openUtun creates a utun device. A hint "utunN" asks for that unit and
// falls back to any free unit.
func openUtun(hint string, mtu int) (*utun, error) {
	if mtu <= 0 {
		mtu = 1500
	}
	unit := uint32(0)
	if s, ok := strings.CutPrefix(hint, "utun"); ok {
		if n, err := strconv.Atoi(s); err == nil && n >= 0 && n < 1<<16 {
			unit = uint32(n) + 1
		}
	}
	fd, err := connectUtun(unit)
	if err != nil && unit != 0 {
		fd, err = connectUtun(0)
	}
	if err != nil {
		return nil, err
	}
	name, err := unix.GetsockoptString(fd, sysprotoControl, utunOptIfname)
	if err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("utun: UTUN_OPT_IFNAME: %w", err)
	}
	ifi, err := net.InterfaceByName(name)
	if err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("utun: %s: %w", name, err)
	}
	if err := setMTU(name, mtu); err != nil {
		unix.Close(fd)
		return nil, err
	}
	if err := setUp(name); err != nil {
		unix.Close(fd)
		return nil, err
	}
	if err := unix.SetNonblock(fd, true); err != nil {
		unix.Close(fd)
		return nil, err
	}
	f := os.NewFile(uintptr(fd), name)
	rc, err := f.SyscallConn()
	if err != nil {
		f.Close()
		return nil, err
	}
	u := &utun{f: f, rc: rc, name: name, index: ifi.Index, openMTU: mtu}
	u.mtu.Store(int32(mtu))
	return u, nil
}

func connectUtun(unit uint32) (int, error) {
	fd, err := unix.Socket(unix.AF_SYSTEM, unix.SOCK_DGRAM, sysprotoControl)
	if err != nil {
		return -1, fmt.Errorf("utun: socket: %w", err)
	}
	unix.CloseOnExec(fd)
	info := &unix.CtlInfo{}
	copy(info.Name[:], utunControl)
	if err := unix.IoctlCtlInfo(fd, info); err != nil {
		unix.Close(fd)
		return -1, fmt.Errorf("utun: CTLIOCGINFO: %w", err)
	}
	if err := unix.Connect(fd, &unix.SockaddrCtl{ID: info.Id, Unit: unit}); err != nil {
		unix.Close(fd)
		return -1, fmt.Errorf("utun: connect unit %d: %w", unit, err)
	}
	return fd, nil
}

// ioctl passes p to ioctl(2). x/sys/unix does not export a generic pointer
// ioctl on darwin; IoctlSetWinsize is one with no type-specific handling.
func ioctl(fd int, req uint, p unsafe.Pointer) error {
	return unix.IoctlSetWinsize(fd, req, (*unix.Winsize)(p))
}

func inetSocket(af int) (int, error) {
	fd, err := unix.Socket(af, unix.SOCK_DGRAM, 0)
	if err != nil {
		return -1, err
	}
	unix.CloseOnExec(fd)
	return fd, nil
}

func setMTU(name string, mtu int) error {
	fd, err := inetSocket(unix.AF_INET)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	req := unix.IfreqMTU{MTU: int32(mtu)}
	copy(req.Name[:], name)
	if err := unix.IoctlSetIfreqMTU(fd, &req); err != nil {
		return fmt.Errorf("utun: SIOCSIFMTU %s %d: %w", name, mtu, err)
	}
	return nil
}

func getMTU(name string) (int, error) {
	fd, err := inetSocket(unix.AF_INET)
	if err != nil {
		return 0, err
	}
	defer unix.Close(fd)
	req, err := unix.IoctlGetIfreqMTU(fd, name)
	if err != nil {
		return 0, fmt.Errorf("SIOCGIFMTU %s: %w", name, err)
	}
	return int(req.MTU), nil
}

// ensureMTU sets the MTU of name to mtu unless it already has it; it
// reports whether it had to.
func ensureMTU(name string, mtu int) (bool, error) {
	cur, err := getMTU(name)
	if err != nil {
		return false, err
	}
	if cur == mtu {
		return false, nil
	}
	if err := setMTU(name, mtu); err != nil {
		return false, err
	}
	return true, nil
}

// ifreqFlags is struct ifreq with the ifru_flags member.
type ifreqFlags struct {
	Name  [unix.IFNAMSIZ]byte
	Flags uint16
	_     [14]byte
}

func ifFlags(name string) (uint16, error) {
	fd, err := inetSocket(unix.AF_INET)
	if err != nil {
		return 0, err
	}
	defer unix.Close(fd)
	var req ifreqFlags
	copy(req.Name[:], name)
	if err := ioctl(fd, unix.SIOCGIFFLAGS, unsafe.Pointer(&req)); err != nil {
		return 0, fmt.Errorf("SIOCGIFFLAGS %s: %w", name, err)
	}
	return req.Flags, nil
}

func setUp(name string) error {
	_, err := ensureUp(name)
	return err
}

// ensureUp sets IFF_UP; it reports whether the flag had to be set.
func ensureUp(name string) (bool, error) {
	fl, err := ifFlags(name)
	if err != nil {
		return false, err
	}
	if fl&unix.IFF_UP != 0 {
		return false, nil
	}
	fd, err := inetSocket(unix.AF_INET)
	if err != nil {
		return false, err
	}
	defer unix.Close(fd)
	var req ifreqFlags
	copy(req.Name[:], name)
	req.Flags = fl | unix.IFF_UP
	if err := ioctl(fd, unix.SIOCSIFFLAGS, unsafe.Pointer(&req)); err != nil {
		return false, fmt.Errorf("SIOCSIFFLAGS %s: %w", name, err)
	}
	return true, nil
}
