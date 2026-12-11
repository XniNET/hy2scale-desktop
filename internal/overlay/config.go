package overlay

import (
	"errors"
	"fmt"
	"net/netip"
	"slices"
)

type Config struct {
	DeviceSeed string          `yaml:"device_seed,omitempty" json:"-"`
	DeviceName string          `yaml:"device_name,omitempty" json:"-"`
	Networks   []NetworkConfig `yaml:"networks,omitempty" json:"-"`
}

type NetworkConfig struct {
	Code       string      `yaml:"code" json:"-"`
	Name       string      `yaml:"name" json:"name"`
	Enabled    bool        `yaml:"enabled" json:"enabled"`
	AllowExit  bool        `yaml:"allow_exit,omitempty" json:"allow_exit"`
	AllowRelay bool        `yaml:"allow_relay,omitempty" json:"allow_relay"`
	Exit       *ExitConfig `yaml:"exit,omitempty" json:"exit"`
	Members    []Record    `yaml:"members,omitempty" json:"-"`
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
		network.Members = slices.Clone(network.Members)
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
	_, err := validateConfig(cfg, nil)
	return err
}

func validateConfig(cfg Config, cached map[string]Identity) (map[string]Identity, error) {
	if len(cfg.Networks) > 32 || (cfg.DeviceName != "" && !ValidateName(cfg.DeviceName)) {
		return nil, errors.New("invalid overlay device name or too many networks")
	}
	if len(cfg.Networks) != 0 || cfg.DeviceSeed != "" {
		if _, err := deviceKey(cfg.DeviceSeed); err != nil {
			return nil, err
		}
	}
	derived := make(map[string]Identity)
	rooms := make(map[RoomID]bool)
	names := make(map[string]bool)
	prefixes := make(map[netip.Prefix]bool)
	for _, network := range cfg.Networks {
		if !ValidateName(network.Name) || names[network.Name] || len(network.Members) > maxMembers {
			return nil, errors.New("invalid or duplicate network name, or too many members")
		}
		names[network.Name] = true
		id, found := cached[network.Code]
		if !found {
			var err error
			id, err = Derive(network.Code)
			if err != nil {
				return nil, fmt.Errorf("network %s: %w", network.Name, err)
			}
		}
		if rooms[id.RoomID] {
			return nil, errors.New("network is already joined")
		}
		rooms[id.RoomID] = true
		if network.Enabled {
			if prefixes[id.IPv4] || prefixes[id.IPv6] {
				return nil, errors.New("enabled networks have conflicting address prefixes")
			}
			prefixes[id.IPv4], prefixes[id.IPv6] = true, true
		}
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
		derived[network.Code] = id
	}
	return derived, nil
}
