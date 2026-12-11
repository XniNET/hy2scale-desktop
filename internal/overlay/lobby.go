package overlay

import (
	"context"
	"crypto/ed25519"
	"crypto/hpke"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"time"
)

const (
	lobbyHelloFrame  = 1
	lobbyDataFrame   = 2
	lobbyChunk       = 12 * 1024
	lobbyHeader      = 21
	lobbyMaxMessage  = 2 * 1024 * 1024
	lobbyMaxBuffered = 2 * lobbyMaxMessage
)

type lobbyHello struct {
	Device   DeviceID `json:"device"`
	Admitter bool     `json:"admitter,omitempty"`
	Proof    []byte   `json:"proof"`
}

type lobbyAssembly struct {
	id    [16]byte
	total int
	next  int
	data  []byte
}

type lobbyPeer struct {
	device    DeviceID
	admitter  bool
	firstSeen time.Time
	seen      time.Time
	requested time.Time
	rotation  lobbyRotationOffer
	assembly  lobbyAssembly
}

func lobbyContext(room RoomID, sender, recipient Tag, label string) []byte {
	value := append([]byte(membershipDomain+"lobby/"+label+"\x00"), room[:]...)
	value = append(value, sender[:]...)
	return append(value, recipient[:]...)
}

func sealLobby(room RoomID, from, to Tag, peer DeviceID, key ed25519.PrivateKey, message lobbyMessage) ([]byte, error) {
	public, _ := parseDevice(peer)
	converted, err := Ed25519ToX25519Public(public)
	if err != nil {
		return nil, err
	}
	recipient, err := hpke.NewDHKEMPublicKey(converted)
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	proof := ed25519.Sign(key, append(lobbyContext(room, from, to, "proof"), payload...))
	return hpke.Seal(recipient, hpke.HKDFSHA256(), hpke.AES256GCM(), lobbyContext(room, from, to, "seal"), append(proof, payload...))
}

func openLobby(room RoomID, from, to Tag, peer DeviceID, key ed25519.PrivateKey, ciphertext []byte) (lobbyMessage, bool) {
	converted, err := Ed25519ToX25519Private(key)
	if err != nil {
		return lobbyMessage{}, false
	}
	recipient, err := hpke.NewDHKEMPrivateKey(converted)
	if err != nil {
		return lobbyMessage{}, false
	}
	plain, err := hpke.Open(recipient, hpke.HKDFSHA256(), hpke.AES256GCM(), lobbyContext(room, from, to, "seal"), ciphertext)
	if err != nil || len(plain) < ed25519.SignatureSize {
		return lobbyMessage{}, false
	}
	payload := plain[ed25519.SignatureSize:]
	public, ok := parseDevice(peer)
	if !ok || !ed25519.Verify(public, append(lobbyContext(room, from, to, "proof"), payload...), plain[:ed25519.SignatureSize]) {
		return lobbyMessage{}, false
	}
	var message lobbyMessage
	err = json.Unmarshal(payload, &message)
	return message, err == nil
}

func sendLobby(ctx context.Context, room RoomID, stream MemberStream, to Tag, peer DeviceID, key ed25519.PrivateKey, message lobbyMessage) error {
	ciphertext, err := sealLobby(room, stream.Tag(), to, peer, key, message)
	if err != nil {
		return err
	}
	if len(ciphertext) > lobbyMaxMessage {
		return errors.New("membership lobby message exceeds transport limit")
	}
	var id [16]byte
	rand.Read(id[:])
	for offset := 0; offset < len(ciphertext); offset += lobbyChunk {
		frame := make([]byte, lobbyHeader, lobbyHeader+lobbyChunk)
		frame[0] = lobbyDataFrame
		copy(frame[1:17], id[:])
		binary.BigEndian.PutUint16(frame[17:19], uint16(offset/lobbyChunk))
		binary.BigEndian.PutUint16(frame[19:21], uint16((len(ciphertext)+lobbyChunk-1)/lobbyChunk))
		frame = append(frame, ciphertext[offset:min(offset+lobbyChunk, len(ciphertext))]...)
		for attempts := 0; ; attempts++ {
			err := stream.Send(ctx, to, frame)
			if err == nil {
				break
			}
			if err != ErrRoomBackpressure || attempts >= 8 {
				return err
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(15 * time.Millisecond):
			}
		}
	}
	return nil
}

