package overlay

import (
	"context"
	"slices"
	"time"
)

type roomSession struct {
	target        RoomTarget
	stop          context.CancelFunc
	done          chan struct{}
	state, reason string
}

func (manager *Manager) runRooms(current *network) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	sessions := make(map[string]*roomSession)
	var extra string
	var probe RoomTarget
	provider, realRooms := manager.room.(*CoreRoom)
	for current.ctx.Err() == nil {
		manager.persist(current)
		current.mu.Lock()
		enabled, pins := current.cfg.Enabled, current.cfg.DERP
		current.mu.Unlock()
		for id, session := range sessions {
			select {
			case <-session.done:
				delete(sessions, id)
			default:
			}
		}
		var targets []RoomTarget
		var hasRoomCandidate bool
		if enabled && realRooms {
			visible := provider.Targets()
			hasRoomCandidate = slices.ContainsFunc(visible, func(target RoomTarget) bool { return target.Gateway || target.DERP })
			active := make(map[string]string)
			for id, session := range sessions {
				active[id] = session.target.Path
			}
			targets = ChooseRoomTargets(current.id.RoomID, visible, pins, active)
			if len(pins) == 0 {
				eligible := slices.DeleteFunc(slices.Clone(visible), func(target RoomTarget) bool { return !target.Gateway && !target.DERP })
				var paths []string
				for _, target := range eligible {
					paths = append(paths, target.Path)
				}
				if len(paths) != 0 {
					all := ChooseRoomTargets(current.id.RoomID, eligible, paths, active)
					current.mu.Lock()
					for _, candidate := range all {
						if containsRoom(targets, candidate.NodeID) {
							continue
						}
						if candidate.NodeID == extra || current.needsRoomLocked(candidate.NodeID) {
							targets = append(targets, candidate)
							extra = candidate.NodeID
							break
						}
					}
					current.mu.Unlock()
				}
				visibleWithoutDERP := func(candidate RoomTarget) bool {
					return !candidate.DERP && !candidate.Gateway && !containsRoom(targets, candidate.NodeID)
				}
				if !slices.ContainsFunc(visible, func(target RoomTarget) bool {
					return target.NodeID == probe.NodeID && target.Path == probe.Path && visibleWithoutDERP(target)
				}) {
					probe = RoomTarget{}
				}
				if probe.Path == "" {
					for _, target := range visible {
						old := sessions[target.NodeID]
						if visibleWithoutDERP(target) && old != nil && old.target.DERP && old.target.Path == target.Path {
							probe = target
							break
						}
					}
				}
				if probe.Path != "" {
					targets = append(targets, probe)
				}
			} else {
				extra = ""
				probe = RoomTarget{}
			}
		} else if enabled && manager.room != nil {
			targets = []RoomTarget{{}}
		}
		wanted := make(map[string]RoomTarget)
		for _, target := range targets {
			wanted[target.NodeID] = target
		}
		for id, session := range sessions {
			if target, ok := wanted[id]; !ok || target.Path != session.target.Path || target.DERP != session.target.DERP {
				session.stop()
			}
		}
		for _, target := range targets {
			if sessions[target.NodeID] == nil {
				ctx, stop := context.WithCancel(current.ctx)
				session := &roomSession{target: target, stop: stop, done: make(chan struct{})}
				sessions[target.NodeID] = session
				go manager.runRoom(ctx, current, session, provider)
			}
		}
		current.mu.Lock()
		current.roomState, current.roomReason = "waiting_for_room", ""
		if enabled && realRooms && len(targets) == 0 && !hasRoomCandidate {
			current.roomState = "no_derp"
		}
		for _, target := range targets {
			session := sessions[target.NodeID]
			if session.reason != "" && (len(current.rooms) == 0 || session.state == "derp_off") {
				current.roomState, current.roomReason = session.state, session.reason
				break
			}
		}
		current.mu.Unlock()
		select {
		case <-current.ctx.Done():
		case <-ticker.C:
		}
	}
}

func containsRoom(targets []RoomTarget, id string) bool {
	return slices.ContainsFunc(targets, func(target RoomTarget) bool { return target.NodeID == id })
}

func (current *network) needsRoomLocked(node string) bool {
	for _, other := range current.announced {
		if time.Since(time.UnixMilli(other.time)) >= onlineTTL || !slices.Contains(other.nodes, node) {
			continue
		}
		if !slices.ContainsFunc(other.nodes, func(id string) bool {
			plane := current.rooms[id]
			return plane != nil && plane.packets.ctx.Err() == nil
		}) {
			return true
		}
	}
	return false
}

func (manager *Manager) runRoom(ctx context.Context, current *network, session *roomSession, provider *CoreRoom) {
	defer close(session.done)
	delay := time.Second
	for ctx.Err() == nil {
		joinCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		var stream MemberStream
		var err error
		if provider != nil {
			stream, err = provider.join(joinCtx, current.id.RoomID, session.target.Path)
		} else {
			stream, err = manager.room.Join(joinCtx, current.id.RoomID)
		}
		cancel()
		current.mu.Lock()
		session.state, session.reason = RoomFailure(err)
		current.mu.Unlock()
		if err == nil {
			delay = time.Second
			manager.syncMembers(ctx, current, stream, session.target)
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
		case <-timer.C:
		}
		timer.Stop()
		delay = min(delay*2, 30*time.Second)
	}
}
