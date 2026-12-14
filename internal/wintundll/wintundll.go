//go:build windows

// Package wintundll carries wintun.dll inside the executable, so that the
// Windows app is a single file. Packaging builds put the DLL (from
// wintun.net, signed by WireGuard LLC) beside this file and build with
// the tag embedwintun; other builds carry nothing and use a wintun.dll
// beside the executable, as before.
package wintundll

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// Embedded reports whether this build carries the DLL.
func Embedded() bool { return len(dll) > 0 }

// Preload makes wintun.dll available when no copy sits beside the
// executable: it writes the embedded DLL into dir (a folder only
// administrators may change) with publish, unless the same bytes are
// there, and loads it from there. The wintun package's own load by name
// then gets the module already loaded.
func Preload(dir string, publish func(path string, data []byte) error) error {
	if !Embedded() {
		return nil
	}
	if exe, err := os.Executable(); err == nil {
		if _, err := os.Stat(filepath.Join(filepath.Dir(exe), "wintun.dll")); err == nil {
			return nil
		}
	}
	path := filepath.Join(dir, "wintun.dll")
	if have, err := os.ReadFile(path); err != nil || !bytes.Equal(have, dll) {
		if err := publish(path, dll); err != nil {
			return err
		}
	}
	if _, err := windows.LoadLibraryEx(path, 0, windows.LOAD_WITH_ALTERED_SEARCH_PATH); err != nil {
		return errors.Join(errors.New("load wintun.dll"), err)
	}
	return nil
}

// Bytes is the embedded DLL, or nil (the install puts it beside the app).
func Bytes() []byte { return dll }
