//go:build windows

package main

import (
	"os"

	"github.com/xninets/hy2scale-desktop/internal/daemoncmd"
	"golang.org/x/sys/windows/svc"
)

// The Windows app is a single file: the same executable is the daemon
// when the service manager starts it or a daemon command is given
// (install, attach, ...), so old and new installed copies take the same
// commands.
func daemonRole() bool {
	if daemoncmd.Role(os.Args) {
		return true
	}
	service, _ := svc.IsWindowsService()
	return service
}

func runDaemon() { daemoncmd.Main() }
