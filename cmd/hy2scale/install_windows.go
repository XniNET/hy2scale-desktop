//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

// installedApp is the installed program (internal/daemoncmd): the app,
// and the service too.
func installedApp() string {
	pf, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		return ""
	}
	return filepath.Join(pf, "hy2scale", "hy2scale.exe")
}

// runsInstalled: this is the installed app, not a portable copy.
func runsInstalled() bool {
	self, err := os.Executable()
	app := installedApp()
	return err == nil && app != "" && strings.EqualFold(filepath.Clean(self), filepath.Clean(app))
}

// installAll installs the service and the app (one UAC prompt).
func installAll(onLine func(string)) error {
	bin, err := daemonPath()
	if err != nil {
		return err
	}
	id, err := currentAccount()
	if err != nil {
		return err
	}
	cfg, err := firstConfig()
	if err != nil {
		return err
	}
	defer os.Remove(cfg)
	return runElevatedOn(onLine, bin, "install", "-app", "-operator", id, cfg)
}

// relaunchInstalled starts the installed app, which waits for this one
// to exit (one instance at a time).
func relaunchInstalled(args ...string) error {
	return exec.Command(installedApp(), append([]string{"--after", strconv.Itoa(os.Getpid())}, args...)...).Start()
}

// waitAfter: started with --after PID (by relaunchInstalled), wait until
// that app has exited, for at most a while.
func waitAfter(args []string) {
	for i, a := range args {
		if a != "--after" || i+1 >= len(args) {
			continue
		}
		pid, err := strconv.ParseUint(args[i+1], 10, 32)
		if err != nil {
			return
		}
		h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
		if err != nil {
			return // already gone
		}
		windows.WaitForSingleObject(h, uint32((15 * time.Second).Milliseconds()))
		windows.CloseHandle(h)
	}
}
