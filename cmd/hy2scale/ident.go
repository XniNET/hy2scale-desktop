//go:build windows || darwin

package main

// appID identifies the app to the system: the running instance, its entry
// to open at login and, on macOS, its bundle. oldAppID is what builds before
// 1.0.0 used; what they left under it is carried over (carryOver).
const (
	appID    = "io.xninet.hy2scale"
	oldAppID = "io.github.xninet.hy2scale"
)

// instanceID is the ID this copy looks for a running one under: while an old
// build runs, the old one, so that it hears of this copy and gives way to it
// (or shows its window) as it would for one of its own.
func instanceID() string {
	if instanceRuns(oldAppID) {
		return oldAppID
	}
	return appID
}
