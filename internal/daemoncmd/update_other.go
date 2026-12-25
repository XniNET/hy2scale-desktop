//go:build !darwin

package daemoncmd

import "errors"

// applyUpdate: on Windows the new version installs itself.
func applyUpdate(string, []string) error { return errors.New("macOS only") }
