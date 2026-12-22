package daemon

import (
	"slices"

	"github.com/FrankoonG/hy2scale/core/mesh"

	"github.com/xninet/hy2scale-desktop/internal/overlay"
)

// A join that waits for its admission has no role yet, so core lets it
// neither leave nor make room for a newer invite to the same network: a
// join nobody admits would stay for good. This device never was a member of
// such a network, so it is simply dropped here.

// unadmitted reports whether this device's join to the network was never
// admitted: still waiting, or given up while it waited.
func unadmitted(network overlay.NetworkConfig) bool {
	m := network.Membership
	return m.PendingJoin != nil || m.Left && len(m.Entries) == 0
}

// dropUnadmitted forgets network id if its join was never admitted, and
// reports whether it did. The caller holds k.overlay.mu.
func (k *Control) dropUnadmitted(id string) (bool, error) {
	if k.overlay.manager == nil {
		return false, nil
	}
	k.mu.Lock()
	idx := k.overlayIndex(k.file.Overlay, id)
	if idx < 0 || !unadmitted(k.file.Overlay.Networks[idx]) {
		k.mu.Unlock()
		return false, nil
	}
	next := *k.file
	next.Overlay = next.Overlay.Clone()
	next.Overlay.Networks = slices.Delete(next.Overlay.Networks, idx, idx+1)
	if err := saveFile(k.path, &next); err != nil {
		k.mu.Unlock()
		return false, &mesh.ControlError{Kind: mesh.ControlStorage, Reason: errNetworkSave.Error()}
	}
	k.file = &next
	cfg := next.Overlay.Clone()
	cfg.BBRProfile = next.Config.BBRProfile
	k.mu.Unlock()
	return true, k.applyOverlay(cfg)
}

// leaveNetwork leaves network id, or gives up a join still waiting.
func (k *Control) leaveNetwork(controller *mesh.Controller, id string) error {
	if dropped, err := k.dropUnadmitted(id); dropped || err != nil {
		return err
	}
	return controller.Leave(id)
}

// joinNetwork joins with an invite. A newer invite takes the place of one
// to the same network that was never admitted.
func (k *Control) joinNetwork(controller *mesh.Controller, token string) (string, error) {
	if network, err := mesh.JoinMembershipNetwork(token); err == nil {
		k.mu.Lock()
		idx := k.overlayIndex(k.file.Overlay, network.NetworkID)
		same := idx >= 0 && sameInvite(k.file.Overlay.Networks[idx], token)
		k.mu.Unlock()
		if !same {
			if _, err := k.dropUnadmitted(network.NetworkID); err != nil {
				return "", err
			}
		}
	}
	return controller.Join(token)
}

// sameInvite reports whether the network waits with this very invite.
func sameInvite(network overlay.NetworkConfig, token string) bool {
	pending := network.Membership.PendingJoin
	invite, err := mesh.ParseInvite(token)
	return err == nil && pending != nil && pending.Invite.ID() == invite.ID()
}

// allowGivingUp lets the waiting joins among items be left. The caller
// holds k.overlay.mu.
func (k *Control) allowGivingUp(items []overlay.NetworkView) {
	k.mu.Lock()
	defer k.mu.Unlock()
	for i := range items {
		idx := k.overlayIndex(k.file.Overlay, items[i].ID)
		if idx >= 0 && items[i].Departure == nil && unadmitted(k.file.Overlay.Networks[idx]) &&
			!slices.Contains(items[i].MyRights, string(overlay.MembershipLeave)) {
			items[i].MyRights = append(items[i].MyRights, string(overlay.MembershipLeave))
		}
	}
}
