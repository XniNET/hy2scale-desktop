//go:build windows

// hy2scale-uninstall is uninstall.exe in the install folder (the list of
// apps runs it too). It copies the app beside it to a folder of its own
// under the temporary files and opens the uninstall window from that copy,
// then exits: nothing in the install folder is in use while it goes. The
// copy is deleted at the next restart (the uninstall arranges that).
package main

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
)

func main() {
	self, err := os.Executable()
	if err != nil {
		os.Exit(1)
	}
	app := filepath.Join(filepath.Dir(self), "hy2scale.exe")
	dir, err := os.MkdirTemp("", "hy2scale-uninstall-")
	if err != nil {
		os.Exit(1)
	}
	copy := filepath.Join(dir, "hy2scale.exe")
	if err := copyFile(app, copy); err != nil {
		os.RemoveAll(dir)
		// the plain uninstall, as a last resort
		if err := exec.Command(app, "uninstall").Run(); err != nil {
			os.Exit(1)
		}
		return
	}
	if err := exec.Command(copy, "--uninstall-ui", filepath.Dir(self)).Start(); err != nil {
		os.Exit(1)
	}
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
