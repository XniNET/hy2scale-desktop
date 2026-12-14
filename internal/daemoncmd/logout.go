package daemoncmd

import (
	"io"
	"os"
)

// stderr is os.Stderr for log output, where a failed write is no failure:
// a service, or the app's own executable (a GUI program) started by
// ShellExecute, has no standard error to write to, and io.MultiWriter
// stops at the first writer that fails. It goes last, after the log's
// real destinations.
var stderr io.Writer = quiet{os.Stderr}

type quiet struct{ w io.Writer }

func (q quiet) Write(p []byte) (int, error) {
	q.w.Write(p)
	return len(p), nil
}
