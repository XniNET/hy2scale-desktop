//go:build !windows

package main

// reportTo: elsewhere the caller reads the command's output directly.
func reportTo(string) {}
