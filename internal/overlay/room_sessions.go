package overlay

import (
	"context"
	"slices"
	"time"
)

type roomSession struct {
	target        RoomTarget
	wireID        Identity
	lobby         bool
	stop          context.CancelFunc
	done          chan struct{}
	state, reason string
}

func (manager *Manager) runRooms(current *network) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	sessions := make(map[string]*roomSession)
	lobbies := make(map[string]*roomSession)
	var extra string
	var probe RoomTarget
	provider, realRooms := manager.room.(*CoreRoom)
	for current.ctx.Err() == nil {
		manager.persist(current)
		manager.retryRangeConflict(current)
		current.mu.Lock()
		enabled, pins := current.cfg.Enabled, current.cfg.DERP
		lobbyEnabled := current.lobbyEnabledLocked()
		wireID, lobbyID := current.dataRoomLocked(), current.lobbyIDLocked()
		hints := current.lobbyHintsLocked()
		current.mu.Unlock()
		for id, session := range sessions {
			select {
			case <-session.done:
				delete(sessions, id)
			default:
			}
		}
		for id, session := range lobbies {
			select {
			case <-session.done:
				delete(lobbies, id)
			default:
			}
		}
		var targets, lobbyTargets []RoomTarget
		var hasRoomCandidate bool
		if (enabled || lobbyEnabled) && realRooms {
			visible := provider.Targets()
			if lobbyEnabled && lobbyID != (RoomID{}) {
				lobbyTargets = ChooseRoomTargets(lobbyID, visible, nil, nil)
				for _, paths := range [][]string{pins, hints} {
					if len(paths) == 0 {
						continue
					}
					for _, target := range ChooseRoomTargets(lobbyID, visible, paths, nil) {
						if !containsRoom(lobbyTargets, target.NodeID) {
							lobbyTargets = append(lobbyTargets, target)
						}
					}
				}
			}
			hasRoomCandidate = slices.ContainsFunc(visible, func(target RoomTarget) bool { return target.Gateway || target.DERP })
			active := make(map[string]string)
			for id, session := range sessions {
				active[id] = session.target.Path
			}
			targets = ChooseRoomTargets(wireID.RoomID, visible, pins, active)
			if len(pins) == 0 {
				eligible := slices.DeleteFunc(slices.Clone(visible), func(target RoomTarget) bool { return !target.Gateway && !target.DERP })
				var paths []string
				for _, target := range eligible {
					paths = append(paths, target.Path)
				}
				if len(paths) != 0 {
					all := ChooseRoomTargets(wireID.RoomID, eligible, paths, active)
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
		} else if manager.room != nil {
			if enabled {
				targets = []RoomTarget{{}}
			}
			if lobbyEnabled && lobbyID != (RoomID{}) {
				lobbyTargets = []RoomTarget{{}}
			}
		}
		if wireID.RoomID == (RoomID{}) {
			targets = nil
		}
		for id, session := range lobbies {
			if !slices.ContainsFunc(lobbyTargets, func(target RoomTarget) bool { return target == session.target }) {
				session.stop()
				delete(lobbies, id)
			}
		}
		for _, target := range lobbyTargets {
			if lobbies[target.NodeID] == nil {
				ctx, stop := context.WithCancel(current.ctx)
				session := &roomSession{target: target, wireID: Identity{RoomID: lobbyID}, lobby: true, stop: stop, done: make(chan struct{})}
				lobbies[target.NodeID] = session
				go manager.runRoom(ctx, current, session, provider)
			}
		}
		wanted := make(map[string]RoomTarget)
		for _, target := range targets {
			wanted[target.NodeID] = target
		}
		for id, session := range sessions {
			if target, ok := wanted[id]; !ok || target.Path != session.target.Path || target.DERP != session.target.DERP || wireID.RoomID != session.wireID.RoomID {
				session.stop()
				delete(sessions, id)
			}
		}
		for _, target := range targets {
			if sessions[target.NodeID] == nil {
				ctx, stop := context.WithCancel(current.ctx)
				current.mu.Lock()
				epochStop := context.AfterFunc(current.dataEpochCtx, stop)
				if current.dataRoomLocked().RoomID != wireID.RoomID {
					stop()
				}
				current.mu.Unlock()
				session := &roomSession{target: target, wireID: wireID, stop: func() { epochStop(); stop() }, done: make(chan struct{})}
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
	defer session.stop()
	delay := time.Second
	for ctx.Err() == nil {
		joinCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		var stream MemberStream
		var err error
		if provider != nil {
			stream, err = provider.join(joinCtx, session.wireID.RoomID, session.target.Path)
		} else {
			stream, err = manager.room.Join(joinCtx, session.wireID.RoomID)
		}
		cancel()
		current.mu.Lock()
		session.state, session.reason = RoomFailure(err)
		current.mu.Unlock()
		if err == nil {
			delay = time.Second
			if session.lobby {
				manager.syncLobby(ctx, current, stream, session.wireID.RoomID)
			} else {
				manager.syncMembers(ctx, current, session.wireID, stream, session.target)
			}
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
