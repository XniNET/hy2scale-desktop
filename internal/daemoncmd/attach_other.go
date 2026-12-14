//go:build !windows

package daemoncmd

import "errors"

// attach: the portable app is Windows only.
func attach(uint32, []string) error { return errors.New("attach: Windows only") }
