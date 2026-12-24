//go:build darwin

package main

import (
	"errors"
	"log"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

// instanceRuns: a copy of the app runs under id (the lock file Wails holds).
func instanceRuns(id string) bool {
	fd, err := unix.Open(filepath.Join(os.TempDir(), id+".lock"), unix.O_WRONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return false
	}
	defer unix.Close(fd)
	return errors.Is(unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB), unix.EWOULDBLOCK)
}

// carryOver moves what an old build left under oldAppID to appID: the
// window's own data (theme, language, the welcome page done), which WebKit
// keeps by bundle, and the entry to open at login, which names the bundle.
func carryOver() {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	if err := moveDir(filepath.Join(home, "Library", "WebKit"), oldAppID, appID); err != nil {
		log.Printf("carry over the window's data: %v", err)
	}
	old := filepath.Join(home, "Library", "LaunchAgents", oldAppID+".plist")
	if _, err := os.Stat(old); err != nil {
		return
	}
	if err := setAutostart(nil, true); err != nil {
		log.Printf("carry over the login entry: %v", err)
		return
	}
	os.Remove(old)
}

// moveDir renames the folder from in dir, unless there is one named to.
func moveDir(dir, from, to string) error {
	from, to = filepath.Join(dir, from), filepath.Join(dir, to)
	if _, err := os.Lstat(from); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if _, err := os.Lstat(to); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.Rename(from, to)
}

// forgetAutostart: on macOS the app stays when its service goes.
func forgetAutostart() {}
