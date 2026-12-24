//go:build darwin

package main

import "errors"

// macOS: the app is wherever the user keeps it; only the service installs.
func runsInstalled() bool               { return false }
func installAll(func(string)) error     { return errors.New("Windows only") }
func relaunchInstalled(...string) error { return errors.New("Windows only") }
func waitAfter([]string)                {}
