//go:build darwin

package ipc

import (
	"fmt"
	"net"
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

func defaultPath() string { return "/var/run/hy2scale/hy2scaled.sock" }

// restrict: root-owned, 0666; authorize checks every peer.
func restrict(path string, _ []string) error {
	if err := os.Chown(path, 0, 0); err != nil {
		return err
	}
	return os.Chmod(path, 0o666)
}

// authorize admits root and the allowed user IDs, by the peer's
// credentials (LOCAL_PEERCRED).
func authorize(c net.Conn, allow []string) error {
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
	uid := strconv.FormatUint(uint64(cred.Uid), 10)
	for _, a := range allow {
		if a == uid {
			return nil
		}
	}
	return fmt.Errorf("uid %s is not allowed", uid)
}
