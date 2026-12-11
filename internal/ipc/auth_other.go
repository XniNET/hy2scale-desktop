//go:build !darwin && !windows

package ipc

import (
	"net"
	"os"
	"path/filepath"
)

// Other systems (tests on Linux): a socket under the temp directory,
// owner-only.
func defaultPath() string { return filepath.Join(os.TempDir(), "hy2scaled.sock") }

func restrict(path string, _ []string) error { return os.Chmod(path, 0o600) }

func authorize(net.Conn, []string) error { return nil }
