//go:build windows

// Package uninstaller carries uninstall.exe (cmd/hy2scale-uninstall)
// inside the app, so that the single-file app can put it in the install
// folder. Packaging builds put the built program beside this file and
// build with the tag embeduninstall; other builds carry none.
package uninstaller

// Bytes is uninstall.exe, or nil when this build carries none.
func Bytes() []byte { return program }
