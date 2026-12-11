package overlay

import (
	"crypto/hmac"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

const (
	lobbyDownloadBytes = 640 * 1024 * 1024
	lobbyTransferIdle  = 25 * time.Second
	lobbyIssuerGrace   = 2 * time.Second
)

type lobbyCursor = mesh.LobbyCursor
type lobbyOffer = mesh.LobbyOffer
type lobbyMessage = mesh.LobbyMessage

type lobbyDownload struct {
	cursor    lobbyCursor
	preparing bool
	entries   []MembershipEntry
	bytes     int
	seen      time.Time
}

type lobbyProposal = mesh.LobbyProposal

type lobbyRuntime struct {
	failure   string
	pin       DeviceID
	proposal  *lobbyProposal
	downloads map[DeviceID]*lobbyDownload
	staged    *Membership
	ack       MembershipHash
}

func logLobbyAdmissionFailure(current *network, err error) {
	slog.Warn("membership admission delivery failed", "network", current.id.RoomID.String(), "error", err)
}

func (manager *Manager) selectLobbyAdmitter(current *network, peers map[Tag]*mesh.LobbyPeer, now time.Time) {
	current.mu.Lock()
	pending := current.membershipState.PendingJoin
	if pending == nil || current.membershipState.JoinAdmitter != "" || current.ctx.Err() != nil {
		current.mu.Unlock()
		return
	}
	if current.lobby.pin == "" {
		var first *mesh.LobbyPeer
		for _, peer := range peers {
			if !peer.Admitter {
				continue
			}
			if peer.Device == pending.Invite.Issuer {
				first = peer
				break
			}
			if first == nil || peer.FirstSeen.Before(first.FirstSeen) || peer.FirstSeen.Equal(first.FirstSeen) && peer.Device < first.Device {
				first = peer
			}
		}
		if first == nil || first.Device != pending.Invite.Issuer && now.Sub(first.FirstSeen) < lobbyIssuerGrace {
			current.mu.Unlock()
			return
		}
		current.lobby.pin = first.Device
	}
	current.mu.Unlock()
	current.membershipIO.Lock()
	defer current.membershipIO.Unlock()
	current.mu.Lock()
	if current.ctx.Err() != nil || current.membershipState.PendingJoin == nil || current.membershipState.JoinAdmitter != "" || current.membershipRevision != current.membershipSaved {
		current.mu.Unlock()
		return
	}
	state, id := current.persistentMembershipLocked(), current.id.RoomID.String()
	state.JoinAdmitter = current.lobby.pin
	current.mu.Unlock()
	err := manager.writeMembership(id, state)
	current.mu.Lock()
	defer current.mu.Unlock()
	if err != nil {
		current.lobby.failure = "join_admitter_save_failed"
		logLobbyAdmissionFailure(current, err)
		return
	}
	if current.membershipState.PendingJoin != nil {
		current.membershipState.JoinAdmitter = state.JoinAdmitter
		current.lobby.failure = ""
	}
}

func (current *network) lobbyRequestLocked(peer DeviceID) (lobbyMessage, bool) {
	if !current.lobbyEnabledLocked() {
		return lobbyMessage{}, false
	}
	state := current.membership.State()
	message := lobbyMessage{Request: true}
	base := current.membership
	if pending := current.membershipState.PendingJoin; pending != nil {
		admitter := current.membershipState.JoinAdmitter
		if admitter == "" {
			return lobbyMessage{}, false
		}
		message.Admitter = admitter
		if peer == admitter {
			message.Join, message.Ack = pending, current.lobby.ack
			base = current.lobby.staged
		} else {
			invite := pending.Invite.ID()
			message.Complete = &invite
			base = nil
		}
	} else if !state.HasMember(current.device) && !current.membershipState.Left {
		return lobbyMessage{}, false
	} else if !state.HasMember(peer) {
		base = nil
	}
	if base != nil {
		message.Known, message.Tips = base.HistoryFrontier()
	}
	if download := current.lobby.downloads[peer]; download != nil {
		cursor := download.cursor
		message.Cursor = &cursor
	}
	return message, true
}

func (manager *Manager) lobbyRequest(current *network, peer DeviceID) (lobbyMessage, bool) {
	current.mu.Lock()
	defer current.mu.Unlock()
	return current.lobbyRequestLocked(peer)
}

func (manager *Manager) expireLobby(current *network, now time.Time) {
	current.mu.Lock()
	defer current.mu.Unlock()
	for peer, download := range current.lobby.downloads {
		if now.Sub(download.seen) > lobbyTransferIdle {
			delete(current.lobby.downloads, peer)
		}
	}
	if proposal := current.lobby.proposal; proposal != nil && now.Sub(proposal.Seen) > lobbyTransferIdle {
		current.lobby.proposal = nil
		logLobbyAdmissionFailure(current, errors.New("no progress delivering history or waiting for epoch key acknowledgement"))
	}
}

func (manager *Manager) serveLobby(current *network, peer DeviceID, message lobbyMessage, now time.Time) (lobbyMessage, bool) {
	ledger := current.membership
	state := ledger.State()
	if current.membershipRevision != current.membershipSaved ||
		!state.HasMember(current.device) && !current.membershipState.Left || len(message.Entries) != 0 || message.Offer != nil || message.Failure || message.Preparing || message.More || message.Offset != 0 {
		return lobbyMessage{}, false
	}
	if message.Cursor != nil && (message.Cursor.Offset < 1 || !mesh.ValidLobbyTips(message.Cursor.Revision, message.Cursor.Tips)) {
		return lobbyMessage{}, false
	}
	if message.Join != nil && (message.Admitter != current.device || message.Join.Newcomer != peer) {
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
		if message.Join == nil || !mesh.LobbyCanAdmit(state, current.device) || message.Join.Verify() != nil {
			return lobbyMessage{}, false
		}
		proposal = current.lobby.proposal
		if proposal != nil && (proposal.Entry.Join.Newcomer != peer || proposal.Entry.Join.Invite.ID() != message.Join.Invite.ID()) && proposal.Base == state.Revision {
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
			current.lobby.proposal = proposal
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
			current.lobby.proposal = nil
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
	return reply, ready
}

func (manager *Manager) handleLobby(current *network, peer DeviceID, message lobbyMessage) (lobbyMessage, bool) {
	manager.rangeTxnMu.Lock()
	defer manager.rangeTxnMu.Unlock()
	current.mu.Lock()
	defer current.mu.Unlock()
	if current.ctx.Err() != nil || !current.lobbyEnabledLocked() || !mesh.ValidLobbyTips(message.Known, message.Tips) {
		return lobbyMessage{}, false
	}
	now := time.Now()
	if message.Request {
		return manager.serveLobby(current, peer, message, now)
	}
	pending := current.membershipState.PendingJoin
	admitter := current.membershipState.JoinAdmitter
	if pending != nil && admitter == "" || (message.Preparing || message.Offer != nil || message.Failure) && (pending == nil || admitter != peer) {
		return lobbyMessage{}, false
	}
	if message.Failure && pending != nil {
		delete(current.lobby.downloads, peer)
		current.lobby.staged, current.lobby.ack = nil, MembershipHash{}
		current.lobby.failure = "join_delivery_failed"
		return lobbyMessage{}, false
	}
	if message.Join != nil || message.Complete != nil || message.Cursor != nil || message.Offset < 0 ||
		message.More && (len(message.Entries) == 0 || message.Offer != nil) || message.Preparing != (message.More && message.Preparing || message.Offer != nil) ||
		len(message.Entries) == 0 && message.Offer == nil {
		return lobbyMessage{}, false
	}
	state := current.membership.State()
	download := current.lobby.downloads[peer]
	if message.Offset == 0 && (download == nil || download.cursor.Revision != message.Known || download.preparing != message.Preparing) {
		if download == nil && len(current.lobby.downloads) >= 4 && message.More {
			return lobbyMessage{}, false
		}
		download = &lobbyDownload{cursor: lobbyCursor{Revision: message.Known, Tips: message.Tips, BaseTips: message.BaseTips}, preparing: message.Preparing}
	}
	if download == nil || download.cursor.Offset != message.Offset || download.cursor.Revision != message.Known || download.preparing != message.Preparing || !slices.Equal(download.cursor.BaseTips, message.BaseTips) {
		return lobbyMessage{}, false
	}
	for _, encoded := range message.Entries {
		var entry MembershipEntry
		if json.Unmarshal(encoded, &entry) != nil || !entry.ValidShape() {
			delete(current.lobby.downloads, peer)
			return lobbyMessage{}, false
		}
		download.bytes += len(encoded)
		if download.bytes > lobbyDownloadBytes {
			delete(current.lobby.downloads, peer)
			return lobbyMessage{}, false
		}
		download.entries = append(download.entries, entry)
	}
	if message.More {
		download.cursor.Offset, download.seen = len(download.entries), now
		if current.lobby.downloads == nil {
			current.lobby.downloads = make(map[DeviceID]*lobbyDownload)
		}
		current.lobby.downloads[peer] = download
		return current.lobbyRequestLocked(peer)
	}
	delete(current.lobby.downloads, peer)
	base := current.membership
	if current.lobby.staged != nil {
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
		if !mesh.LobbyCanAdmit(remoteState, peer) || !mesh.LobbyCanAdmit(remoteState, pending.Invite.Issuer) || offer.Seal.Recipient != current.device ||
			offer.Number <= remoteState.Epoch.Number || offer.Entry == (MembershipHash{}) {
			return lobbyMessage{}, false
		}
		key, err := OpenEpochKey(state.NetworkID, offer.Number, offer.Commitment, offer.Seal, current.key)
		if err != nil {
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
		clear(key[:])
		current.lobby.failure = ""
		return current.lobbyRequestLocked(peer)
	}
	if pending != nil && (!remoteState.HasMember(peer) || !remote.ProvesLobbyAdmission(admitter, current.device, pending.Invite.ID())) {
		return lobbyMessage{}, false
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
	if state.Revision != merged.Revision {
		current.lobby.staged, current.lobby.ack, current.lobby.failure = nil, MembershipHash{}, ""
		manager.refreshMembershipLocked(current)
	}
	return lobbyMessage{}, false
}
