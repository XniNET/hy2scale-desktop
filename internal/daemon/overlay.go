package daemon

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/client"
	"github.com/xninets/hy2scale-desktop/internal/overlay"
)

type overlayControl struct {
	// Serialize API edits, Apply and Close. Member callbacks only take Control.mu.
	mu      sync.Mutex
	manager *overlay.Manager
	roomIDs map[string]string // guarded by Control.mu
}

// NewWithOverlayRoom attaches a room implementation to the daemon control.
// A nil room keeps the local network configuration available without transport.
func NewWithOverlayRoom(c *client.Client, path string, file *File, logs *LogBuf, room overlay.Room) *Control {
	k := &Control{c: c, path: path, file: file, logs: logs, started: time.Now(), eventSlots: make(chan struct{}, 16)}
	k.overlay.roomIDs = overlayRoomIDs(file.Overlay, nil)
	manager := overlay.NewManager(room, k.saveOverlayMembers)
	if err := manager.Apply(file.Overlay.Clone()); err != nil {
		manager.Close()
		log.Print("[overlay] invalid startup configuration")
	} else {
		k.overlay.manager = manager
		if c != nil {
			if err := c.SetOverlay(manager); err != nil {
				log.Printf("[overlay] startup system setup: %v", err)
			}
		}
	}
	return k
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

func overlayRoomIDs(cfg overlay.Config, previous map[string]string) map[string]string {
	ids := make(map[string]string, len(cfg.Networks))
	for _, network := range cfg.Networks {
		if id, ok := previous[network.Code]; ok {
			ids[network.Code] = id
		} else if identity, err := overlay.Derive(network.Code); err == nil {
			ids[network.Code] = identity.RoomID.String()
		}
	}
	return ids
}

func (k *Control) overlayIndex(cfg overlay.Config, id string) int {
	return slices.IndexFunc(cfg.Networks, func(network overlay.NetworkConfig) bool {
		roomID, ok := k.overlay.roomIDs[network.Code]
		return ok && roomID == id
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

var (
	errNetworkMissing = errors.New("network not found")
	errNetworkExists  = errors.New("network already exists")
	errNetworkInvalid = errors.New("invalid network configuration")
	errNetworkSave    = errors.New("could not save network configuration")
	errNetworkApply   = errors.New("could not apply network configuration")
	errNetworkRestore = errors.New("could not restore previous network configuration")
	errNetworkOffline = errors.New("network manager unavailable")
)

func (k *Control) commitOverlay(edit func(*overlay.Config) error) (before, after overlay.Config, err error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	next := *k.file
	next.Overlay = next.Overlay.Clone()
	if err := edit(&next.Overlay); err != nil {
		return before, after, err
	}
	if err := overlay.ValidateConfig(next.Overlay); err != nil {
		return before, after, errNetworkInvalid
	}
	if err := saveFile(k.path, &next); err != nil {
		return before, after, errNetworkSave
	}
	before = k.file.Overlay.Clone()
	k.file = &next
	k.overlay.roomIDs = overlayRoomIDs(next.Overlay, k.overlay.roomIDs)
	return before, next.Overlay.Clone(), nil
}

func (k *Control) applyOverlay(cfg overlay.Config) error {
	if err := k.overlay.manager.Apply(cfg); err != nil {
		return err
	}
	if k.c != nil {
		return k.c.SetOverlay(k.overlay.manager)
	}
	return nil
}

func (k *Control) editOverlay(w http.ResponseWriter, edit func(*overlay.Config) error) bool {
	k.overlay.mu.Lock()
	defer k.overlay.mu.Unlock()
	if k.overlay.manager == nil {
		writeErr(w, http.StatusServiceUnavailable, errNetworkOffline)
		return false
	}
	before, cfg, err := k.commitOverlay(edit)
	if err == nil {
		if k.applyOverlay(cfg) == nil {
			return true
		}
		err = errNetworkApply
		_, restored, restoreErr := k.commitOverlay(func(target *overlay.Config) error {
			for idx := range before.Networks {
				previous := &before.Networks[idx]
				for _, current := range target.Networks {
					if current.Code == previous.Code {
						previous.Members = slices.Clone(current.Members)
						break
					}
				}
			}
			*target = before
			return nil
		})
		if restoreErr != nil || k.applyOverlay(restored) != nil {
			err = errors.Join(err, errNetworkRestore)
		}
	}
	status := http.StatusInternalServerError
	switch err {
	case errNetworkMissing:
		status = http.StatusNotFound
	case errNetworkExists:
		status = http.StatusConflict
	case errNetworkInvalid:
		status = http.StatusUnprocessableEntity
	}
	writeErr(w, status, err)
	return false
}

type createNetwork struct {
	Name string `json:"name"`
}

type joinNetwork struct {
	Name string `json:"name"`
	Code string `json:"code"`
}

type patchNetwork struct {
	Name       *string         `json:"name"`
	Enabled    *bool           `json:"enabled"`
	AllowExit  *bool           `json:"allow_exit"`
	AllowRelay *bool           `json:"allow_relay"`
	DERP       json.RawMessage `json:"derp"`
	Exit       json.RawMessage `json:"exit"`
}

type networkResult struct {
	ID   string `json:"id"`
	Code string `json:"code,omitempty"`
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

func (k *Control) addNetwork(w http.ResponseWriter, name, code string, created bool) {
	identity, err := overlay.Derive(code)
	if err != nil || !overlay.ValidateName(name) {
		writeErr(w, http.StatusUnprocessableEntity, errNetworkInvalid)
		return
	}
	id := identity.RoomID.String()
	if !k.editOverlay(w, func(cfg *overlay.Config) error {
		if k.overlayIndex(*cfg, id) >= 0 {
			return errNetworkExists
		}
		if cfg.DeviceSeed == "" {
			cfg.DeviceSeed = overlay.NewDeviceSeed()
		}
		cfg.Networks = append(cfg.Networks, overlay.NetworkConfig{Code: code, Name: name, Enabled: true})
		return nil
	}) {
		return
	}
	result := networkResult{ID: id}
	if created {
		result.Code = code
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, result)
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
		w.Header().Set("Cache-Control", "no-store")
		var req createNetwork
		if readOverlayJSON(w, r, &req) {
			k.addNetwork(w, req.Name, overlay.NewCode(), true)
		}
	})
	mux.HandleFunc("POST /v1/networks/join", func(w http.ResponseWriter, r *http.Request) {
		var req joinNetwork
		if readOverlayJSON(w, r, &req) {
			k.addNetwork(w, req.Name, req.Code, false)
		}
	})
	mux.HandleFunc("GET /v1/networks/{id}/code", k.networkCode)
	mux.HandleFunc("PATCH /v1/networks/{id}", k.patchNetwork)
	mux.HandleFunc("DELETE /v1/networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		if k.editOverlay(w, func(cfg *overlay.Config) error {
			idx := k.overlayIndex(*cfg, r.PathValue("id"))
			if idx < 0 {
				return errNetworkMissing
			}
			cfg.Networks = slices.Delete(cfg.Networks, idx, idx+1)
			return nil
		}) {
			w.WriteHeader(http.StatusNoContent)
		}
	})
}

func (k *Control) networkCode(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	k.overlay.mu.Lock()
	k.mu.Lock()
	var result struct {
		Code string `json:"code"`
	}
	if idx := k.overlayIndex(k.file.Overlay, r.PathValue("id")); idx >= 0 {
		result.Code = k.file.Overlay.Networks[idx].Code
	}
	k.mu.Unlock()
	k.overlay.mu.Unlock()
	if result.Code == "" {
		writeErr(w, http.StatusNotFound, errNetworkMissing)
		return
	}
	writeJSON(w, result)
}

func (k *Control) patchNetwork(w http.ResponseWriter, r *http.Request) {
	var req patchNetwork
	if !readOverlayJSON(w, r, &req) {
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
	if k.editOverlay(w, func(cfg *overlay.Config) error {
		idx := k.overlayIndex(*cfg, r.PathValue("id"))
		if idx < 0 {
			return errNetworkMissing
		}
		network := &cfg.Networks[idx]
		if req.Name != nil {
			network.Name = *req.Name
		}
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
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
}
