package daemon

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/client"
	"github.com/xninets/hy2scale-desktop/internal/overlay"
)

type overlayControl struct {
	// Serialize API edits, Apply and Close. Member callbacks only take Control.mu.
	mu           sync.Mutex
	manager      *overlay.Manager
	system       []client.OverlaySystemNetwork
	systemFailed bool
}

// NewWithOverlayRoom attaches a room implementation to the daemon control.
// A nil room keeps the local network configuration available without transport.
func NewWithOverlayRoom(c *client.Client, path string, file *File, logs *LogBuf, room overlay.Room) *Control {
	k := &Control{c: c, path: path, file: file, logs: logs, started: time.Now(), eventSlots: make(chan struct{}, 16)}
	manager := overlay.NewManager(room, k.saveOverlayMembers)
	manager.SetMembershipSaver(k.saveOverlayMembership)
	if err := manager.Apply(file.Overlay.Clone()); err != nil {
		manager.Close()
		log.Print("[overlay] invalid startup configuration")
	} else {
		k.overlay.manager = manager
		if err := k.refreshOverlaySystemLocked(true); err != nil {
			log.Printf("[overlay] startup system setup: %v", err)
		}
	}
	return k
}

// OverlayManager returns the manager borrowed from the control, or nil if it
// is unavailable. The caller must not close it or use it after Control.Close.
func (k *Control) OverlayManager() *overlay.Manager {
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	return k.overlay.manager
}

// Close releases the overlay manager. It is safe to call more than once.
func (k *Control) Close() {
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	if k.overlay.manager != nil {
		k.overlay.manager.Close()
		k.overlay.manager = nil
		if k.c != nil {
			_ = k.c.SetOverlay(nil)
		}
	}
}

func (k *Control) overlayIndex(cfg overlay.Config, id string) int {
	return slices.IndexFunc(cfg.Networks, func(network overlay.NetworkConfig) bool {
		return network.NetworkID != "" && network.NetworkID == id
	})
}

func (k *Control) saveOverlayMembers(id string, members []overlay.Record) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	idx := k.overlayIndex(k.file.Overlay, id)
	if idx < 0 {
		return nil
	}
	next := *k.file
	next.Overlay = next.Overlay.Clone()
	next.Overlay.Networks[idx].Members = slices.Clone(members)
	if err := saveFile(k.path, &next); err != nil {
		return errors.New("could not save network members")
	}
	k.file = &next
	return nil
}

func (k *Control) saveOverlayMembership(id string, state overlay.MembershipConfig) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	idx := k.overlayIndex(k.file.Overlay, id)
	if idx < 0 {
		return errNetworkMissing
	}
	next := *k.file
	next.Overlay = next.Overlay.Clone()
	next.Overlay.Networks[idx].Membership = state
	if err := saveFile(k.path, &next); err != nil {
		return errNetworkSave
	}
	k.file = &next
	return nil
}

var (
	errNetworkMissing = errors.New("network not found")
	errNetworkExists  = errors.New("network already exists")
	errNetworkInvalid = errors.New("invalid network configuration")
	errNetworkSave    = errors.New("could not save network configuration")
	errNetworkApply   = errors.New("could not apply network configuration")
	errNetworkRestore = errors.New("could not restore previous network configuration")
	errNetworkOffline = errors.New("network manager unavailable")
)

func (k *Control) commitOverlay(checkRanges bool, edit func(*overlay.Config) error) (before, after overlay.Config, err error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	next := *k.file
	next.Overlay = next.Overlay.Clone()
	if err := edit(&next.Overlay); err != nil {
		return before, after, err
	}
	if checkRanges {
		if err := overlay.ValidateRangeChange(k.file.Overlay, next.Overlay); err != nil {
			if errors.Is(err, overlay.ErrRangeConflict) {
				return before, after, err
			}
			return before, after, errNetworkInvalid
		}
	} else if err := overlay.ValidateConfig(next.Overlay); err != nil {
		return before, after, errNetworkInvalid
	}
	if err := saveFile(k.path, &next); err != nil {
		return before, after, errNetworkSave
	}
	before = k.file.Overlay.Clone()
	k.file = &next
	return before, next.Overlay.Clone(), nil
}

func (k *Control) applyOverlay(cfg overlay.Config) error {
	if err := k.overlay.manager.Apply(cfg); err != nil {
		return err
	}
	return k.refreshOverlaySystemLocked(true)
}

