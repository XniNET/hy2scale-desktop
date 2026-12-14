//go:build windows

// hy2scale-uninstall is uninstall.exe in the install folder: it runs the
// app beside it with "uninstall" (which asks for administrator rights
// itself) and waits for it. The list of apps runs it too.
package main

import (
	"os"
	"os/exec"
	"path/filepath"
)

func main() {
	self, err := os.Executable()
	if err != nil {
		os.Exit(1)
	}
	cmd := exec.Command(filepath.Join(filepath.Dir(self), "hy2scale.exe"), "uninstall")
	if err := cmd.Run(); err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			os.Exit(exit.ExitCode())
		}
		os.Exit(1)
	}
}
