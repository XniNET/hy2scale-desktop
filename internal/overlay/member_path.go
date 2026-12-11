package overlay

import (
	"context"
	"encoding/hex"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
)

const MaxMemberPathHops = 8

func IsMemberPath(path string) bool {
	for hop := range strings.SplitSeq(path, "/") {
		if strings.HasPrefix(hop, "@") {
			return true
		}
	}
	return false
}

func splitMember(hop string) (name, network string, valid bool) {
	name, network, qualified := strings.Cut(strings.TrimPrefix(hop, "@"), ".")
	return name, network, ValidateName(name) && (!qualified || ValidateName(network))
}

func ValidateMemberPath(path string) error {
	hops := strings.Split(path, "/")
	if len(hops) > MaxMemberPathHops {
		return fmt.Errorf("member path exceeds %d hops", MaxMemberPathHops)
	}
	member := false
	for _, hop := range hops {
		if strings.HasPrefix(hop, "@") {
			if _, _, valid := splitMember(hop); !valid {
				return fmt.Errorf("invalid member hop %q", hop)
			}
			member = true
		} else if member {
			return fmt.Errorf("node hop %q after a member is not supported", hop)
		}
	}
	return nil
}

func (manager *Manager) resolveMemberPath(path string) (RoomID, []DeviceID, error) {
	if err := ValidateMemberPath(path); err != nil {
		return RoomID{}, nil, err
	}
	if !strings.HasPrefix(path, "@") {
		return RoomID{}, nil, fmt.Errorf("node-pinned member relay is unavailable with this core version")
	}
	if manager == nil {
		return RoomID{}, nil, fmt.Errorf("client networks are unavailable")
	}
	if manager.room == nil {
		return RoomID{}, nil, fmt.Errorf("client-network room provider is unavailable")
	}
	networks := manager.List()
	hops := strings.Split(path, "/")
	var room RoomID
	var devices []DeviceID
	for index, hop := range hops {
		name, network, _ := splitMember(hop)
		var selected *NetworkView
		var peer MemberView
		for networkIndex := range networks {
			view := &networks[networkIndex]
			if network != "" && network != view.Name {
				continue
			}
			for _, candidate := range view.Members {
				if candidate.Name != name {
					continue
				}
				if selected != nil {
					return room, nil, fmt.Errorf("ambiguous member %s; qualify by network or rename duplicates in the same network", hop)
				}
				selected, peer = view, candidate
			}
		}
		switch {
		case selected == nil:
			return room, nil, fmt.Errorf("unknown member %s", hop)
		case peer.Device == selected.Device || slices.Contains(devices, peer.Device):
			return room, nil, fmt.Errorf("repeated or local member hop %s", hop)
		case index != 0 && selected.ID != room.String():
			return room, nil, fmt.Errorf("member relay hops must share a client network")
		case !selected.Enabled:
			return room, nil, fmt.Errorf("network for %s is disabled", hop)
		case !peer.Online:
			return room, nil, fmt.Errorf("member %s is offline", hop)
		case index == len(hops)-1 && !peer.AllowExit:
			return room, nil, fmt.Errorf("member %s does not allow exit", hop)
		case index < len(hops)-1 && !peer.AllowRelay:
			return room, nil, fmt.Errorf("member %s does not allow relay", hop)
		}
		if index == 0 {
			if _, err := hex.Decode(room[:], []byte(selected.ID)); err != nil {
				return room, nil, err
			}
		}
		devices = append(devices, peer.Device)
	}
	return room, devices, nil
}

func (manager *Manager) MemberPathHealth(path string) error {
	_, _, err := manager.resolveMemberPath(path)
	return err
}

func (manager *Manager) DialMemberPath(ctx context.Context, path, protocol string, sourcePort uint16, target netip.AddrPort) (net.Conn, error) {
	room, devices, err := manager.resolveMemberPath(path)
	if err != nil {
		return nil, err
	}
	if len(devices) == 1 {
		return manager.DialMemberExit(ctx, room, devices[0], protocol, sourcePort, target)
	}
	if manager.Covers(target.Addr()) {
		return nil, ErrUnreachable
	}
	manager.mu.Lock()
	current := manager.networks[room]
	manager.mu.Unlock()
	if current == nil {
		return nil, ErrUnreachable
	}
	current.mu.Lock()
	plane := current.relay
	current.mu.Unlock()
	if plane == nil {
		return nil, ErrUnreachable
	}
	return plane.openMemberExit(ctx, devices, protocol, sourcePort, target)
}
