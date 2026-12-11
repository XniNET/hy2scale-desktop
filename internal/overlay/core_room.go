package overlay

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	coreroom "github.com/FrankoonG/hy2scale/core/room"
)

type RoomTarget struct {
	NodeID, Path  string
	Latency       time.Duration
	DERP, Gateway bool
}

// CoreRoom uses the client's existing authenticated gateway sessions.
type CoreRoom struct {
	Targets func() []RoomTarget
	Dial    func(context.Context, string) (net.Conn, error)
}

func (provider *CoreRoom) Join(ctx context.Context, id RoomID) (MemberStream, error) {
	targets := ChooseRoomTargets(id, provider.Targets(), nil, nil)
	if len(targets) == 0 {
		return nil, ErrUnreachable
	}
	return provider.join(ctx, id, targets[0].Path)
}

func (provider *CoreRoom) join(ctx context.Context, id RoomID, path string) (MemberStream, error) {
	wire, err := provider.Dial(ctx, path)
	if err != nil {
		return nil, err
	}
	finished := make(chan struct{})
	stop := context.AfterFunc(ctx, func() { wire.Close(); close(finished) })
	conn, _, err := coreroom.Join(wire, coreroom.ID(id))
	if !stop() {
		<-finished
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, err
	}
	return &coreRoomStream{wire: wire, conn: conn}, nil
}

// ChooseRoomTargets ranks NodeIDs independently of latency and aliases. It
// retains the current path at equal hop count to avoid resetting a live room.
func ChooseRoomTargets(id RoomID, targets []RoomTarget, pins []string, active map[string]string) []RoomTarget {
	best := make(map[string]RoomTarget)
	for _, target := range targets {
		pinned := slices.Contains(pins, target.Path)
		if target.NodeID == "" || (len(pins) == 0 && !target.Gateway && !target.DERP) || (len(pins) != 0 && !pinned) {
			continue
		}
		old, exists := best[target.NodeID]
		if !exists || betterRoomPath(target, old, active[target.NodeID]) {
			best[target.NodeID] = target
		}
	}
	result := make([]RoomTarget, 0, len(best))
	for _, target := range best {
		result = append(result, target)
	}
	slices.SortFunc(result, func(left, right RoomTarget) int {
		if order := bytes.Compare(roomRank(id, left.NodeID), roomRank(id, right.NodeID)); order != 0 {
			return order
		}
		return strings.Compare(left.NodeID, right.NodeID)
	})
	if len(pins) == 0 && len(result) > 3 {
		result = result[:3]
	}
	return result
}

func roomRank(id RoomID, nodeID string) []byte {
	sum := sha256.Sum256(append(id[:len(id):len(id)], nodeID...))
	return sum[:]
}

func betterRoomPath(left, right RoomTarget, active string) bool {
	if leftHops, rightHops := strings.Count(left.Path, "/"), strings.Count(right.Path, "/"); leftHops != rightHops {
		return leftHops < rightHops
	}
	if (left.Path == active) != (right.Path == active) {
		return left.Path == active
	}
	if (left.Latency > 0) != (right.Latency > 0) {
		return left.Latency > 0
	}
	if left.Latency != right.Latency {
		return left.Latency < right.Latency
	}
	return left.Path < right.Path
}

// RoomFailure reports only a refusal actually returned by a room endpoint.
func RoomFailure(err error) (state, reason string) {
	var refusal *coreroom.RefusedError
	if errors.As(err, &refusal) {
		switch refusal.Reason {
		case coreroom.ReasonChannelOff, coreroom.ReasonDERPOff, coreroom.ReasonFull:
			return refusal.Reason, refusal.Reason
		case coreroom.ReasonLimit:
			return "full", refusal.Reason
		case coreroom.ReasonBadRequest:
			return "room_error", refusal.Reason
		}
	}
	return "waiting_for_room", ""
}

func RoomTag(tag coreroom.Tag) (mapped Tag) {
	binary.BigEndian.PutUint64(mapped[8:], uint64(tag))
	return mapped
}

func CoreTag(tag Tag) (coreroom.Tag, bool) {
	return coreroom.Tag(binary.BigEndian.Uint64(tag[8:])), [8]byte(tag[:8]) == [8]byte{}
}

type coreRoomStream struct {
	wire   net.Conn
	conn   *coreroom.Conn
	mu     sync.Mutex
	closed bool
}

func (stream *coreRoomStream) Tag() Tag { return RoomTag(stream.conn.Tag()) }

func (stream *coreRoomStream) Send(ctx context.Context, to Tag, body []byte) error {
	tag, ok := CoreTag(to)
	if !ok {
		return ErrRoomRecipientNotFound
	}
	if len(body) > coreroom.MaxPayload {
		return ErrRoomFrameTooLarge
	}
	stream.mu.Lock()
	defer stream.mu.Unlock()
	if stream.closed {
		return ErrRoomClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	deadline := time.Now().Add(time.Second)
	if limit, ok := ctx.Deadline(); ok && limit.Before(deadline) {
		deadline = limit
	}
	stream.wire.SetWriteDeadline(deadline)
	if err := stream.conn.Send(tag, body); err != nil {
		stream.closed = true
		stream.wire.Close()
		return err
	}
	return nil
}

func (stream *coreRoomStream) Receive(ctx context.Context) (Frame, error) {
	stream.conn.SetReadDeadline(time.Now().Add(60 * time.Second))
	finished := make(chan struct{})
	stop := context.AfterFunc(ctx, func() { stream.conn.SetReadDeadline(time.Now()); close(finished) })
	defer func() {
		if !stop() {
			<-finished
		}
	}()
	for {
		event, err := stream.conn.Recv()
		if err != nil {
			return Frame{}, err
		}
		switch event.Kind {
		case coreroom.KindData:
			return Frame{Sender: RoomTag(event.From), Body: event.Payload}, nil
		case coreroom.KindLeave:
			return Frame{Sender: RoomTag(event.From), Left: true}, nil
		}
	}
}

func (stream *coreRoomStream) Close() error {
	stream.mu.Lock()
	defer stream.mu.Unlock()
	if stream.closed {
		return nil
	}
	stream.closed = true
	return stream.conn.Close()
}
