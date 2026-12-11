package overlay

import (
	"context"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

func (manager *Manager) syncLobby(ctx context.Context, current *network, stream MemberStream, scope mesh.RendezvousScope) {
	hooks := mesh.LobbyHooks{
		Device: current.device, PeerLimit: maxMembers,
		Authorize: func(peer DeviceID) bool {
			current.mu.Lock()
			defer current.mu.Unlock()
			state := current.membership.State()
			if scope.Peer != "" && peer != scope.Peer {
				return false
			}
			if scope.Invite != (MembershipHash{}) {
				if pending := current.membershipState.PendingJoin; pending != nil {
					return pending.Invite.ID() == scope.Invite && peer == pending.Invite.Issuer
				}
				return !current.membershipState.Left && mesh.LobbyCanAdmit(state, current.device)
			}
			if current.membershipState.PendingJoin != nil && current.admissionRecoveryLocked(scope) {
				return !current.membershipState.Left
			}
			return state.HasMember(peer) && (state.HasMember(current.device) || current.membershipState.Left && !scope.Mailbox)
		},
		Request: func(session *mesh.Session) (mesh.LobbyMessage, bool) {
			return manager.lobbyRequest(current, session, scope)
		},
		Handle: func(session *mesh.Session, message mesh.LobbyMessage) (mesh.LobbyMessage, bool) {
			return manager.handleLobby(current, session, scope, message)
		},
		Expire: func(now time.Time) { manager.expireLobby(current, now) },
	}
	if !scope.Mailbox && scope.Invite == (MembershipHash{}) {
		hooks.RotationState = func() (MembershipState, bool) {
			current.mu.Lock()
			defer current.mu.Unlock()
			state := current.membership.State()
			return state, manager.rotationReadyLocked(current, state)
		}
		hooks.Rotate = func(revision MembershipHash, now time.Time) {
			manager.rotateLobby(current, revision, now)
		}
	}
	mesh.RunLobby(ctx, stream, scope, current.key, hooks)
}
