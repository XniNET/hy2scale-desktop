package overlay

import (
	"context"
	"crypto/ed25519"
	"encoding/binary"
	"time"
)

const (
	lobbyRotationFrame   = 3
	lobbyRotationSettle  = 2 * time.Second
	lobbyRotationTimeout = 30 * time.Second
	lobbyRotationBody    = len(MembershipHash{}) + 8
)

type lobbyRotationOffer struct {
	revision MembershipHash
	sequence uint64
	seen     time.Time
}

func (offer *lobbyRotationOffer) receive(room RoomID, tag Tag, device DeviceID, body []byte, now time.Time) {
	if len(body) != lobbyRotationBody+ed25519.SignatureSize {
		return
	}
	sequence := binary.BigEndian.Uint64(body[len(MembershipHash{}):lobbyRotationBody])
	if sequence <= offer.sequence {
		return
	}
	public, valid := parseDevice(device)
	proof := append(lobbyContext(room, tag, Tag{}, "rotation"), body[:lobbyRotationBody]...)
	if valid && ed25519.Verify(public, proof, body[lobbyRotationBody:]) {
		*offer = lobbyRotationOffer{revision: MembershipHash(body), sequence: sequence, seen: now}
	}
}

type lobbyRotationElection struct {
	revision   MembershipHash
	since      time.Time
	turns      map[DeviceID]time.Time
	sequence   uint64
	advertised bool
}

func (election *lobbyRotationElection) advertise(ctx context.Context, stream MemberStream, room RoomID, key ed25519.PrivateKey, revision MembershipHash) {
	ready := revision != (MembershipHash{})
	if !ready && !election.advertised {
		return
	}
	election.sequence++
	body := binary.BigEndian.AppendUint64(append([]byte{lobbyRotationFrame}, revision[:]...), election.sequence)
	proof := append(lobbyContext(room, stream.Tag(), Tag{}, "rotation"), body[1:]...)
	if stream.Send(ctx, Tag{}, append(body, ed25519.Sign(key, proof)...)) == nil {
		election.advertised = ready
	}
}

func (manager *Manager) rotationReadyLocked(current *network, state MembershipState) bool {
	if current.ctx.Err() != nil || !current.wantedEnabled || current.rangeConflict != "" ||
		current.membershipSaveFailed || current.membershipRevision != current.membershipSaved || !state.NeedsRotation ||
		!current.memberLocked(current.device) || !state.Members[current.device].Allows(MembershipRotate) {
		return false
	}
	manager.membershipSaverMu.RLock()
	defer manager.membershipSaverMu.RUnlock()
	return manager.membershipSaver != nil
}

func (manager *Manager) reconcileLobby(ctx context.Context, current *network, room RoomID, stream MemberStream, peers map[Tag]*lobbyPeer, election *lobbyRotationElection, now time.Time) {
	current.mu.Lock()
	state := current.membership.State()
	ready := manager.rotationReadyLocked(current, state)
	current.mu.Unlock()
	var revision MembershipHash
	if ready {
		revision = state.Revision
	}
	election.advertise(ctx, stream, room, current.key, revision)
	if !state.NeedsRotation {
		election.revision, election.turns = MembershipHash{}, nil
		return
	}
	if election.revision != state.Revision {
		election.revision, election.since, election.turns = state.Revision, now, make(map[DeviceID]time.Time)
		return
	}
	if now.Sub(election.since) < lobbyRotationSettle {
		return
	}
	var candidate DeviceID
	consider := func(device DeviceID) {
		if since, tried := election.turns[device]; tried && now.Sub(since) >= lobbyRotationTimeout {
			return
		}
		if candidate == "" || device < candidate {
			candidate = device
		}
	}
	if ready {
		consider(current.device)
	}
	for _, peer := range peers {
		if peer.rotation.revision == state.Revision && now.Sub(peer.rotation.seen) < onlineTTL && state.Members[peer.device].Allows(MembershipRotate) {
			consider(peer.device)
		}
	}
	if candidate == "" {
		clear(election.turns)
		return
	}
	if _, tried := election.turns[candidate]; !tried {
		election.turns[candidate] = now
	}
	if candidate != current.device {
		return
	}
	current.mu.Lock()
	defer current.mu.Unlock()
	state = current.membership.State()
	if state.Revision == revision && manager.rotationReadyLocked(current, state) {
		if _, err := current.membership.Append(current.key, MembershipChange{Kind: MembershipRotate}, now); err == nil {
			manager.refreshMembershipLocked(current)
		}
	}
}
