package overlay

import (
	"crypto/hmac"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

const (
	lobbyDownloadBytes = 64 * 1024 * 1024
	lobbyTransferIdle  = 25 * time.Second
)

type lobbyCursor = mesh.LobbyCursor
type lobbyOffer = mesh.LobbyOffer
type lobbyMessage = mesh.LobbyMessage

type lobbyDownload struct {
	cursor    lobbyCursor
	preparing bool
	entries   []MembershipEntry
	hashes    map[MembershipHash]struct{}
	bytes     int
	seen      time.Time
}

type lobbyProposal = mesh.LobbyProposal

type lobbyRuntime struct {
	failure         string
	proposal        *lobbyProposal
	proposalSession [32]byte
	downloads       map[[32]byte]*lobbyDownload
	staged          *Membership
	stagedSession   [32]byte
	ack             MembershipHash
	approvals       map[string]*liveAdmission
}

func logLobbyAdmissionFailure(current *network, err error) {
	slog.Warn("membership admission delivery failed", "network", current.id.RoomID.String(), "error", err)
}

func (current *network) lobbyRequestLocked(peer DeviceID, session *mesh.Session, scope mesh.RendezvousScope) (lobbyMessage, bool) {
	if !current.lobbyEnabledLocked() {
		return lobbyMessage{}, false
	}
	state := current.membership.State()
	message := lobbyMessage{Request: true}
	base := current.membership
	if pending := current.membershipState.PendingJoin; pending != nil {
		if current.lobby.failure == "join_denied" {
			return lobbyMessage{}, false
		}
		admitter := current.membershipState.JoinAdmitter
		if admitter == "" {
			return lobbyMessage{}, false
		}
		message.Admitter = admitter
		if current.admissionRecoveryLocked(scope) {
			invite := pending.Invite.ID()
			message.Complete, base = &invite, nil
		} else if peer != admitter || scope.Invite != pending.Invite.ID() {
			return lobbyMessage{}, false
		} else {
			message.Join, base = pending, nil
			if current.lobby.stagedSession == session.ID() && current.membershipRevision == current.membershipSaved {
				message.Ack, base = current.lobby.ack, current.lobby.staged
			}
			if pending.Invite.RequiresApproval && !current.observeAdmissionLocked(session, scope.Invite, false, time.Now()) {
				return lobbyMessage{}, false
			}
		}
	} else if scope.Invite != (MembershipHash{}) {
		return lobbyMessage{}, false
	} else if !state.HasMember(current.device) && !current.membershipState.Left {
		return lobbyMessage{}, false
	} else if !state.HasMember(peer) {
		base = nil
	}
	if base != nil {
		message.Known, message.Tips = base.HistoryFrontier()
	}
	message.WantKey = true
	if key, err := current.membership.EpochKey(current.key); err == nil {
		clear(key[:])
		message.WantKey = false
	}
	if state.HasMember(peer) && state.HasMember(current.device) && current.device < peer {
		if pair, generated := current.pairForLobbyLocked(peer); pair != ([32]byte{}) {
			if generated {
				current.membershipRevision++
			}
			if !generated && current.membershipRevision == current.membershipSaved {
				message.Pair = &pair
			}
		}
	}
	if download := current.lobby.downloads[session.ID()]; download != nil {
		cursor := download.cursor
		message.Cursor = &cursor
	}
	return message, true
}

func (manager *Manager) lobbyRequest(current *network, session *mesh.Session, scope mesh.RendezvousScope) (lobbyMessage, bool) {
	current.mu.Lock()
	defer current.mu.Unlock()
	message, ok := current.lobbyRequestLocked(session.Peer(), session, scope)
	if current.membershipRevision != current.membershipSaved && !current.membershipSaving {
		manager.refreshMembershipLocked(current)
	}
	return message, ok
}

func (manager *Manager) expireLobby(current *network, now time.Time) {
	current.mu.Lock()
	defer current.mu.Unlock()
	for id, download := range current.lobby.downloads {
		if now.Sub(download.seen) > lobbyTransferIdle {
			delete(current.lobby.downloads, id)
		}
	}
	if proposal := current.lobby.proposal; proposal != nil && now.Sub(proposal.Seen) > lobbyTransferIdle {
		current.lobby.proposal = nil
		logLobbyAdmissionFailure(current, errors.New("no progress delivering history or waiting for epoch key acknowledgement"))
	}
	for id, item := range current.lobby.approvals {
		if now.Sub(item.seen) > lobbyTransferIdle {
			delete(current.lobby.approvals, id)
		}
	}
}

func (current *network) observeAdmissionLocked(session *mesh.Session, invite MembershipHash, incoming bool, now time.Time) bool {
	id := session.ID()
	text := hex.EncodeToString(id[:])
	if current.lobby.approvals == nil {
		current.lobby.approvals = make(map[string]*liveAdmission)
	}
	item := current.lobby.approvals[text]
	if item == nil {
		if len(current.lobby.approvals) >= 64 {
			return false
		}
		item = &liveAdmission{PendingAdmission: PendingAdmission{ID: text, Device: session.Peer(), SAS: session.SAS()}, invite: invite, incoming: incoming}
		current.lobby.approvals[text] = item
	}
	if item.invite != invite || item.incoming != incoming {
		return false
	}
	item.seen = now
	return !incoming || item.decision == 1
}

func (manager *Manager) serveLobby(current *network, session *mesh.Session, scope mesh.RendezvousScope, message lobbyMessage, now time.Time) (lobbyMessage, bool) {
	peer := session.Peer()
	ledger := current.membership
	state := ledger.State()
	if current.membershipRevision != current.membershipSaved ||
		!state.HasMember(current.device) && !current.membershipState.Left || len(message.Entries) != 0 || message.Offer != nil || message.Failure || message.Preparing || message.More || message.Offset != 0 {
		return lobbyMessage{}, false
	}
	if message.Cursor != nil && (message.Cursor.Offset < 1 || !mesh.ValidLobbyTips(message.Cursor.Revision, message.Cursor.Tips)) {
		return lobbyMessage{}, false
	}
	if message.Join != nil && (message.Admitter != current.device || message.Join.Newcomer != peer || message.Join.Invite.ID() != scope.Invite || message.Join.Invite.Issuer != current.device) {
		return lobbyMessage{}, false
	}
	if scope.Invite != (MembershipHash{}) && message.Join == nil {
		return lobbyMessage{}, false
	}
	if message.EpochKey != nil {
		return lobbyMessage{}, false
	}
	if message.Complete != nil {
		if message.Join != nil || message.Ack != (MembershipHash{}) || !current.memberLocked(current.device) ||
			!ledger.ProvesLobbyAdmission(message.Admitter, peer, *message.Complete) {
			return lobbyMessage{}, false
		}
	} else if message.Join != nil && state.HasMember(peer) && (!current.memberLocked(current.device) ||
		!ledger.ProvesLobbyAdmission(message.Admitter, peer, message.Join.Invite.ID())) {
		return lobbyMessage{}, false
	}
	var proposal *lobbyProposal
	if message.Complete == nil && !state.HasMember(peer) {
		if message.Join == nil || !mesh.LobbyCanAdmit(state, current.device) || !message.Join.Invite.ValidAt(now.UnixMilli()) || ledger.InviteSpent(message.Join.Invite) || message.Join.Verify() != nil {
			return lobbyMessage{}, false
		}
		if message.Join.Invite.RequiresApproval && !current.observeAdmissionLocked(session, scope.Invite, true, now) {
			id := session.ID()
			if item := current.lobby.approvals[hex.EncodeToString(id[:])]; item != nil && item.decision < 0 {
				return lobbyMessage{Failure: true, Denied: true}, true
			}
			return lobbyMessage{}, false
		}
		proposal = current.lobby.proposal
		if proposal != nil && current.lobby.proposalSession != session.ID() && proposal.Base == state.Revision {
			return lobbyMessage{}, false
		}
		if proposal == nil || proposal.Base != state.Revision {
			current.lobby.proposal = nil
			if message.Cursor != nil || message.Ack != (MembershipHash{}) {
				return lobbyMessage{Failure: true}, true
			}
			var err error
			proposal, err = mesh.PrepareLobbyAdmission(ledger, current.key, *message.Join, now)
			if err != nil {
				logLobbyAdmissionFailure(current, err)
				return lobbyMessage{Failure: true}, true
			}
			rand.Read(proposal.Offer.AdmissionPair[:])
			current.lobby.proposal = proposal
			current.lobby.proposalSession = session.ID()
		}
		if message.Ack != (MembershipHash{}) {
			if !hmac.Equal(message.Ack[:], proposal.Proof[:]) || !message.Join.Invite.ValidAt(now.UnixMilli()) {
				return lobbyMessage{Failure: true}, true
			}
			if err := ledger.Merge([]MembershipEntry{proposal.Entry}); err != nil {
				logLobbyAdmissionFailure(current, err)
				current.lobby.proposal = nil
				return lobbyMessage{Failure: true}, true
			}
			if !ledger.InstallEpochKey(current.key, proposal.Offer.Number, proposal.Offer.Commitment, proposal.Offer.Key) {
				manager.refreshMembershipLocked(current)
				return lobbyMessage{Failure: true}, true
			}
			current.lobby.proposal = nil
			current.setPairLocked(peer, proposal.Offer.AdmissionPair)
			manager.refreshMembershipLocked(current)
			return lobbyMessage{}, false
		}
	}
	reply, ready, err := mesh.LobbyPage(ledger, message, proposal)
	if err != nil {
		if proposal != nil {
			logLobbyAdmissionFailure(current, err)
			return lobbyMessage{Failure: true}, true
		}
		return lobbyMessage{}, false
	}
	if proposal != nil && reply.Offset+len(reply.Entries) > proposal.Progress {
		proposal.Progress, proposal.Seen = reply.Offset+len(reply.Entries), now
	}
	if proposal == nil && state.HasMember(peer) && !state.NeedsRotation && !reply.More {
		if (message.WantKey || message.Known != state.Revision) && !current.membershipState.Left {
			if key, err := ledger.EpochKey(current.key); err == nil {
				reply.EpochKey = &mesh.LobbyOffer{Number: state.Epoch.Number, Commitment: state.Epoch.Commitment, Key: key}
				ready = true
			}
		}
		if pair := current.membershipState.MailboxPairs[peer]; pair != ([32]byte{}) && (scope.Invite != (MembershipHash{}) || current.device < peer && message.Pair == nil) {
			reply.Pair, ready = &pair, true
		}
	}
	return reply, ready
}

func (manager *Manager) handleLobby(current *network, session *mesh.Session, scope mesh.RendezvousScope, message lobbyMessage) (lobbyMessage, bool) {
	peer := session.Peer()
	sessionID := session.ID()
	manager.rangeTxnMu.Lock()
	defer manager.rangeTxnMu.Unlock()
	current.mu.Lock()
	defer current.mu.Unlock()
	if current.ctx.Err() != nil || !current.lobbyEnabledLocked() || !mesh.ValidLobbyTips(message.Known, message.Tips) {
		return lobbyMessage{}, false
	}
	now := time.Now()
	if message.Pair != nil && *message.Pair != ([32]byte{}) && peer < current.device && current.membership.State().HasMember(peer) && current.membership.State().HasMember(current.device) && current.membershipState.MailboxPairs[peer] == ([32]byte{}) {
		current.setPairLocked(peer, *message.Pair)
		manager.refreshMembershipLocked(current)
	}
	if message.Request {
		return manager.serveLobby(current, session, scope, message, now)
	}
	pending := current.membershipState.PendingJoin
	admitter := current.membershipState.JoinAdmitter
	if pending != nil && admitter == "" || (message.Preparing || message.Offer != nil || message.Failure) && (pending == nil || admitter != peer) {
		return lobbyMessage{}, false
	}
	if message.Failure && pending != nil {
		delete(current.lobby.downloads, sessionID)
		current.lobby.staged, current.lobby.ack = nil, MembershipHash{}
		current.lobby.failure = "join_delivery_failed"
		if message.Denied {
			current.lobby.failure = "join_denied"
			id := session.ID()
			delete(current.lobby.approvals, hex.EncodeToString(id[:]))
		}
		return lobbyMessage{}, false
	}
	if message.Join != nil || message.Complete != nil || message.Cursor != nil || message.Offset < 0 ||
		message.More && (len(message.Entries) == 0 || message.Offer != nil) || message.Preparing != (message.More && message.Preparing || message.Offer != nil) ||
		len(message.Entries) == 0 && message.Offer == nil && message.EpochKey == nil && message.Pair == nil {
		return lobbyMessage{}, false
	}
	state := current.membership.State()
	download := current.lobby.downloads[sessionID]
	if message.Offset == 0 && (download == nil || download.cursor.Revision != message.Known || download.preparing != message.Preparing) {
		if download == nil && len(current.lobby.downloads) >= 4 && message.More {
			return lobbyMessage{}, false
		}
		download = &lobbyDownload{cursor: lobbyCursor{Revision: message.Known, Tips: message.Tips, BaseTips: message.BaseTips}, preparing: message.Preparing, hashes: make(map[MembershipHash]struct{})}
	}
	if download == nil || download.cursor.Offset != message.Offset || download.cursor.Revision != message.Known || download.preparing != message.Preparing || !slices.Equal(download.cursor.BaseTips, message.BaseTips) {
		return lobbyMessage{}, false
	}
	retained := download.bytes
	for other, active := range current.lobby.downloads {
		if other != sessionID {
			retained += active.bytes
		}
	}
	for _, encoded := range message.Entries {
		retained += len(encoded)
		if retained > lobbyDownloadBytes {
			delete(current.lobby.downloads, sessionID)
			return lobbyMessage{}, false
		}
		var entry MembershipEntry
		if json.Unmarshal(encoded, &entry) != nil || !entry.ValidShape() || entry.NetworkID != state.NetworkID {
			delete(current.lobby.downloads, sessionID)
			return lobbyMessage{}, false
		}
		hash := entry.Hash()
		if _, duplicate := download.hashes[hash]; duplicate {
			delete(current.lobby.downloads, sessionID)
			return lobbyMessage{}, false
		}
		download.hashes[hash] = struct{}{}
		download.bytes += len(encoded)
		download.entries = append(download.entries, entry)
	}
	if message.More {
		download.cursor.Offset, download.seen = len(download.entries), now
		if current.lobby.downloads == nil {
			current.lobby.downloads = make(map[[32]byte]*lobbyDownload)
		}
		current.lobby.downloads[sessionID] = download
		return current.lobbyRequestLocked(peer, session, scope)
	}
	delete(current.lobby.downloads, sessionID)
	base := current.membership
	if pending != nil && current.lobby.staged != nil && current.lobby.stagedSession == session.ID() {
		base = current.lobby.staged
	}
	remote, valid := base.ReplayLobbyHistory(message.Tips, download.entries)
	if !valid {
		return lobbyMessage{}, false
	}
	remoteState := remote.State()
	if remoteState.Revision != message.Known || !state.HasMember(peer) && !remoteState.HasMember(peer) {
		return lobbyMessage{}, false
	}
	if offer := message.Offer; offer != nil {
		if scope.Invite != pending.Invite.ID() || !mesh.LobbyCanAdmit(remoteState, peer) || !mesh.LobbyCanAdmit(remoteState, pending.Invite.Issuer) ||
			offer.Number <= remoteState.Epoch.Number || offer.Entry == (MembershipHash{}) {
			return lobbyMessage{}, false
		}
		key := offer.Key
		if !mesh.ValidateEpochKey(state.NetworkID, offer.Number, offer.Commitment, key) {
			return lobbyMessage{}, false
		}
		current.joinOfferedSettings = &remoteState.Settings
		preflight := manager.checkRangeSettings(current, remoteState.Settings)
		manager.refreshRangeClaimLocked(current)
		if preflight != nil || current.rangeConflict != "" {
			clear(key[:])
			current.lobby.staged, current.lobby.ack = nil, MembershipHash{}
			return lobbyMessage{}, false
		}
		current.lobby.staged, current.lobby.ack = remote, mesh.LobbyKeyAck(key, offer.Entry)
		current.lobby.stagedSession = session.ID()
		if candidate := current.membershipState.JoinCandidate; candidate == nil || *candidate != *offer {
			staged := *offer
			current.membershipState.JoinCandidate = &staged
			manager.refreshMembershipLocked(current)
		}
		clear(key[:])
		current.lobby.failure = ""
		return current.lobbyRequestLocked(peer, session, scope)
	}
	if pending != nil && (!remoteState.HasMember(peer) || !remote.ProvesLobbyAdmission(admitter, current.device, pending.Invite.ID())) {
		return lobbyMessage{}, false
	}
	if pending != nil && current.admissionRecoveryLocked(scope) {
		candidate := current.membershipState.JoinCandidate
		if !remote.ProvesLobbyAdmissionEntry(admitter, current.device, pending.Invite.ID(), candidate.Entry) || remoteState.NeedsRotation ||
			(!scope.Mailbox && (remoteState.Epoch.Number != candidate.Number || remoteState.Epoch.Commitment != candidate.Commitment)) {
			return lobbyMessage{}, false
		}
	}
	if !state.HasMember(current.device) && !current.membershipState.Left && !remoteState.HasMember(current.device) {
		return lobbyMessage{}, false
	}
	if pending != nil {
		if !current.membership.MergeLobbyAdmission(remote, admitter, peer, current.device, pending.Invite.ID()) {
			return lobbyMessage{}, false
		}
	} else if err := current.membership.Merge(download.entries); err != nil {
		return lobbyMessage{}, false
	}
	merged := current.membership.State()
	changed := state.Revision != merged.Revision
	if offer := message.EpochKey; offer != nil && merged.HasMember(peer) && !merged.NeedsRotation {
		if _, err := current.membership.EpochKey(current.key); err != nil && current.membership.InstallEpochKey(current.key, offer.Number, offer.Commitment, offer.Key) {
			changed = true
		}
	}
	if pending != nil && merged.HasMember(current.device) && message.Pair != nil && *message.Pair != ([32]byte{}) {
		current.setPairLocked(peer, *message.Pair)
		changed = true
	}
	if pending != nil && merged.HasMember(current.device) && current.membershipState.JoinCandidate != nil {
		if pair := current.membershipState.JoinCandidate.AdmissionPair; pair != ([32]byte{}) {
			current.setPairLocked(admitter, pair)
		}
	}
	if changed {
		current.lobby.staged, current.lobby.ack, current.lobby.failure = nil, MembershipHash{}, ""
		manager.refreshMembershipLocked(current)
	}
	return lobbyMessage{}, false
}
