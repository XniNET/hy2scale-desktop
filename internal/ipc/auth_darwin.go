//go:build darwin

package ipc

import (
	"fmt"
	"net"
	"os"

	"golang.org/x/sys/unix"
)

func defaultPath() string { return "/var/run/hy2scale/hy2scaled.sock" }

// adminGID is the macOS "admin" group.
const adminGID = 80

// restrict: root:admin 0660.
func restrict(path string) error {
	if err := os.Chown(path, 0, adminGID); err != nil {
		return err
	}
	return os.Chmod(path, 0o660)
}

// Authorize admits root and members of the admin group (by the peer's
// credentials, LOCAL_PEERCRED).
func Authorize(c net.Conn) error {
	uc, ok := c.(*net.UnixConn)
	if !ok {
		return fmt.Errorf("not a unix connection")
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return err
	}
	var cred *unix.Xucred
	var cerr error
	if err := raw.Control(func(fd uintptr) {
		cred, cerr = unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
	}); err != nil {
		return err
	}
	if cerr != nil {
		return cerr
	}
	if cred.Uid == 0 {
		return nil
	}
	for _, g := range cred.Groups[:cred.Ngroups] {
		if g == adminGID {
			return nil
		}
	}
	return fmt.Errorf("uid %d is not an administrator", cred.Uid)
}