func (k *Control) refreshOverlaySystemLocked(force bool) error {
	if k.c == nil || k.overlay.manager == nil {
		return nil
	}
	next := client.OverlaySystemState(k.overlay.manager)
	if !force && !k.overlay.systemFailed && slices.Equal(k.overlay.system, next) {
		return nil
	}
	if err := k.c.SetOverlay(k.overlay.manager); err != nil {
		return err
	}
	k.overlay.system = next
	k.overlay.systemFailed = false
	return nil
}

func (k *Control) reconcileOverlaySystem() {
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	k.reconcileOverlaySystemLocked()
}

func (k *Control) reconcileOverlaySystemLocked() {
	if err := k.refreshOverlaySystemLocked(false); err != nil {
		if !k.overlay.systemFailed {
			log.Printf("[overlay] system setup: %v", err)
		}
		k.overlay.systemFailed = true
	}
}

func (k *Control) editOverlay(w http.ResponseWriter, edit func(*overlay.Config) error) bool {
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	return k.editOverlayLocked(w, edit)
}

func (k *Control) editOverlayLocked(w http.ResponseWriter, edit func(*overlay.Config) error) bool {
	if k.overlay.manager == nil {
		writeErr(w, http.StatusServiceUnavailable, errNetworkOffline)
		return false
	}
	before, cfg, err := k.commitOverlay(true, edit)
	if err == nil {
		applyErr := k.applyOverlay(cfg)
		if applyErr == nil {
			return true
		}
		err = errNetworkApply
		_, restored, restoreErr := k.commitOverlay(false, func(target *overlay.Config) error {
			for idx := range before.Networks {
				previous := &before.Networks[idx]
				for _, current := range target.Networks {
					if current.NetworkID == previous.NetworkID {
						previous.Members = slices.Clone(current.Members)
						previous.Membership = current.Membership
						break
					}
				}
			}
			*target = before
			return nil
		})
		if restoreErr != nil || (!errors.Is(applyErr, overlay.ErrRangeConflict) && k.applyOverlay(restored) != nil) {
			err = errors.Join(err, errNetworkRestore)
		} else if errors.Is(applyErr, overlay.ErrRangeConflict) {
			err = applyErr
		}
	}
	writeNetworkErr(w, err)
	return false
}

func writeNetworkErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errNetworkMissing), errors.Is(err, overlay.ErrMembershipNotFound):
		writeErr(w, http.StatusNotFound, errNetworkMissing)
	case errors.Is(err, errNetworkExists):
		writeErr(w, http.StatusConflict, errNetworkExists)
	case errors.Is(err, overlay.ErrRangeConflict):
		writeErr(w, http.StatusConflict, err)
	case errors.Is(err, overlay.ErrMembershipForbidden):
		writeErr(w, http.StatusForbidden, err)
	case errors.Is(err, errNetworkInvalid), errors.Is(err, overlay.ErrMembershipInvalid):
		writeErr(w, http.StatusUnprocessableEntity, errNetworkInvalid)
	case errors.Is(err, errNetworkOffline):
		writeErr(w, http.StatusServiceUnavailable, errNetworkOffline)
	case errors.Is(err, errNetworkApply), errors.Is(err, errNetworkSave):
		writeErr(w, http.StatusInternalServerError, err)
	default:
		writeErr(w, http.StatusInternalServerError, errors.New("network operation failed"))
	}
}

type createNetwork struct {
	Name      string `json:"name"`
	IPv4Range string `json:"ipv4_range"`
}

type joinNetwork struct {
	Invite string `json:"invite"`
}

type patchNetwork struct {
	Name       *string         `json:"name"`
	IPv4Range  *string         `json:"ipv4_range"`
	MyIPv4     *string         `json:"my_ipv4"`
	Enabled    *bool           `json:"enabled"`
	AllowExit  *bool           `json:"allow_exit"`
	AllowRelay *bool           `json:"allow_relay"`
	DERP       json.RawMessage `json:"derp"`
	Exit       json.RawMessage `json:"exit"`
}

func decodeOverlayJSON(dec *json.Decoder, target any) bool {
	dec.DisallowUnknownFields()
	return dec.Decode(target) == nil && dec.Decode(new(any)) == io.EOF
}

func readOverlayJSON[T any](w http.ResponseWriter, r *http.Request, dst *T) bool {
	var body *T
	if !decodeOverlayJSON(json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)), &body) || body == nil {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network request"))
		return false
	}
	*dst = *body
	return true
}

