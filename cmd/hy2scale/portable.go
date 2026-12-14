//go:build windows || darwin

package main

import (
	"errors"
	"os"
	"path/filepath"
)

// The portable app (Windows): with no service installed, the app starts
// the daemon as administrator at each launch, for as long as it runs. The
// choice is kept per user, beside the window size.

func portableMarker() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "hy2scale", "portable")
}

// portableChosen: the user chose to run without installing.
func portableChosen() bool {
	path := portableMarker()
	if path == "" {
		return false
	}
	_, err := os.Stat(path)
	return err == nil
}

func choosePortable(on bool) error {
	path := portableMarker()
	if path == "" {
		return errors.New("no configuration folder")
	}
	if !on {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, nil, 0o600)
}
