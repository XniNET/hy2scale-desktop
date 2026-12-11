package overlay

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"time"
)

const (
	lobbyPageBytes     = 128 * 1024
	lobbyDownloadBytes = 640 * 1024 * 1024
	lobbyTransferIdle  = 25 * time.Second
	lobbyIssuerGrace   = 2 * time.Second
)

type lobbyCursor struct {
	Revision MembershipHash   `json:"revision"`
	Tips     []MembershipHash `json:"tips"`
	Offset   int              `json:"offset"`
	BaseTips []MembershipHash `json:"base_tips,omitempty"`
}

type lobbyOffer struct {
	Entry      MembershipHash `json:"entry"`
	Number     uint64         `json:"number"`
	Commitment MembershipHash `json:"commitment"`
	Seal       SealedEpochKey `json:"seal"`
}

type lobbyMessage struct {
	Request   bool              `json:"request,omitempty"`
	Known     MembershipHash    `json:"known"`
	Tips      []MembershipHash  `json:"tips,omitempty"`
	BaseTips  []MembershipHash  `json:"base_tips,omitempty"`
	Admitter  DeviceID          `json:"admitter,omitempty"`
	Join      *JoinRequest      `json:"join,omitempty"`
	Complete  *MembershipHash   `json:"complete,omitempty"`
	Cursor    *lobbyCursor      `json:"cursor,omitempty"`
	Offset    int               `json:"offset,omitempty"`
	More      bool              `json:"more,omitempty"`
	Preparing bool              `json:"preparing,omitempty"`
	Offer     *lobbyOffer       `json:"offer,omitempty"`
	Ack       MembershipHash    `json:"ack"`
	Failure   bool              `json:"failure,omitempty"`
	Entries   []json.RawMessage `json:"entries,omitempty"`
}

func (message lobbyMessage) admissionResponse() bool {
	return !message.Request && (message.Preparing || message.Failure)
}

type lobbyDownload struct {
	cursor    lobbyCursor
	preparing bool
	entries   []MembershipEntry
	bytes     int
	seen      time.Time
}

type lobbyProposal struct {
	base     MembershipHash
	entry    MembershipEntry
	offer    lobbyOffer
	proof    MembershipHash
	progress int
	seen     time.Time
}

type lobbyRuntime struct {
	failure   string
	pin       DeviceID
	proposal  *lobbyProposal
	downloads map[DeviceID]*lobbyDownload
	staged    *Membership
	ack       MembershipHash
}

func lobbyCanAdmit(state MembershipState, device DeviceID) bool {
	return state.Members[device].Allows(MembershipJoin) && !state.NeedsRotation
}

func lobbyHelloProof(room RoomID, sender Tag, admitter bool) []byte {
	value := lobbyContext(room, sender, Tag{}, "hello")
	if admitter {
		return append(value, 1)
	}
	return append(value, 0)
}

func logLobbyAdmissionFailure(current *network, err error) {
	slog.Warn("membership admission delivery failed", "network", current.id.RoomID.String(), "error", err)
}