func (k *Control) addNetwork(w http.ResponseWriter, build func(seed string) (overlay.NetworkConfig, error)) {
	var id string
	if !k.editOverlay(w, func(cfg *overlay.Config) error {
		if cfg.DeviceSeed == "" {
			cfg.DeviceSeed = overlay.NewDeviceSeed()
		}
		network, err := build(cfg.DeviceSeed)
		if err != nil {
			return errNetworkInvalid
		}
		if err := network.BindMembershipJoin(cfg.DeviceSeed); err != nil {
			return errNetworkInvalid
		}
		id = network.NetworkID
		if k.overlayIndex(*cfg, id) >= 0 {
			return errNetworkExists
		}
		cfg.Networks = append(cfg.Networks, network)
		return nil
	}) {
		return
	}
	writeNetworkCreated(w, "id", id)
}

func writeNetworkCreated(w http.ResponseWriter, key, value string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, map[string]string{key: value})
}

func (k *Control) overlayRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/networks", func(w http.ResponseWriter, r *http.Request) {
		k.overlay.mu.Lock()
		defer k.overlay.mu.Unlock()
		if k.overlay.manager == nil {
			writeErr(w, http.StatusServiceUnavailable, errNetworkOffline)
			return
		}
		writeJSON(w, nonNil(k.overlay.manager.List()))
	})
	mux.HandleFunc("POST /v1/networks/create", func(w http.ResponseWriter, r *http.Request) {
		var req createNetwork
		if readOverlayJSON(w, r, &req) {
			k.addNetwork(w, func(seed string) (overlay.NetworkConfig, error) {
				return overlay.NewMembershipNetwork(seed, req.Name, req.IPv4Range)
			})
		}
	})
	mux.HandleFunc("POST /v1/networks/join", func(w http.ResponseWriter, r *http.Request) {
		var req joinNetwork
		if readOverlayJSON(w, r, &req) {
			k.addNetwork(w, func(string) (overlay.NetworkConfig, error) {
				return overlay.JoinMembershipNetwork(strings.TrimSpace(req.Invite))
			})
		}
	})
	mux.HandleFunc("POST /v1/networks/{id}/invites", k.networkInvite)
	mux.HandleFunc("GET /v1/networks/{id}/admissions", k.networkAdmissions)
	mux.HandleFunc("POST /v1/networks/{id}/admissions/{admissionId}", k.resolveNetworkAdmission)
	mux.HandleFunc("PATCH /v1/networks/{id}", k.patchNetwork)
	mux.HandleFunc("DELETE /v1/networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		k.changeNetworkMembership(w, r.PathValue("id"), "leave", "", "")
	})
	remove := func(w http.ResponseWriter, r *http.Request) {
		k.changeNetworkMembership(w, r.PathValue("id"), "remove", r.PathValue("device"), "")
	}
	role := func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Role string `json:"role"`
		}
		if readOverlayJSON(w, r, &req) {
			k.changeNetworkMembership(w, r.PathValue("id"), "role", r.PathValue("device"), req.Role)
		}
	}
	mux.HandleFunc("DELETE /v1/networks/{id}/members/{device}", remove)
	mux.HandleFunc("POST /v1/networks/{id}/members/{device}/remove", remove)
	mux.HandleFunc("PATCH /v1/networks/{id}/members/{device}", role)
	mux.HandleFunc("POST /v1/networks/{id}/members/{device}/role", role)
	mux.HandleFunc("POST /v1/networks/{id}/transfer", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Device string `json:"device"`
		}
		if readOverlayJSON(w, r, &req) {
			k.changeNetworkMembership(w, r.PathValue("id"), "transfer", req.Device, "")
		}
	})
	mux.HandleFunc("POST /v1/networks/{id}/members/{device}/forget", func(w http.ResponseWriter, r *http.Request) {
		k.withOverlayManager(w, func(manager *overlay.Manager) error {
			return manager.ForgetMember(r.PathValue("id"), r.PathValue("device"))
		})
	})
}

func (k *Control) networkInvite(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Expires          json.RawMessage `json:"expires"`
		RequiresApproval json.RawMessage `json:"requires_approval"`
	}
	if r.ContentLength != 0 && !readOverlayJSON(w, r, &req) {
		return
	}
	var expires string
	if req.Expires != nil {
		if json.Unmarshal(req.Expires, &expires) != nil ||
			(expires != "1h" && expires != "24h" && expires != "7d" && expires != "never") {
			writeNetworkErr(w, errNetworkInvalid)
			return
		}
	}
	var requiresApproval *bool
	if req.RequiresApproval != nil && (json.Unmarshal(req.RequiresApproval, &requiresApproval) != nil || requiresApproval == nil) {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network request"))
		return
	}
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	if k.overlay.manager == nil {
		writeNetworkErr(w, errNetworkOffline)
		return
	}
	invite, err := k.overlay.manager.IssueInviteWithApproval(r.PathValue("id"), expires, requiresApproval != nil && *requiresApproval)
	if err != nil {
		writeNetworkErr(w, err)
		return
	}
	writeNetworkCreated(w, "invite", invite)
}

