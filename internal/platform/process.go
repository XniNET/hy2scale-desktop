package platform

import "net/netip"

// Process is the best-effort owner of a local socket. Name and Path may
// be empty even when the socket table reports the PID.
type Process struct {
	PID        int
	Name, Path string
}

// ProcessFinder is an optional platform capability for attributing captured
// TCP and UDP sockets. TCP matches both endpoints; UDP matches the local
// endpoint and may be unable to identify a unique owner.
type ProcessFinder interface {
	FindProcess(network string, local, remote netip.AddrPort) (Process, bool)
}
