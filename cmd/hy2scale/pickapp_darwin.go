//go:build darwin

package main

// appFilters: the programs a rule by app can name (bundles are chosen
// whole: the panel treats them as files).
func appFilters() []fileFilter { return []fileFilter{{Name: "Applications", Pattern: "*.app"}} }

// appsDir: where the program picker opens.
func appsDir() string { return "/Applications" }