func (k *Control) networkAdmissions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	if k.overlay.manager == nil {
		writeNetworkErr(w, errNetworkOffline)
		return
	}
	pending, err := k.overlay.manager.PendingAdmissions(r.PathValue("id"))
	if err != nil {
		writeNetworkErr(w, err)
		return
	}
	writeJSON(w, nonNil(pending))
}

func (k *Control) resolveNetworkAdmission(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Approve *bool `json:"approve"`
	}
	if !readOverlayJSON(w, r, &req) {
		return
	}
	if req.Approve == nil {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network request"))
		return
	}
	k.withOverlayManager(w, func(manager *overlay.Manager) error {
		return manager.ResolveAdmission(r.PathValue("id"), r.PathValue("admissionId"), *req.Approve)
	})
}

func (k *Control) withOverlayManager(w http.ResponseWriter, operation func(*overlay.Manager) error) {
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	if k.overlay.manager == nil {
		writeNetworkErr(w, errNetworkOffline)
		return
	}
	if err := operation(k.overlay.manager); err != nil {
		writeNetworkErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (k *Control) changeNetworkMembership(w http.ResponseWriter, id, kind, device, value string) {
	k.withOverlayManager(w, func(manager *overlay.Manager) error {
		if err := manager.ChangeMembership(id, kind, device, value, "", ""); err != nil {
			return err
		}
		if kind == "leave" {
			k.reconcileOverlaySystemLocked()
		}
		return nil
	})
}

func (k *Control) patchNetwork(w http.ResponseWriter, r *http.Request) {
	var body json.RawMessage
	if !readOverlayJSON(w, r, &body) {
		return
	}
	var req patchNetwork
	if !decodeOverlayJSON(json.NewDecoder(bytes.NewReader(body)), &req) {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network request"))
		return
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network request"))
		return
	}
	for name := range fields {
		if strings.EqualFold(name, "my_ipv4") && len(fields) != 1 {
			writeErr(w, http.StatusBadRequest, errors.New("my_ipv4 requires a separate PATCH request"))
			return
		}
	}
	shared := req.Name != nil || req.IPv4Range != nil
	localConfig := req.Enabled != nil || req.AllowExit != nil || req.AllowRelay != nil || req.DERP != nil || req.Exit != nil
	if shared && localConfig {
		writeErr(w, http.StatusBadRequest, errors.New("shared and local network settings require separate PATCH requests"))
		return
	}
	var derp []string
	if req.DERP != nil && (json.Unmarshal(req.DERP, &derp) != nil || derp == nil) {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network DERP paths"))
		return
	}
	var exit *overlay.ExitConfig
	if req.Exit != nil && !decodeOverlayJSON(json.NewDecoder(bytes.NewReader(req.Exit)), &exit) {
		writeErr(w, http.StatusBadRequest, errors.New("invalid network exit"))
		return
	}
	id := r.PathValue("id")
	editLocal := func(cfg *overlay.Config) error {
		idx := k.overlayIndex(*cfg, id)
		if idx < 0 || cfg.Networks[idx].Membership.Left {
			return errNetworkMissing
		}
		network := &cfg.Networks[idx]
		if req.Enabled != nil {
			network.Enabled = *req.Enabled
		}
		if req.AllowExit != nil {
			network.AllowExit = *req.AllowExit
		}
		if req.AllowRelay != nil {
			network.AllowRelay = *req.AllowRelay
		}
		if derp != nil {
			network.DERP = derp
		}
		if req.Exit != nil {
			network.Exit = exit
		}
		return nil
	}
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	if k.overlay.manager == nil {
		writeNetworkErr(w, errNetworkOffline)
		return
	}
	if !localConfig {
		k.mu.Lock()
		preview := k.file.Overlay.Clone()
		k.mu.Unlock()
		if err := editLocal(&preview); err != nil {
			writeNetworkErr(w, err)
			return
		}
	}
	if shared || req.MyIPv4 != nil {
		if err := k.overlay.manager.ChangeMembership(id, "settings", "", networkPatchValue(req.Name), networkPatchValue(req.IPv4Range), networkPatchValue(req.MyIPv4)); err != nil {
			writeNetworkErr(w, err)
			return
		}
		if !localConfig {
			k.reconcileOverlaySystemLocked()
		}
	}
	if !localConfig || k.editOverlayLocked(w, editLocal) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func networkPatchValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
