package overlay

import (
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxDERPPaths    = 16
	maxDERPHops     = 10
	maxDERPHopBytes = 63
)

type Config struct {
	DeviceSeed string          `yaml:"device_seed,omitempty" json:"-"`
	DeviceName string          `yaml:"device_name,omitempty" json:"-"`
	Networks   []NetworkConfig `yaml:"networks,omitempty" json:"-"`
}

type NetworkConfig struct {
	Code       string           `yaml:"code,omitempty" json:"-"`
	NetworkID  string           `yaml:"network_id" json:"-"`
	Membership MembershipConfig `yaml:"membership" json:"-"`
	Name       string           `yaml:"name" json:"name"`
	Enabled    bool             `yaml:"enabled" json:"enabled"`
	AllowExit  bool             `yaml:"allow_exit,omitempty" json:"allow_exit"`
	AllowRelay bool             `yaml:"allow_relay,omitempty" json:"allow_relay"`
	DERP       []string         `yaml:"derp,omitempty" json:"derp"`
	Exit       *ExitConfig      `yaml:"exit,omitempty" json:"exit"`
	Members    []Record         `yaml:"members,omitempty" json:"-"`
}

type ExitConfig struct {
	Device   DeviceID       `yaml:"device" json:"device"`
	All      bool           `yaml:"all" json:"all"`
	Prefixes []netip.Prefix `yaml:"prefixes,omitempty" json:"prefixes"`
}

func (cfg Config) Clone() Config {
	cfg.Networks = slices.Clone(cfg.Networks)
	for index := range cfg.Networks {
		network := &cfg.Networks[index]
		network.DERP = slices.Clone(network.DERP)
		network.Members = slices.Clone(network.Members)
		network.Membership = network.Membership.clone()
		if network.Exit != nil {
			exit := *network.Exit
			exit.Prefixes = slices.Clone(exit.Prefixes)
			network.Exit = &exit
		}
	}
	return cfg
}

func ValidateName(name string) bool {
	if len(name) < 1 || len(name) > 63 || name[0] == '-' || name[len(name)-1] == '-' {
		return false
	}
	for _, letter := range name {
		if letter != '-' && (letter < 'a' || letter > 'z') && (letter < '0' || letter > '9') {
			return false
		}
	}
	return true
}

func ValidateConfig(cfg Config) error {
	_, err := validateConfig(cfg)
	return err
}

func validDERPPaths(paths []string) bool {
	if len(paths) > maxDERPPaths {
		return false
	}
	seen := make(map[string]bool, len(paths))
	for _, path := range paths {
		if seen[path] || len(path) > maxDERPHops*(maxDERPHopBytes+1)-1 || strings.Count(path, "/") >= maxDERPHops {
			return false
		}
		seen[path] = true
		hops := make(map[string]bool)
		for hop := range strings.SplitSeq(path, "/") {
			if hop == "" || hop == "." || hop == ".." || len(hop) > maxDERPHopBytes || hops[hop] ||
				strings.ContainsAny(hop, `@#_\`) || !utf8.ValidString(hop) || strings.ContainsFunc(hop, func(letter rune) bool {
				return !unicode.IsGraphic(letter) || unicode.IsSpace(letter)
			}) {
				return false
			}
			hops[hop] = true
		}
	}
	return true
}

type restoredNetwork struct {
	id     Identity
	device DeviceID
	ledger *Membership
	state  MembershipConfig
}

func validateConfig(cfg Config) (map[string]restoredNetwork, error) {
	if len(cfg.Networks) > 32 || (cfg.DeviceName != "" && !ValidateName(cfg.DeviceName)) {
		return nil, errors.New("invalid overlay device name or too many networks")
	}
	key, keyErr := deviceKey(cfg.DeviceSeed)
	if len(cfg.Networks) != 0 || cfg.DeviceSeed != "" {
		if keyErr != nil {
			return nil, keyErr
		}
	}
	derived := make(map[string]restoredNetwork)
	rooms := make(map[RoomID]bool)
	for _, network := range cfg.Networks {
		if !ValidateName(network.Name) || len(network.Members) > maxMembers {
			return nil, errors.New("invalid network name or too many members")
		}
		if !validDERPPaths(network.DERP) {
			return nil, errors.New("invalid DERP paths")
		}
		room, err := parseNetworkID(network.NetworkID)
		if err != nil || network.Code != "" {
			return nil, fmt.Errorf("network %s: %w", network.Name, ErrMembershipInvalid)
		}
		ledger, state, err := restoreMembership(room, key, network.Membership)
		if err != nil {
			return nil, err
		}
		id := membershipIdentity(room, ledger.State().Settings.IPv4)
		if rooms[id.RoomID] {
			return nil, errors.New("network is already joined")
		}
		rooms[id.RoomID] = true
		if exit := network.Exit; exit != nil {
			if _, ok := parseDevice(exit.Device); !ok || exit.All == (len(exit.Prefixes) != 0) || len(exit.Prefixes) > 256 {
				return nil, errors.New("invalid member exit selection")
			}
			for _, prefix := range exit.Prefixes {
				if !prefix.IsValid() || prefix != prefix.Masked() || prefix.Addr().Is4In6() || prefix.Bits() == 0 {
					return nil, errors.New("invalid member exit prefix")
				}
			}
		}
		device, _ := MembershipDeviceID(key)
		derived[network.NetworkID] = restoredNetwork{id: id, device: device, ledger: ledger, state: state}
	}
	return derived, nil
}
