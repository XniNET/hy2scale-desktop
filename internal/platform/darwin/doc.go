// Package darwin implements platform.Platform on macOS: utun devices from
// the kernel control socket, addresses by ioctl, interface routes through a
// PF_ROUTE socket, DNS through the SystemConfiguration dynamic store (via
// purego, without cgo) and socket binding with IP_BOUND_IF / IPV6_BOUND_IF.
package darwin
