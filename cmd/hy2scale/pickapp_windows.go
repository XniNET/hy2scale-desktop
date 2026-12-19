//go:build windows

package main

import "os"

// appFilters: the programs a rule by app can name.
func appFilters() []fileFilter { return []fileFilter{{Name: "Programs", Pattern: "*.exe"}} }

// appsDir: where the program picker opens.
func appsDir() string {
	if dir := os.Getenv("ProgramFiles"); dir != "" {
		return dir
	}
	return ""
}
