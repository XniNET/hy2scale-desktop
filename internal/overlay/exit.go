package overlay

import (
	"context"
	"net"
	"net/netip"
	"slices"

	"github.com/FrankoonG/hy2scale/core/sockmark"
)

var exitDefaults = []netip.Prefix{netip.MustParsePrefix("0.0.0.0/0"), netip.MustParsePrefix("::/0")}

func (manager *Manager) ExitPrefixes() []netip.Prefix {
	var prefixes []netip.Prefix
	manager.mu.Lock()
	defer manager.mu.Unlock()
	for _, current := range manager.networks {
		if exit := current.cfg.Exit; current.cfg.Enabled && exit != nil && exit.Device != current.device {
			if exit.All {
				return append([]netip.Prefix(nil), exitDefaults...)
			}
			prefixes = append(prefixes, exit.Prefixes...)
		}
	}
	slices.SortFunc(prefixes, netip.Prefix.Compare)
	return slices.Compact(prefixes)
}

func (manager *Manager) SelectsExit(address netip.Addr) bool {
	current, _ := manager.exitNetwork(address)
	return current != nil
}

func usableExitTarget(address netip.Addr) bool {
	return address.Zone() == "" && !address.Is4In6() && address.IsGlobalUnicast()
}

func (manager *Manager) exitNetwork(address netip.Addr) (*network, DeviceID) {
	if !usableExitTarget(address) || manager.Covers(address) {
		return nil, ""
	}
	manager.mu.Lock()
	defer manager.mu.Unlock()
	best := -1
	var chosen *network
	var device DeviceID
	for _, current := range manager.networks {
		exit := current.cfg.Exit
		if !current.cfg.Enabled || exit == nil || exit.Device == current.device {
			continue
		}
		prefixes := exit.Prefixes
		if exit.All {
			prefixes = exitDefaults
		}
		for _, prefix := range prefixes {
			if prefix.Contains(address) && (prefix.Bits() > best || (prefix.Bits() == best && current.cfg.Name < chosen.cfg.Name)) {
				chosen, device, best = current, exit.Device, prefix.Bits()
			}
		}
	}
	return chosen, device
}

func (manager *Manager) DialConfiguredExit(ctx context.Context, protocol string, sourcePort uint16, target netip.AddrPort) (net.Conn, bool, error) {
	current, device := manager.exitNetwork(target.Addr())
	if current == nil {
		return nil, false, nil
	}
	conn, err := dialMemberExit(ctx, current, device, protocol, sourcePort, target)
	return conn, true, err
}

// DialMemberExit is the hook for a future policy terminal that selects a room and device.
func (manager *Manager) DialMemberExit(ctx context.Context, room RoomID, device DeviceID, protocol string, sourcePort uint16, target netip.AddrPort) (net.Conn, error) {
	manager.mu.Lock()
	current := manager.networks[room]
	manager.mu.Unlock()
	if current == nil || manager.Covers(target.Addr()) {
		return nil, ErrUnreachable
	}
	return dialMemberExit(ctx, current, device, protocol, sourcePort, target)
}

func dialMemberExit(ctx context.Context, current *network, device DeviceID, protocol string, sourcePort uint16, target netip.AddrPort) (net.Conn, error) {
	var kind byte
	switch protocol {
	case "tcp":
		kind = protocolExitTCP
	case "udp":
		kind = protocolExitUDP
	default:
		return nil, net.UnknownNetworkError(protocol)
	}
	if !usableExitTarget(target.Addr()) || target.Port() == 0 || sourcePort == 0 || device == current.device {
		return nil, ErrUnreachable
	}
	current.mu.Lock()
	plane, live := current.relay, current.presence[device]
	allowed := current.cfg.Enabled && plane != nil && current.validPeerLocked(device, live.tag) && current.records[device].Exit.Value == "true"
	source := current.id.DeviceIPv6(current.device)
	if target.Addr().Is4() {
		source = current.id.AllocateIPv4(current.snapshotLocked())[current.device]
	}
	current.mu.Unlock()
	if !allowed || !source.IsValid() {
		return nil, ErrUnreachable
	}
	flow, err := plane.open(ctx, device, live.tag, kind, netip.AddrPortFrom(source, sourcePort), target)
	if err != nil {
		return nil, err
	}
	return flow, nil
}

func systemExitDial(ctx context.Context, protocol string, _, target netip.AddrPort) (net.Conn, error) {
	return sockmark.DialContext(ctx, protocol, target.String())
}
