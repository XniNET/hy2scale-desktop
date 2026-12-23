//go:build darwin

package darwin

import (
	"errors"
	"fmt"
	"maps"
	"net/netip"
	"slices"
	"time"
)

// The capture guard lets the service's own TCP and UDP out by its group. pf
// tells the group of no other protocol, so the pings the service sends in
// place of an application's (Ping) would be blocked with everyone else's.
// They pass by destination instead: an address is let out for echo requests
// while the service pings it, and a little longer, so a running ping does not
// change the table every second.
const (
	pingTable     = "hy2scale_ping"
	pingPassFor   = 10 * time.Second
	pingPassLimit = 256 // addresses at once
)

func pingRules(pings map[netip.Addr]time.Time) string {
	list := ""
	if len(pings) != 0 {
		var addrs []netip.Prefix
		for _, addr := range slices.SortedFunc(maps.Keys(pings), netip.Addr.Compare) {
			addrs = append(addrs, netip.PrefixFrom(addr, addr.BitLen()))
		}
		for i, text := range prefixText(addrs) {
			if i > 0 {
				list += ", "
			}
			list += text
		}
	}
	return fmt.Sprintf("table <%[1]s> persist { %[2]s }\n"+
		"pass out quick inet proto icmp to <%[1]s> icmp-type echoreq no state\n"+
		"pass out quick inet6 proto icmp6 to <%[1]s> icmp6-type echoreq no state\n", pingTable, list)
}

// passPing lets echo requests to dst through the guard for pingPassFor.
func (p *darwinPlatform) passPing(dst netip.Addr) error {
	dst = dst.Unmap().WithZone("")
	p.mu.Lock()
	defer p.mu.Unlock()
	guard := p.guard
	if guard == nil || !guard.installed ||
		!slices.ContainsFunc(guard.prefixes, func(prefix netip.Prefix) bool { return prefix.Contains(dst) }) {
		return nil // not blocked
	}
	until := time.Now().Add(pingPassFor)
	if _, ok := guard.pings[dst]; ok {
		guard.pings[dst] = until
		return nil
	}
	if len(guard.pings) >= pingPassLimit {
		return errors.New("capture guard: too many addresses pinged at once")
	}
	if _, err := pf("", "-a", captureAnchor, "-t", pingTable, "-T", "add", dst.String()); err != nil {
		return err
	}
	if guard.pings == nil {
		guard.pings = make(map[netip.Addr]time.Time)
	}
	guard.pings[dst] = until
	time.AfterFunc(pingPassFor, func() { p.endPing(guard, dst) })
	return nil
}

func (p *darwinPlatform) endPing(guard *captureGuard, dst netip.Addr) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.guard != guard {
		return // removed, with its table
	}
	if left := time.Until(guard.pings[dst]); left > 0 {
		time.AfterFunc(left, func() { p.endPing(guard, dst) })
		return
	}
	if _, err := pf("", "-a", captureAnchor, "-t", pingTable, "-T", "delete", dst.String()); err != nil && guard.installed {
		time.AfterFunc(pingPassFor, func() { p.endPing(guard, dst) })
		return
	}
	delete(guard.pings, dst)
}
