//go:build !windows

package daemoncmd

// Elsewhere the caller runs the commands as root (sudo, osascript).
func needsElevation() bool { return false }

func asAdministrator() int { return 1 }
