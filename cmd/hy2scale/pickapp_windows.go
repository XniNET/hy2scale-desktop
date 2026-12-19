//go:build windows

package main

import (
	"os"

	platwin "github.com/xninet/hy2scale-desktop/internal/platform/windows"
)

// programIcon: the icon of a chosen program (PNG; nil when it has none).
func programIcon(path string) ([]byte, error) { return platwin.ProgramIcon(path) }

// appFilters: the programs a rule by app can name.
func appFilters() []fileFilter { return []fileFilter{{Name: "Programs", Pattern: "*.exe"}} }

// appsDir: where the program picker opens.
func appsDir() string {
	if dir := os.Getenv("ProgramFiles"); dir != "" {
		return dir
	}
	return ""
}
