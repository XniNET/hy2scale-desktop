package overlay

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"net"
	"net/netip"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

type NetworkView struct {
	ID         string       `json:"id"`
	Name       string       `json:"name"`
	Enabled    bool         `json:"enabled"`
	AllowExit  bool         `json:"allow_exit"`
	AllowRelay bool         `json:"allow_relay"`
	Exit       *ExitConfig  `json:"exit"`
	State      string       `json:"state"`
	Reason     string       `json:"reason,omitempty"`
	DERP       []string     `json:"derp"`
	Device     DeviceID     `json:"device"`
	IPv4       netip.Addr   `json:"ipv4"`
	IPv6       netip.Addr   `json:"ipv6"`
	IPv4Prefix netip.Prefix `json:"ipv4_prefix"`
	IPv6Prefix netip.Prefix `json:"ipv6_prefix"`
	Members    []MemberView `json:"members"`
}

type MemberView struct {
	Device     DeviceID   `json:"device"`
	Name       string     `json:"name"`
	IPv4       netip.Addr `json:"ipv4"`
	IPv6       netip.Addr `json:"ipv6"`
	AllowExit  bool       `json:"allow_exit"`
	AllowRelay bool       `json:"allow_relay"`
	Online     bool       `json:"online"`
	Path       string     `json:"path"`
	LatencyMS  *int64     `json:"latency_ms"`
	LastSeen   *time.Time `json:"last_seen"`
}

type Manager struct {
	inboundMu         sync.RWMutex
	inbound           InboundDial
	listenUDP         func() (net.PacketConn, error)
	mu                sync.Mutex
	room              Room
	save              func(string, []Record) error
	networks          map[RoomID]*network
	derived           map[string]Identity
	closed            bool
	discoveryReceiver DiscoveryReceiver
}

type network struct {
	mu         sync.Mutex
	id         Identity
	key        ed25519.PrivateKey
	device     DeviceID
	cfg        NetworkConfig
	cancel     context.CancelFunc
	ctx        context.Context
	exitCtx    context.Context
	stopExit   context.CancelFunc
	relayCtx   context.Context
	stopRelay  context.CancelFunc
	rooms      map[string]*relay
	roomState  string
	roomReason string
	clock      Stamp
	records    map[DeviceID]Record
	announced  map[DeviceID]roomAnnouncement
	revision   uint64
	saved      uint64
}

type presence struct {
	tag  Tag
	time int64
	seen time.Time
}

const onlineTTL = 6 * time.Second

func NewManager(room Room, saveMembers func(string, []Record) error) *Manager {
	return &Manager{room: room, save: saveMembers, networks: make(map[RoomID]*network)}
}

func (manager *Manager) SetDirectPacketListener(listen func() (net.PacketConn, error)) {
	manager.inboundMu.Lock()
	defer manager.inboundMu.Unlock()
	manager.listenUDP = listen
}

func (manager *Manager) directPacketListener() func() (net.PacketConn, error) {
	manager.inboundMu.RLock()
	defer manager.inboundMu.RUnlock()
	return manager.listenUDP
}

func (manager *Manager) Apply(cfg Config) error {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	if manager.closed {
		return errors.New("overlay manager is closed")
	}
	derived, err := validateConfig(cfg, manager.derived)
	if err != nil {
		return err
	}
	cfg = cfg.Clone()
	var key ed25519.PrivateKey
	var device DeviceID
	if len(cfg.Networks) != 0 {
		key, _ = deviceKey(cfg.DeviceSeed)
		device = hex.EncodeToString(key.Public().(ed25519.PublicKey))
	}
	name := cfg.DeviceName
	if name == "" && device != "" {
		host, _ := os.Hostname()
		name, _, _ = strings.Cut(strings.ToLower(host), ".")
		if !ValidateName(name) {
			name = "device-" + device[:8]
		}
	}
	now := time.Now()
	next := make(map[RoomID]*network, len(cfg.Networks))
	for _, config := range cfg.Networks {
		id := derived[config.Code]
		current := manager.networks[id.RoomID]
		start := current == nil || current.device != device || current.cfg.Enabled != config.Enabled
		if start {
			ctx, cancel := context.WithCancel(context.Background())
			replacement := &network{id: id, key: key, device: device, ctx: ctx, cancel: cancel,
				records: make(map[DeviceID]Record), rooms: make(map[string]*relay), announced: make(map[DeviceID]roomAnnouncement)}
			if current != nil {
				current.cancel()
				current.mu.Lock()
				if current.device == device {
					for device, record := range current.records {
						replacement.records[device] = record
					}
					replacement.clock = current.clock
					replacement.revision, replacement.saved = current.revision, current.saved
				}
				current.mu.Unlock()
			}
			current = replacement
		}
		current.mu.Lock()
		for _, record := range config.Members {
			if id.VerifyRecord(record, now) {
				current.mergeLocked(record)
			}
		}
		if config.Enabled && config.AllowExit {
			if current.exitCtx == nil {
				current.exitCtx, current.stopExit = context.WithCancel(current.ctx)
			}
		} else if current.exitCtx != nil {
			current.stopExit()
			current.exitCtx, current.stopExit = nil, nil
		}
		if config.Enabled && config.AllowRelay {
			if current.relayCtx == nil {
				current.relayCtx, current.stopRelay = context.WithCancel(current.ctx)
			}
		} else if current.relayCtx != nil {
			current.stopRelay()
			current.relayCtx, current.stopRelay = nil, nil
		}
		current.cfg = config
		current.cfg.Code, current.cfg.Members = "", nil
		current.clock = current.clock.Tick(now, Stamp{})
		current.mergeLocked(id.selfRecord(key, current.records[device], name, config.AllowExit, config.AllowRelay, current.clock))
		current.mu.Unlock()
		next[id.RoomID] = current
		if start {
			go manager.runRooms(current)
		}
	}
	for id, current := range manager.networks {
		if next[id] == nil {
			current.cancel()
		}
	}
	manager.networks, manager.derived = next, derived
	return nil
}

