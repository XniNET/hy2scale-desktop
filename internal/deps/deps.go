//go:build deps

// Package deps pins dependencies that packages under development will
// import, so that go.mod and vendor/ change in one place. Remove an entry
// once a real package imports it.
package deps

import (
	_ "github.com/ebitengine/purego"
	_ "golang.org/x/net/route"
	_ "golang.org/x/sys/unix"
	_ "golang.org/x/sys/windows"
	_ "golang.org/x/sys/windows/svc"
	_ "golang.org/x/sys/windows/svc/eventlog"
	_ "golang.org/x/sys/windows/svc/mgr"
	_ "golang.zx2c4.com/wintun"
	_ "golang.zx2c4.com/wireguard/windows/tunnel/firewall"
	_ "golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"
	_ "gvisor.dev/gvisor/pkg/tcpip/stack"
)