func (manager *Manager) selectLobbyAdmitter(current *network, peers map[Tag]*lobbyPeer, now time.Time) {
	current.mu.Lock()
	pending := current.membershipState.PendingJoin
	if pending == nil || current.membershipState.JoinAdmitter != "" || current.ctx.Err() != nil {
		current.mu.Unlock()
		return
	}
	if current.lobby.pin == "" {
		var first *lobbyPeer
		for _, peer := range peers {
			if !peer.admitter {
				continue
			}
			if peer.device == pending.Invite.Issuer {
				first = peer
				break
			}
			if first == nil || peer.firstSeen.Before(first.firstSeen) || peer.firstSeen.Equal(first.firstSeen) && peer.device < first.device {
				first = peer
			}
		}
		if first == nil || first.device != pending.Invite.Issuer && now.Sub(first.firstSeen) < lobbyIssuerGrace {
			current.mu.Unlock()
			return
		}
		current.lobby.pin = first.device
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

func lobbyHistory(records map[MembershipHash]MembershipEntry, tips []MembershipHash) (map[MembershipHash]MembershipEntry, bool) {
	history := make(map[MembershipHash]MembershipEntry)
	stack := slices.Clone(tips)
	for len(stack) != 0 {
		hash := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if _, seen := history[hash]; seen {
			continue
		}
		entry, exists := records[hash]
		if !exists {
			return nil, false
		}
		history[hash] = entry
		stack = append(stack, entry.Frontier...)
	}
	return history, true
}

func validLobbyTips(known MembershipHash, tips []MembershipHash) bool {
	if len(tips) == 0 {
		return known == (MembershipHash{})
	}
	return slices.IsSortedFunc(tips, compareMembershipHash) &&
		sha256.Sum256(membershipPayload("revision", tips)) == known
}

func (ledger *Membership) provesLobbyAdmission(admitter, newcomer DeviceID, invite MembershipHash) bool {
	ledger.mu.RLock()
	defer ledger.mu.RUnlock()
	if admitter == "" || invite == (MembershipHash{}) || !ledger.state.HasMember(newcomer) {
		return false
	}
	exactJoin := func(entry MembershipEntry) bool {
		return entry.Join != nil && entry.Change.Kind == MembershipJoin && entry.Change.Target == newcomer &&
			entry.Author == admitter && entry.Join.Newcomer == newcomer && entry.Join.Invite.ID() == invite
	}
	found := false
	for _, entry := range ledger.entries {
		if exactJoin(entry) {
			found = true
			break
		}
	}
	if !found {
		return false
	}
	projected := emptyMembership(ledger.state.NetworkID, ledger.state.Founder).state
	matched := false
	for _, item := range orderMembershipEntries(ledger.entries) {
		next, _, err := applyMembershipChange(projected, item.entry, false)
		if err != nil {
			continue
		}
		if projected.HasMember(newcomer) != next.HasMember(newcomer) {
			matched = exactJoin(item.entry)
		}
		next.Head = item.hash
		projected = next
	}
	return matched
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
		base.mu.RLock()
		message.Known, message.Tips = base.state.Revision, slices.Clone(base.frontier)
		base.mu.RUnlock()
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
	if proposal := current.lobby.proposal; proposal != nil && now.Sub(proposal.seen) > lobbyTransferIdle {
		current.lobby.proposal = nil
		logLobbyAdmissionFailure(current, errors.New("no progress delivering history or waiting for epoch key acknowledgement"))
	}
}

func lobbyKeyAck(key GroupKey, entry MembershipHash) MembershipHash {
	mac := hmac.New(sha256.New, key[:])
	mac.Write([]byte(membershipDomain + "lobby/admission-ack\x00"))
	mac.Write(entry[:])
	return MembershipHash(mac.Sum(nil))
}

func prepareLobbyAdmission(ledger *Membership, current *network, request JoinRequest, now time.Time) (*lobbyProposal, error) {
	ledger.mu.RLock()
	staged := &Membership{state: ledger.state, frontier: slices.Clone(ledger.frontier), entries: maps.Clone(ledger.entries)}
	ledger.mu.RUnlock()
	entry, err := staged.AppendJoin(current.key, request, now)
	if err != nil {
		return nil, err
	}
	key, err := staged.EpochKey(current.key)
	if err != nil {
		return nil, err
	}
	defer clear(key[:])
	for _, seal := range entry.Epoch.Seals {
		if seal.Recipient == request.Newcomer {
			offer := lobbyOffer{Entry: entry.Hash(), Number: entry.Epoch.Number, Commitment: entry.Epoch.Commitment, Seal: seal}
			return &lobbyProposal{base: ledger.State().Revision, entry: entry, offer: offer, proof: lobbyKeyAck(key, offer.Entry), seen: now}, nil
		}
	}
	return nil, errors.New("no epoch key sealed for newcomer")
}

func lobbyPage(ledger *Membership, request lobbyMessage, proposal *lobbyProposal) (lobbyMessage, bool, error) {
	ledger.mu.RLock()
	revision, tips, baseTips := ledger.state.Revision, slices.Clone(ledger.frontier), request.Tips
	offset := 0
	if request.Cursor != nil {
		cursor := request.Cursor
		revision, tips, offset = cursor.Revision, cursor.Tips, cursor.Offset
		baseTips = cursor.BaseTips
	}
	if proposal != nil && revision != proposal.base {
		ledger.mu.RUnlock()
		return lobbyMessage{}, false, errors.New("admission history changed during delivery")
	}
	if request.Cursor == nil && revision == request.Known && proposal == nil {
		ledger.mu.RUnlock()
		return lobbyMessage{}, false, nil
	}
	history, found := lobbyHistory(ledger.entries, tips)
	known, baseFound := lobbyHistory(ledger.entries, baseTips)
	if !baseFound {
		baseTips = nil
	}
	ledger.mu.RUnlock()
	if !found {
		return lobbyMessage{}, false, errors.New("requested history snapshot unavailable")
	}
	for hash := range known {
		delete(history, hash)
	}
	ordered := orderMembershipEntries(history)
	if offset > len(ordered) {
		return lobbyMessage{}, false, errors.New("history cursor out of range")
	}
	reply := lobbyMessage{Known: revision, Tips: tips, BaseTips: baseTips, Offset: offset, Preparing: proposal != nil}
	encoded := 0
	for _, item := range ordered[offset:] {
		record, err := json.Marshal(item.entry)
		if err != nil {
			return lobbyMessage{}, false, err
		}
		if len(reply.Entries) != 0 && encoded+len(record)+1 > lobbyPageBytes {
			break
		}
		reply.Entries = append(reply.Entries, record)
		encoded += len(record) + 1
	}
	reply.More = offset+len(reply.Entries) < len(ordered)
	if proposal != nil && !reply.More {
		reply.Offer = &proposal.offer
	}
	wire, err := json.Marshal(reply)
	if err != nil || len(wire)+256 > lobbyMaxMessage {
		return lobbyMessage{}, false, errors.New("history page exceeds transport frame budget")
	}
	return reply, len(reply.Entries) != 0 || reply.Offer != nil, nil
}

func (manager *Manager) serveLobby(current *network, peer DeviceID, message lobbyMessage, now time.Time) (lobbyMessage, bool) {
	ledger := current.membership
	state := ledger.State()
	if current.membershipRevision != current.membershipSaved ||
		!state.HasMember(current.device) && !current.membershipState.Left || len(message.Entries) != 0 || message.Offer != nil || message.Failure || message.Preparing || message.More || message.Offset != 0 {
		return lobbyMessage{}, false
	}
	if message.Cursor != nil && (message.Cursor.Offset < 1 || !validLobbyTips(message.Cursor.Revision, message.Cursor.Tips)) {
		return lobbyMessage{}, false
	}
	if message.Join != nil && (message.Admitter != current.device || message.Join.Newcomer != peer) {
		return lobbyMessage{}, false
	}
	if message.Complete != nil {
		if message.Join != nil || message.Ack != (MembershipHash{}) || !current.memberLocked(current.device) ||
			!ledger.provesLobbyAdmission(message.Admitter, peer, *message.Complete) {
			return lobbyMessage{}, false
		}
	} else if message.Join != nil && state.HasMember(peer) && (!current.memberLocked(current.device) ||
		!ledger.provesLobbyAdmission(message.Admitter, peer, message.Join.Invite.ID())) {
		return lobbyMessage{}, false
	}
	var proposal *lobbyProposal
	if message.Complete == nil && !state.HasMember(peer) {
		if message.Join == nil || !lobbyCanAdmit(state, current.device) || message.Join.Verify() != nil {
			return lobbyMessage{}, false
		}
		proposal = current.lobby.proposal
		if proposal != nil && (proposal.entry.Join.Newcomer != peer || proposal.entry.Join.Invite.ID() != message.Join.Invite.ID()) && proposal.base == state.Revision {
			return lobbyMessage{}, false
		}
		if proposal == nil || proposal.base != state.Revision {
			current.lobby.proposal = nil
			if message.Cursor != nil || message.Ack != (MembershipHash{}) {
				return lobbyMessage{Failure: true}, true
			}
			var err error
			proposal, err = prepareLobbyAdmission(ledger, current, *message.Join, now)
			if err != nil {
				logLobbyAdmissionFailure(current, err)
				return lobbyMessage{Failure: true}, true
			}
			current.lobby.proposal = proposal
		}
		if message.Ack != (MembershipHash{}) {
			if !hmac.Equal(message.Ack[:], proposal.proof[:]) || !message.Join.Invite.validAt(now.UnixMilli()) {
				return lobbyMessage{Failure: true}, true
			}
			if err := ledger.Merge([]MembershipEntry{proposal.entry}); err != nil {
				logLobbyAdmissionFailure(current, err)
				current.lobby.proposal = nil
				return lobbyMessage{Failure: true}, true
			}
			current.lobby.proposal = nil
			manager.refreshMembershipLocked(current)
			return lobbyMessage{}, false
		}
	}
	reply, ready, err := lobbyPage(ledger, message, proposal)
	if err != nil {
		if proposal != nil {
			logLobbyAdmissionFailure(current, err)
			return lobbyMessage{Failure: true}, true
		}
		return lobbyMessage{}, false
	}
	if proposal != nil && reply.Offset+len(reply.Entries) > proposal.progress {
		proposal.progress, proposal.seen = reply.Offset+len(reply.Entries), now
	}
	return reply, ready
}

func (manager *Manager) handleLobby(current *network, peer DeviceID, message lobbyMessage) (lobbyMessage, bool) {
	manager.rangeTxnMu.Lock()
	defer manager.rangeTxnMu.Unlock()
	current.mu.Lock()
	defer current.mu.Unlock()
	if current.ctx.Err() != nil || !current.lobbyEnabledLocked() || !validLobbyTips(message.Known, message.Tips) {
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
		if json.Unmarshal(encoded, &entry) != nil || !membershipEntryShape(entry) {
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
	base.mu.RLock()
	combined := maps.Clone(base.entries)
	base.mu.RUnlock()
	for _, entry := range download.entries {
		combined[entry.Hash()] = entry
	}
	history, complete := lobbyHistory(combined, message.Tips)
	if !complete {
		return lobbyMessage{}, false
	}
	for _, entry := range download.entries {
		if _, exists := history[entry.Hash()]; !exists {
			return lobbyMessage{}, false
		}
	}
	remote, err := ReplayMembership(state.NetworkID, state.Founder, slices.Collect(maps.Values(history)))
	if err != nil {
		return lobbyMessage{}, false
	}
	remoteState := remote.State()
	if remoteState.Revision != message.Known || !state.HasMember(peer) && !remoteState.HasMember(peer) {
		return lobbyMessage{}, false
	}
	if offer := message.Offer; offer != nil {
		if !lobbyCanAdmit(remoteState, peer) || !lobbyCanAdmit(remoteState, pending.Invite.Issuer) || offer.Seal.Recipient != current.device ||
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
		current.lobby.staged, current.lobby.ack = remote, lobbyKeyAck(key, offer.Entry)
		clear(key[:])
		current.lobby.failure = ""
		return current.lobbyRequestLocked(peer)
	}
	if pending != nil && (!remoteState.HasMember(peer) || !remote.provesLobbyAdmission(admitter, current.device, pending.Invite.ID())) {
		return lobbyMessage{}, false
	}
	if !state.HasMember(current.device) && !current.membershipState.Left && !remoteState.HasMember(current.device) {
		return lobbyMessage{}, false
	}
	entries := download.entries
	if pending != nil {
		ledger := current.membership
		ledger.mu.RLock()
		entries = make([]MembershipEntry, 0, len(history))
		for hash, entry := range history {
			if _, known := ledger.entries[hash]; !known {
				entries = append(entries, entry)
			}
		}
		var merged *Membership
		if len(ledger.entries) != 0 {
			merged = &Membership{state: ledger.state, entries: maps.Clone(ledger.entries)}
		}
		ledger.mu.RUnlock()
		if merged != nil {
			if err := merged.Merge(entries); err != nil || !merged.State().HasMember(peer) || !merged.provesLobbyAdmission(admitter, current.device, pending.Invite.ID()) {
				return lobbyMessage{}, false
			}
		}
	}
	if err := current.membership.Merge(entries); err != nil {
		return lobbyMessage{}, false
	}
	merged := current.membership.State()
	if state.Revision != merged.Revision {
		current.lobby.staged, current.lobby.ack, current.lobby.failure = nil, MembershipHash{}, ""
		manager.refreshMembershipLocked(current)
	}
	return lobbyMessage{}, false
}
