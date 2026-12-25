package main

import "github.com/xninet/hy2scale-desktop/internal/update"

// newerVersion reports whether version a is newer than b.
func newerVersion(a, b string) bool { return update.Newer(a, b) }
