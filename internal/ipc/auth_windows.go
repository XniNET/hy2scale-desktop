//go:build windows

package ipc

import (
	"net"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func defaultPath() string {
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	return filepath.Join(base, "hy2scale", "hy2scaled.sock")
}

// restrict gives the socket file a protected ACL: SYSTEM and
// Administrators full control, interactively logged-on users read and
// write (the user interface runs as the logged-on user).
func restrict(path string) error {
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFW;;;IU)")
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
}

// Authorize: Windows does not report a unix socket peer's identity; the
// socket's ACL decides who can connect.
func Authorize(net.Conn) error { return nil }
