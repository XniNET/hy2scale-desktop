//go:build windows

package main

import (
	"errors"
	"log"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// The current user's programs to open at login, and which of them the user
// has switched off in the Task Manager.
const (
	runKey      = `Software\Microsoft\Windows\CurrentVersion\Run`
	approvedKey = `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`
)

// instanceRuns: a copy of the app runs under id (the mutex Wails holds).
func instanceRuns(id string) bool {
	h, err := windows.OpenMutex(windows.SYNCHRONIZE, false, windows.StringToUTF16Ptr("wails-app-"+id+"-sim"))
	if err != nil {
		return errors.Is(err, windows.ERROR_ACCESS_DENIED)
	}
	windows.CloseHandle(h)
	return true
}

// carryOver moves what an old build left under oldAppID to appID.
func carryOver() {
	if !runsInstalled() {
		return
	}
	for _, key := range []string{approvedKey, runKey} {
		if err := renameValue(key, oldAppID, appID); err != nil {
			log.Printf("carry over the login entry: %v", err)
			return
		}
	}
}

// renameValue renames a value of the current user's key; a value already
// there under the new name stays, and the old one goes.
func renameValue(path, from, to string) error {
	key, err := registry.OpenKey(registry.CURRENT_USER, path, registry.QUERY_VALUE|registry.SET_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer key.Close()
	size, kind, err := key.GetValue(from, nil)
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, _, err := key.GetValue(to, nil); errors.Is(err, registry.ErrNotExist) {
		if kind == registry.BINARY {
			data := make([]byte, size)
			n, _, err := key.GetValue(from, data)
			if err != nil {
				return err
			}
			if err := key.SetBinaryValue(to, data[:n]); err != nil {
				return err
			}
		} else {
			text, _, err := key.GetStringValue(from)
			if err != nil {
				return err
			}
			if err := key.SetStringValue(to, text); err != nil {
				return err
			}
		}
	}
	return key.DeleteValue(from)
}

// forgetAutostart: the installed app is gone, and its entry to open at login
// with it.
func forgetAutostart() {
	if app := installedApp(); app != "" {
		if err := removeRunEntries(runKey, app); err != nil {
			log.Printf("remove the login entry: %v", err)
		}
	}
}

// removeRunEntries deletes the values of the current user's key that start exe.
func removeRunEntries(path, exe string) error {
	key, err := registry.OpenKey(registry.CURRENT_USER, path, registry.QUERY_VALUE|registry.SET_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer key.Close()
	names, err := key.ReadValueNames(-1)
	if err != nil {
		return err
	}
	for _, name := range names {
		text, _, err := key.GetStringValue(name)
		if err != nil {
			continue
		}
		args, err := windows.DecomposeCommandLine(text)
		if err != nil || len(args) == 0 || !strings.EqualFold(filepath.Clean(args[0]), filepath.Clean(exe)) {
			continue
		}
		if err := key.DeleteValue(name); err != nil {
			return err
		}
	}
	return nil
}
