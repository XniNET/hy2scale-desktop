package mesh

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

type LobbyCursor struct {
	Revision MembershipHash   `json:"revision"`
	Tips     []MembershipHash `json:"tips"`
	Offset   int              `json:"offset"`
	BaseTips []MembershipHash `json:"base_tips,omitempty"`
}

type LobbyOffer struct {
	Entry      MembershipHash `json:"entry"`
	Number     uint64         `json:"number"`
	Commitment MembershipHash `json:"commitment"`
	Seal       SealedEpochKey `json:"seal"`
}

type LobbyMessage struct {
	Request   bool              `json:"request,omitempty"`
	Known     MembershipHash    `json:"known"`
	Tips      []MembershipHash  `json:"tips,omitempty"`
	BaseTips  []MembershipHash  `json:"base_tips,omitempty"`
	Admitter  DeviceID          `json:"admitter,omitempty"`
	Join      *JoinRequest      `json:"join,omitempty"`
	Complete  *MembershipHash   `json:"complete,omitempty"`
	Cursor    *LobbyCursor      `json:"cursor,omitempty"`
	Offset    int               `json:"offset,omitempty"`
	More      bool              `json:"more,omitempty"`
	Preparing bool              `json:"preparing,omitempty"`
	Offer     *LobbyOffer       `json:"offer,omitempty"`
	Ack       MembershipHash    `json:"ack"`
	Failure   bool              `json:"failure,omitempty"`
	Entries   []json.RawMessage `json:"entries,omitempty"`
}

func (message LobbyMessage) admissionResponse() bool {
	return !message.Request && (message.Preparing || message.Failure)
}

func lobbyHelloProof(room RoomID, sender Tag, admitter bool) []byte {
	value := lobbyContext(room, sender, Tag{}, "hello")
	if admitter {
		return append(value, 1)
	}
	return append(value, 0)
}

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

type LobbyPeer struct {
	Device    DeviceID
	Admitter  bool
	FirstSeen time.Time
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

func sealLobby(room RoomID, from, to Tag, peer DeviceID, key ed25519.PrivateKey, message LobbyMessage) ([]byte, error) {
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

func openLobby(room RoomID, from, to Tag, peer DeviceID, key ed25519.PrivateKey, ciphertext []byte) (LobbyMessage, bool) {
	converted, err := Ed25519ToX25519Private(key)
	if err != nil {
		return LobbyMessage{}, false
	}
	recipient, err := hpke.NewDHKEMPrivateKey(converted)
	if err != nil {
		return LobbyMessage{}, false
	}
	plain, err := hpke.Open(recipient, hpke.HKDFSHA256(), hpke.AES256GCM(), lobbyContext(room, from, to, "seal"), ciphertext)
	if err != nil || len(plain) < ed25519.SignatureSize {
		return LobbyMessage{}, false
	}
	payload := plain[ed25519.SignatureSize:]
	public, ok := parseDevice(peer)
	if !ok || !ed25519.Verify(public, append(lobbyContext(room, from, to, "proof"), payload...), plain[:ed25519.SignatureSize]) {
		return LobbyMessage{}, false
	}
	var message LobbyMessage
	err = json.Unmarshal(payload, &message)
	return message, err == nil
}

func sendLobby(ctx context.Context, room RoomID, stream MemberStream, to Tag, peer DeviceID, key ed25519.PrivateKey, message LobbyMessage) error {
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

// LobbyHooks connects the room protocol to membership policy and storage.
// Peer pointers are read-only and valid only during the SelectAdmitter call.
// DeliveryError may be called from a separate goroutine.
type LobbyHooks struct {
	Device         DeviceID
	PeerLimit      int
	PeerTTL        time.Duration
	Now            func() time.Time
	CanAdmit       func() bool
	SelectAdmitter func(map[Tag]*LobbyPeer, time.Time)
	Request        func(DeviceID) (LobbyMessage, bool)
	Handle         func(DeviceID, LobbyMessage) (LobbyMessage, bool)
	Expire         func(time.Time)
	RotationState  func() (MembershipState, bool)
	Rotate         func(MembershipHash, time.Time)
	DeliveryError  func(error)
}

// RunLobby exchanges membership over an already-open room stream, which it owns.
func RunLobby(ctx context.Context, stream MemberStream, room RoomID, key ed25519.PrivateKey, hooks LobbyHooks) {
	now := time.Now
	if hooks.Now != nil {
		now = hooks.Now
	}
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
		message LobbyMessage
	}
	outbox := make(chan outbound, 32)
	go func() {
		for {
			select {
			case item := <-outbox:
				if err := sendLobby(ctx, room, stream, item.tag, item.device, key, item.message); err != nil && ctx.Err() == nil && item.message.admissionResponse() {
					hooks.DeliveryError(err)
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	send := func(tag Tag, device DeviceID, message LobbyMessage) {
		select {
		case outbox <- outbound{tag, device, message}:
		default:
			if message.admissionResponse() {
				hooks.DeliveryError(ErrRoomBackpressure)
			}
		}
	}
	announce := func() {
		admitter := hooks.CanAdmit()
		hello, _ := json.Marshal(lobbyHello{Device: hooks.Device, Admitter: admitter, Proof: ed25519.Sign(key, lobbyHelloProof(room, stream.Tag(), admitter))})
		_ = stream.Send(ctx, Tag{}, append([]byte{lobbyHelloFrame}, hello...))
	}
	announce()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	peers := make(map[Tag]*LobbyPeer)
	buffered := 0
	var rotation lobbyRotationElection
	requestPeer := func(tag Tag, peer *LobbyPeer, now time.Time) {
		if now.Sub(peer.requested) < time.Second {
			return
		}
		if message, request := hooks.Request(peer.Device); request {
			peer.requested = now
			send(tag, peer.Device, message)
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			if hooks.Now != nil {
				now = hooks.Now()
			}
			announce()
			for tag, peer := range peers {
				if now.Sub(peer.seen) > hooks.PeerTTL {
					buffered -= len(peer.assembly.data)
					delete(peers, tag)
				}
			}
			hooks.SelectAdmitter(peers, now)
			for tag, peer := range peers {
				requestPeer(tag, peer, now)
			}
			hooks.Expire(now)
			rotation.reconcile(ctx, stream, room, key, hooks, peers, now)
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
				if len(frame.Body) > 512 || json.Unmarshal(frame.Body[1:], &other) != nil || other.Device == hooks.Device {
					continue
				}
				public, valid := parseDevice(other.Device)
				if !valid || !ed25519.Verify(public, lobbyHelloProof(room, frame.Sender, other.Admitter), other.Proof) {
					continue
				}
				if peer == nil {
					if len(peers) >= hooks.PeerLimit {
						continue
					}
					peer = &LobbyPeer{Device: other.Device, FirstSeen: now()}
					peers[frame.Sender] = peer
				}
				if peer.Device != other.Device {
					continue
				}
				peer.seen, peer.Admitter = now(), other.Admitter
				hooks.SelectAdmitter(peers, peer.seen)
				requestPeer(frame.Sender, peer, peer.seen)
			case lobbyRotationFrame:
				if peer != nil {
					peer.rotation.receive(room, frame.Sender, peer.Device, frame.Body[1:], now())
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
				message, valid := openLobby(room, frame.Sender, stream.Tag(), peer.Device, key, assembly.data)
				buffered -= len(assembly.data)
				*assembly = lobbyAssembly{}
				if !valid {
					continue
				}
				if reply, ready := hooks.Handle(peer.Device, message); ready {
					send(frame.Sender, peer.Device, reply)
				}
			}
		}
	}
}
