package mesh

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

func (election *lobbyRotationElection) reconcile(ctx context.Context, stream MemberStream, room RoomID, key ed25519.PrivateKey, hooks LobbyHooks, peers map[Tag]*LobbyPeer, now time.Time) {
	state, ready := hooks.RotationState()
	var revision MembershipHash
	if ready {
		revision = state.Revision
	}
	election.advertise(ctx, stream, room, key, revision)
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
		consider(hooks.Device)
	}
	for _, peer := range peers {
		if peer.rotation.revision == state.Revision && now.Sub(peer.rotation.seen) < hooks.PeerTTL && state.Members[peer.Device].Allows(MembershipRotate) {
			consider(peer.Device)
		}
	}
	if candidate == "" {
		clear(election.turns)
		return
	}
	if _, tried := election.turns[candidate]; !tried {
		election.turns[candidate] = now
	}
	if candidate != hooks.Device {
		return
	}
	hooks.Rotate(revision, now)
}