func (manager *Manager) syncLobby(ctx context.Context, current *network, stream MemberStream, room RoomID) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer stream.Close()
	frames := make(chan Frame)
	go func() {
		defer close(frames)
		for {
			frame, err := stream.Receive(ctx)
			if err != nil {
				return
			}
			select {
			case frames <- frame:
			case <-ctx.Done():
				return
			}
		}
	}()
	type outbound struct {
		tag     Tag
		device  DeviceID
		message lobbyMessage
	}
	outbox := make(chan outbound, 32)
	go func() {
		for {
			select {
			case item := <-outbox:
				if err := sendLobby(ctx, room, stream, item.tag, item.device, current.key, item.message); err != nil && ctx.Err() == nil && item.message.admissionResponse() {
					logLobbyAdmissionFailure(current, err)
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	send := func(tag Tag, device DeviceID, message lobbyMessage) {
		select {
		case outbox <- outbound{tag, device, message}:
		default:
			if message.admissionResponse() {
				logLobbyAdmissionFailure(current, ErrRoomBackpressure)
			}
		}
	}
	announce := func() {
		current.mu.Lock()
		admitter := current.membershipRevision == current.membershipSaved &&
			lobbyCanAdmit(current.membership.State(), current.device)
		current.mu.Unlock()
		hello, _ := json.Marshal(lobbyHello{Device: current.device, Admitter: admitter, Proof: ed25519.Sign(current.key, lobbyHelloProof(room, stream.Tag(), admitter))})
		_ = stream.Send(ctx, Tag{}, append([]byte{lobbyHelloFrame}, hello...))
	}
	announce()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	peers := make(map[Tag]*lobbyPeer)
	buffered := 0
	var rotation lobbyRotationElection
	requestPeer := func(tag Tag, peer *lobbyPeer, now time.Time) {
		if now.Sub(peer.requested) < time.Second {
			return
		}
		if message, request := manager.lobbyRequest(current, peer.device); request {
			peer.requested = now
			send(tag, peer.device, message)
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			announce()
			for tag, peer := range peers {
				if now.Sub(peer.seen) > onlineTTL {
					buffered -= len(peer.assembly.data)
					delete(peers, tag)
				}
			}
			manager.selectLobbyAdmitter(current, peers, now)
			for tag, peer := range peers {
				requestPeer(tag, peer, now)
			}
			manager.expireLobby(current, now)
			manager.reconcileLobby(ctx, current, room, stream, peers, &rotation, now)
		case frame, ok := <-frames:
			if !ok {
				return
			}
			if frame.Left {
				if peer := peers[frame.Sender]; peer != nil {
					buffered -= len(peer.assembly.data)
					delete(peers, frame.Sender)
				}
				continue
			}
			if len(frame.Body) == 0 || frame.Sender == (Tag{}) || frame.Sender == stream.Tag() {
				continue
			}
			peer := peers[frame.Sender]
			switch frame.Body[0] {
			case lobbyHelloFrame:
				var other lobbyHello
				if len(frame.Body) > 512 || json.Unmarshal(frame.Body[1:], &other) != nil || other.Device == current.device {
					continue
				}
				public, valid := parseDevice(other.Device)
				if !valid || !ed25519.Verify(public, lobbyHelloProof(room, frame.Sender, other.Admitter), other.Proof) {
					continue
				}
				if peer == nil {
					if len(peers) >= maxMembers {
						continue
					}
					peer = &lobbyPeer{device: other.Device, firstSeen: time.Now()}
					peers[frame.Sender] = peer
				}
				if peer.device != other.Device {
					continue
				}
				peer.seen, peer.admitter = time.Now(), other.Admitter
				manager.selectLobbyAdmitter(current, peers, peer.seen)
				requestPeer(frame.Sender, peer, peer.seen)
			case lobbyRotationFrame:
				if peer != nil {
					peer.rotation.receive(room, frame.Sender, peer.device, frame.Body[1:], time.Now())
				}
			case lobbyDataFrame:
				if peer == nil || len(frame.Body) <= lobbyHeader || len(frame.Body) > lobbyHeader+lobbyChunk {
					continue
				}
				id := [16]byte(frame.Body[1:17])
				index := int(binary.BigEndian.Uint16(frame.Body[17:19]))
				total := int(binary.BigEndian.Uint16(frame.Body[19:21]))
				if total < 1 || index >= total || total > (lobbyMaxMessage+lobbyChunk-1)/lobbyChunk {
					continue
				}
				assembly := &peer.assembly
				if index == 0 {
					buffered -= len(assembly.data)
					*assembly = lobbyAssembly{id: id, total: total}
				}
				if assembly.id != id || assembly.total != total || assembly.next != index || buffered+len(frame.Body)-lobbyHeader > lobbyMaxBuffered {
					continue
				}
				assembly.data = append(assembly.data, frame.Body[lobbyHeader:]...)
				buffered += len(frame.Body) - lobbyHeader
				assembly.next++
				if assembly.next != total {
					continue
				}
				message, valid := openLobby(room, frame.Sender, stream.Tag(), peer.device, current.key, assembly.data)
				buffered -= len(assembly.data)
				*assembly = lobbyAssembly{}
				if !valid {
					continue
				}
				if reply, ready := manager.handleLobby(current, peer.device, message); ready {
					send(frame.Sender, peer.device, reply)
				}
			}
		}
	}
}
