//go:build !windows

package main

import "io"

// reportTo: elsewhere the caller reads the command's output directly.
func reportTo(string) {}

// reported is the caller's pipe (Windows only).
var reported io.Writer