func (current *network) mergeLocked(record Record) {
	before := current.records[record.Device]
	limit := maxMembers
	if current.records[current.device].Device == "" && record.Device != current.device {
		limit--
	}
	if before.Device == "" && len(current.records) >= limit {
		return
	}
	merged := MergeRecord(before, record)
	if merged != before {
		current.records[record.Device] = merged
		current.revision++
	}
	for _, field := range []Field{record.Name, record.IPv4, record.Exit, record.Relay} {
		if current.clock.Compare(field.Stamp) < 0 {
			current.clock = field.Stamp
		}
	}
}

func (current *network) snapshotLocked() []Record {
	records := make([]Record, 0, len(current.records))
	for _, record := range current.records {
		records = append(records, record)
	}
	slices.SortFunc(records, func(left, right Record) int { return cmp.Compare(left.Device, right.Device) })
	return records
}

func (manager *Manager) List() []NetworkView {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	views := make([]NetworkView, 0, len(manager.networks))
	for _, current := range manager.networks {
		current.mu.Lock()
		config := current.cfg
		view := NetworkView{ID: current.id.RoomID.String(), Name: config.Name, Enabled: config.Enabled, AllowExit: config.AllowExit, AllowRelay: config.AllowRelay,
			Exit: config.Exit, Device: current.device, IPv4Prefix: current.id.IPv4, IPv6Prefix: current.id.IPv6, State: "off", Members: []MemberView{}, DERP: append([]string{}, config.DERP...)}
		if config.Exit != nil {
			exit := *config.Exit
			exit.Prefixes = slices.Clone(exit.Prefixes)
			view.Exit = &exit
		}
		if config.Enabled {
			view.State = "waiting_for_room"
			if current.roomState != "" {
				view.State, view.Reason = current.roomState, current.roomReason
			}
		}
		records := current.snapshotLocked()
		addresses := current.id.AllocateIPv4(records)
		view.IPv4, view.IPv6 = addresses[current.device], current.id.DeviceIPv6(current.device)
		for _, record := range records {
			plane, live := current.peerLocked(record.Device, "")
			member := MemberView{Device: record.Device, Name: record.Name.Value, IPv4: addresses[record.Device],
				IPv6: current.id.DeviceIPv6(record.Device), AllowExit: record.Exit.Value == "true", AllowRelay: record.Relay.Value == "true", Path: "offline"}
			if latest := max(record.LastSeen, live.seen.UnixMilli()); latest > 0 {
				seen := time.UnixMilli(latest).UTC()
				member.LastSeen = &seen
			}
			if record.Device == current.device {
				member.Online, member.Path = config.Enabled, "local"
			} else if plane != nil {
				member.Online, member.Path = true, "relayed"
				view.State, view.Reason = "online", ""
				if path, _, latency := plane.packets.direct(live.tag); path != nil {
					ms := latency.Milliseconds()
					member.Path, member.LatencyMS = "direct", &ms
				}
			}
			view.Members = append(view.Members, member)
		}
		current.mu.Unlock()
		views = append(views, view)
	}
	slices.SortFunc(views, func(left, right NetworkView) int { return cmp.Compare(left.Name, right.Name) })
	return views
}

func (current *network) peerLocked(device DeviceID, nodeID string) (*relay, presence) {
	return current.routePeerLocked([]DeviceID{device}, nodeID)
}

func (current *network) routePeerLocked(devices []DeviceID, nodeID string) (*relay, presence) {
	if !current.cfg.Enabled || current.ctx.Err() != nil {
		return nil, presence{}
	}
	var best *relay
	var live presence
	var bestDirect bool
	for id, plane := range current.rooms {
		if nodeID != "" && id != nodeID {
			continue
		}
		if slices.ContainsFunc(devices, func(device DeviceID) bool { return !plane.validPeerLocked(device, plane.presence[device].tag) }) {
			continue
		}
		presence := plane.presence[devices[0]]
		direct, _, _ := plane.packets.direct(presence.tag)
		if best == nil || (direct != nil && !bestDirect) || ((direct != nil) == bestDirect && id < best.roomID) {
			best, live, bestDirect = plane, presence, direct != nil
		}
	}
	return best, live
}

func (manager *Manager) Close() {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	manager.closed = true
	manager.discoveryReceiver = nil
	for _, current := range manager.networks {
		current.cancel()
	}
	manager.networks, manager.derived = nil, nil
}
