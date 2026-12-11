package overlay

import (
	"context"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

func (manager *Manager) syncLobby(ctx context.Context, current *network, stream MemberStream, room RoomID) {
	mesh.RunLobby(ctx, stream, room, current.key, mesh.LobbyHooks{
		Device: current.device, PeerLimit: maxMembers, PeerTTL: onlineTTL,
		CanAdmit: func() bool {
			current.mu.Lock()
			defer current.mu.Unlock()
			return current.membershipRevision == current.membershipSaved &&
				mesh.LobbyCanAdmit(current.membership.State(), current.device)
		},
		SelectAdmitter: func(peers map[Tag]*mesh.LobbyPeer, now time.Time) {
			manager.selectLobbyAdmitter(current, peers, now)
		},
		Request: func(peer DeviceID) (mesh.LobbyMessage, bool) {
			return manager.lobbyRequest(current, peer)
		},
		Handle: func(peer DeviceID, message mesh.LobbyMessage) (mesh.LobbyMessage, bool) {
			return manager.handleLobby(current, peer, message)
		},
		Expire: func(now time.Time) { manager.expireLobby(current, now) },
		RotationState: func() (MembershipState, bool) {
			current.mu.Lock()
			defer current.mu.Unlock()
			state := current.membership.State()
			return state, manager.rotationReadyLocked(current, state)
		},
		Rotate: func(revision MembershipHash, now time.Time) {
			manager.rotateLobby(current, revision, now)
		},
		DeliveryError: func(err error) { logLobbyAdmissionFailure(current, err) },
	})
}
