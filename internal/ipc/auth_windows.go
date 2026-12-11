//go:build windows

package ipc

import (
	"fmt"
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
// Administrators full control, the allowed accounts (the user interface
// runs as the logged-on user) read and write. Windows does not report a
// unix socket peer's identity, so the ACL alone decides who connects.
func restrict(path string, allow []string) error {
	sddl, err := socketSDDL(allow)
	if err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString(sddl)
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

func socketSDDL(allow []string) (string, error) {
	sddl := "D:P(A;;FA;;;SY)(A;;FA;;;BA)"
	for _, s := range allow {
		sid, err := windows.StringToSid(s)
		if err != nil {
			return "", fmt.Errorf("allowed account %q: %w", s, err)
		}
		sddl += "(A;;FRFW;;;" + sid.String() + ")"
	}
	return sddl, nil
}

func authorize(net.Conn, []string) error { return nil }
