//go:build windows

package daemoncmd

import (
	"io"
	"log"
	"os"
	"regexp"
)

// reportPipe is the only form of name reportTo opens: a pipe, never a
// file, so a caller cannot point an administrator's writes elsewhere.
var reportPipe = regexp.MustCompile(`^hy2scale-report-[0-9a-f]{32}$`)

// reportTo copies the log to the caller's pipe name as well.
func reportTo(name string) {
	if !reportPipe.MatchString(name) {
		return
	}
	f, err := os.OpenFile(`\\.\pipe\`+name, os.O_WRONLY, 0)
	if err != nil {
		return
	}
	log.SetOutput(io.MultiWriter(os.Stderr, f))
	reported = f
}

// reported is the caller's pipe (nil: none). A long-running command
// (attach) takes the log back once it serves, and writes only its final
// error here.
var reported io.Writer
