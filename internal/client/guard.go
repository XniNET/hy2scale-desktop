package client

import (
	"fmt"
	"net/netip"
	"slices"
)

const (
	OnLossBlock = "block"
	OnLossOpen  = "open"
)

// NormalizeOnLoss validates the capture-loss behavior and applies its default.
func NormalizeOnLoss(mode string) (string, error) {
	switch mode {
	case "", OnLossBlock:
		return OnLossBlock, nil
	case OnLossOpen:
		return OnLossOpen, nil
	default:
		return "", fmt.Errorf("tun.on_loss must be block or open, got %q", mode)
	}
}

// CaptureGuardStatus reports the session mode and whether the last guard
// reconciliation succeeded. An error can leave some protection installed.
func (c *Client) CaptureGuardStatus() (onLoss string, installed bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.onLoss, c.guardInstalled
}

func guardSet(groups ...[]netip.Prefix) []netip.Prefix {
	seen := make(map[netip.Prefix]struct{})
	var result []netip.Prefix
	for _, group := range groups {
		for _, prefix := range group {
			prefix = prefix.Masked()
			if _, exists := seen[prefix]; !exists {
				seen[prefix] = struct{}{}
				result = append(result, prefix)
			}
		}
	}
	slices.SortFunc(result, func(left, right netip.Prefix) int {
		if order := left.Addr().Compare(right.Addr()); order != 0 {
			return order
		}
		return left.Bits() - right.Bits()
	})
	return result
}

func (c *Client) syncGuardLocked(prefixes []netip.Prefix) error {
	err := c.guard.SyncCaptureGuard(c.tun, prefixes)
	c.guardInstalled = err == nil
	if err != nil {
		return fmt.Errorf("capture guard: %w", err)
	}
	c.guarded = prefixes
	return nil
}
