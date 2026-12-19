//go:build darwin

package main

import "github.com/xninet/hy2scale-desktop/internal/platform/darwin"

// programIcon: the icon of a chosen app (PNG; nil when it has none).
func programIcon(path string) ([]byte, error) { return darwin.ProgramIcon(path) }

// appFilters: the programs a rule by app can name (bundles are chosen
// whole: the panel treats them as files).
func appFilters() []fileFilter { return []fileFilter{{Name: "Applications", Pattern: "*.app"}} }

// appsDir: where the program picker opens.
func appsDir() string { return "/Applications" }
