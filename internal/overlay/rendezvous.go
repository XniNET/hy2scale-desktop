package overlay

import (
	"crypto/rand"
	"slices"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

func (current *network) rendezvousScopesLocked(now time.Time) []mesh.RendezvousScope {
	if current.membership == nil || !current.lobbyEnabledLocked() {
		return nil
	}
	state := current.membership.State()
	if pending := current.membershipState.PendingJoin; pending != nil && !state.HasMember(current.device) {
		var scopes []mesh.RendezvousScope
		if invite, secret, err := mesh.InviteAdmission(current.membershipState.Invite); err == nil && invite.ValidAt(now.UnixMilli()) {
			scopes = append(scopes, mesh.AdmissionRendezvous(invite, secret, invite.Issuer))
		}
		if candidate := current.membershipState.JoinCandidate; candidate != nil && current.membershipRevision == current.membershipSaved &&
			candidate.Entry != (MembershipHash{}) && mesh.ValidateEpochKey(state.NetworkID, candidate.Number, candidate.Commitment, candidate.Key) {
			scopes = append(scopes, mesh.EpochRendezvous(state.NetworkID, candidate.Number, candidate.Key))
			if candidate.AdmissionPair != ([32]byte{}) {
				issuer := pending.Invite.Issuer
				scopes = append(scopes, mesh.MailboxRendezvous(state.NetworkID, issuer, issuer, candidate.AdmissionPair))
			}
		}
		return scopes
	}
	var scopes []mesh.RendezvousScope
	if key, err := current.membership.StoredEpochKey(current.key); err == nil {
		scopes = append(scopes, mesh.EpochRendezvous(state.NetworkID, state.Epoch.Number, key))
	} else if key := current.membershipState.EpochSecret; current.membershipState.Left && state.NeedsRotation && mesh.ValidateEpochKey(state.NetworkID, state.Epoch.Number, state.Epoch.Commitment, key) {
		return []mesh.RendezvousScope{mesh.EpochRendezvous(state.NetworkID, state.Epoch.Number, key)}
	}
	for peer, secret := range current.membershipState.MailboxPairs {
		if !state.HasMember(peer) || !state.HasMember(current.device) {
			continue
		}
		for _, receiver := range []DeviceID{current.device, peer} {
			scope := mesh.MailboxRendezvous(state.NetworkID, receiver, peer, secret)
			scope.Listen = receiver == current.device
			scopes = append(scopes, scope)
		}
	}
	if mesh.LobbyCanAdmit(state, current.device) && !current.membershipState.Left {
		for _, token := range current.membershipState.IssuedInvites {
			if invite, secret, err := mesh.InviteAdmission(token); err == nil && invite.ValidAt(now.UnixMilli()) &&
				(!current.membership.InviteSpent(invite) || current.membershipRevision != current.membershipSaved) {
				scopes = append(scopes, mesh.AdmissionRendezvous(invite, secret, ""))
			}
		}
	}
	return scopes
}

func (current *network) admissionRecoveryLocked(scope mesh.RendezvousScope) bool {
	candidate := current.membershipState.JoinCandidate
	if scope.Invite != (MembershipHash{}) || candidate == nil {
		return false
	}
	state := current.membership.State()
	if scope.Mailbox {
		issuer := current.membershipState.JoinAdmitter
		return issuer != "" && candidate.AdmissionPair != ([32]byte{}) && scope.Peer == issuer &&
			scope.Room == mesh.MailboxRendezvous(state.NetworkID, issuer, issuer, candidate.AdmissionPair).Room
	}
	return scope.Epoch == candidate.Number && scope.Room == mesh.EpochRendezvous(state.NetworkID, candidate.Number, candidate.Key).Room
}

// PendingAdmission is the local view of a live approval-bound session.
type PendingAdmission struct {
	ID     string   `json:"id"`
	Device DeviceID `json:"device"`
	SAS    string   `json:"sas"`
}

type liveAdmission struct {
	PendingAdmission
	invite   MembershipHash
	seen     time.Time
	decision int
	incoming bool
}

func (manager *Manager) PendingAdmissions(id string) ([]PendingAdmission, error) {
	current, err := manager.membershipNetwork(id)
	if err != nil {
		return nil, err
	}
	current.mu.Lock()
	defer current.mu.Unlock()
	result := make([]PendingAdmission, 0)
	now := time.Now()
	for _, item := range current.lobby.approvals {
		if item.decision == 0 && now.Sub(item.seen) <= lobbyTransferIdle {
			result = append(result, item.PendingAdmission)
		}
	}
	slices.SortFunc(result, func(left, right PendingAdmission) int {
		if left.ID < right.ID {
			return -1
		}
		if left.ID > right.ID {
			return 1
		}
		return 0
	})
	return result, nil
}

func (manager *Manager) ResolveAdmission(id, admissionID string, approve bool) error {
	current, err := manager.membershipNetwork(id)
	if err != nil {
		return err
	}
	current.mu.Lock()
	defer current.mu.Unlock()
	item := current.lobby.approvals[admissionID]
	if item == nil || !item.incoming || item.decision != 0 || time.Since(item.seen) > lobbyTransferIdle {
		return ErrMembershipNotFound
	}
	if !mesh.LobbyCanAdmit(current.membership.State(), current.device) || current.membershipState.Left {
		return ErrMembershipForbidden
	}
	item.decision = -1
	if approve {
		item.decision = 1
	}
	return nil
}

func (current *network) pairForLobbyLocked(peer DeviceID) (secret [32]byte, generated bool) {
	secret = current.membershipState.MailboxPairs[peer]
	if secret != ([32]byte{}) || current.device >= peer {
		return secret, false
	}
	rand.Read(secret[:])
	current.setPairLocked(peer, secret)
	return secret, true
}

func (current *network) setPairLocked(peer DeviceID, secret [32]byte) {
	if current.membershipState.MailboxPairs == nil {
		current.membershipState.MailboxPairs = make(map[DeviceID][32]byte)
	}
	current.membershipState.MailboxPairs[peer] = secret
}
