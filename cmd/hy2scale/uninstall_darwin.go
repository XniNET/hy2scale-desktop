//go:build darwin

package main

// The uninstall window is Windows only.
func runUninstaller()             {}
func uninstallArgs(bool) []string { return nil }
func cleanUp([]string)            {}
