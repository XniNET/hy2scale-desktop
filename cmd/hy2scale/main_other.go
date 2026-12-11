//go:build !windows && !darwin

// The desktop app is for Windows and macOS; on Linux hy2scale has its
// own web panel.
package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "hy2scale desktop runs on Windows and macOS")
	os.Exit(1)
}
