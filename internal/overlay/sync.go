package overlay

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"encoding/binary"
	"encoding/json"
	"time"
)

const maxMemberFrame = 2048

type memberMessage struct {
	Record Record `json:"record"`
	Time   int64  `json:"time,omitempty"`
	Proof  []byte `json:"proof,omitempty"`
}

func frameAAD(room RoomID, sender Tag) []byte {
	return append(append([]byte(domain+"membership/"), room[:]...), sender[:]...)
}

func liveProof(id Identity, tag Tag, millis int64) []byte {
	proof := append([]byte(domain+"presence/"), id.RoomID[:]...)
	return binary.BigEndian.AppendUint64(append(proof, tag[:]...), uint64(millis))
}

func memberCipher(id Identity) cipher.AEAD {
	block, err := aes.NewCipher(id.frame[:])
	if err != nil {
		panic(err)
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		panic(err)
	}
	return aead
}

func (manager *Manager) persist(current *network) {
	if manager.save == nil || current.ctx.Err() != nil {
		return
	}
	current.mu.Lock()
	revision := current.revision
	if revision == current.saved {
		current.mu.Unlock()
		return
	}
	records := current.snapshotLocked()
	current.mu.Unlock()
	if manager.save(current.id.RoomID.String(), records) == nil {
		current.mu.Lock()
		current.saved = revision
		current.mu.Unlock()
	}
}

func (manager *Manager) run(current *network) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for current.ctx.Err() == nil {
		manager.persist(current)
		current.mu.Lock()
		enabled := current.cfg.Enabled
		current.mu.Unlock()
		if manager.room != nil && enabled {
			joinCtx, cancel := context.WithTimeout(current.ctx, 5*time.Second)
			stream, err := manager.room.Join(joinCtx, current.id.RoomID)
			cancel()
			if err == nil {
				manager.syncMembers(current, stream, ticker.C)
			}
		}
		select {
		case <-current.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (manager *Manager) syncMembers(current *network, stream MemberStream, ticks <-chan time.Time) {
	ctx, cancel := context.WithCancel(current.ctx)
	defer stream.Close()
	defer cancel()
	plane, err := newRelay(ctx, manager, current, stream)
	if err != nil {
		return
	}
	defer plane.close()
	discovery := manager.startDiscovery(ctx, current, stream)
	defer discoveryPlanes.Delete(current)
	current.mu.Lock()
	current.joined = true
	current.relay = plane
	current.mu.Unlock()
	defer func() {
		current.mu.Lock()
		current.joined = false
		current.relay = nil
		current.mu.Unlock()
	}()
	aead := memberCipher(current.id)
	go plane.serve()
	go func() {
		defer cancel()
		for ctx.Err() == nil {
			frame, err := stream.Receive(ctx)
			if err != nil {
				return
			}
			if len(frame.Body) == 0 {
				continue
			}
			switch frame.Body[0] {
			case 0:
				frame.Body = frame.Body[1:]
				current.receiveMember(aead, frame, time.Now())
			case relayPacket:
				plane.packets.receive(frame)
			case punchFrame:
				plane.receivePunch(frame)
			case discoveryFrame:
				discovery.offer(frame)
			}
		}
	}()
	tag := stream.Tag()
	position := 0
	for ctx.Err() == nil {
		current.mu.Lock()
		record := current.records[current.device]
		records := current.snapshotLocked()
		var peers []Tag
		for device, live := range current.presence {
			if device != current.device && current.validPeerLocked(device, live.tag) {
				peers = append(peers, live.tag)
			}
		}
		current.mu.Unlock()
		for _, peer := range peers {
			plane.runPunch(peer)
		}
		millis := time.Now().UnixMilli()
		send := func(message memberMessage) {
			body, err := json.Marshal(message)
			if err != nil || len(body)+aead.Overhead() > maxMemberFrame {
				return
			}
			sendCtx, stop := context.WithTimeout(ctx, 150*time.Millisecond)
			defer stop()
			_ = stream.Send(sendCtx, Tag{}, aead.Seal([]byte{0}, nil, body, frameAAD(current.id.RoomID, tag)))
		}
		send(memberMessage{Record: record, Time: millis, Proof: ed25519.Sign(current.key, liveProof(current.id, tag, millis))})
		for range min(4, len(records)) {
			member := records[position%len(records)]
			position = (position + 1) % len(records)
			if member.Device != current.device {
				send(memberMessage{Record: member})
			}
		}
		manager.persist(current)
		select {
		case <-ctx.Done():
			return
		case <-ticks:
		}
	}
}

func (current *network) receiveMember(aead cipher.AEAD, frame Frame, now time.Time) {
	if frame.Sender == (Tag{}) || len(frame.Body) > maxMemberFrame {
		return
	}
	body, err := aead.Open(nil, nil, frame.Body, frameAAD(current.id.RoomID, frame.Sender))
	if err != nil {
		return
	}
	var message memberMessage
	if json.Unmarshal(body, &message) != nil || message.Record.Device == current.device || !current.id.VerifyRecord(message.Record, now) {
		return
	}
	if message.Time != 0 {
		if message.Time < now.Add(-onlineTTL).UnixMilli() || message.Time > now.Add(onlineTTL).UnixMilli() {
			return
		}
		public, _ := parseDevice(message.Record.Device)
		if !ed25519.Verify(public, liveProof(current.id, frame.Sender, message.Time), message.Proof) {
			return
		}
	}
	current.mu.Lock()
	defer current.mu.Unlock()
	if current.ctx.Err() != nil {
		return
	}
	current.mergeLocked(message.Record)
	member := current.records[message.Record.Device]
	previous := current.presence[member.Device]
	if member.Device != "" && message.Time > previous.time {
		current.presence[member.Device] = presence{tag: frame.Sender, time: message.Time, seen: now}
		if now.UnixMilli()-member.LastSeen >= 60_000 || now.Sub(previous.seen) >= onlineTTL {
			member.LastSeen = now.UnixMilli()
			current.mergeLocked(member)
		}
	}
}
