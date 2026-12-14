//go:build darwin

package main

// macOS ships the daemon as its own executable in the bundle.
func daemonRole() bool { return false }

func runDaemon() {}
