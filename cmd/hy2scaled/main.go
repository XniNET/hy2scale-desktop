// hy2scaled is the client's privileged daemon (package daemoncmd): the
// launchd daemon on macOS, the service (or the portable run's daemon) on
// Windows, or in the foreground.
package main

import "github.com/xninets/hy2scale-desktop/internal/daemoncmd"

func main() { daemoncmd.Main() }
