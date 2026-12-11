package daemon

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/netip"
	"slices"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

var (
	// TODO(owner): Replace this placeholder public key with the maintainer's offline key.
	RendezvousDenyListKey = "ycyM8Or07J0p7SEh2P9LFxf6mch8BWKZTp4CtGcGMZE="
)

var errRendezvousUnavailable = errors.New("public rendezvous configuration unavailable")

type rendezvousControl struct {
	once        sync.Once
	catalog     *mesh.PublicCatalog
	unavailable bool
}

// RendezvousCatalog returns the shared device catalog. Call it during overlay
// startup before starting transports and without holding Control.mu.
func (k *Control) RendezvousCatalog() *mesh.PublicCatalog {
	k.rendezvous.once.Do(func() {
		k.mu.Lock()
		config := k.file.Rendezvous
		k.mu.Unlock()
		key, err := base64.StdEncoding.Strict().DecodeString(RendezvousDenyListKey)
		options := mesh.PublicCatalogOptions{Dev: RendezvousPermissionMode == "dev", DenyListKey: key, Save: k.saveRendezvous}
		if err == nil && RendezvousDenyListKey != "" && len(key) != ed25519.PublicKeySize {
			err = mesh.ErrPublicDenyInvalid
		}
		if err == nil {
			k.rendezvous.catalog, err = mesh.NewPublicCatalog(config, options)
		}
		if err != nil {
			log.Print("[rendezvous] invalid startup configuration; public rendezvous disabled")
			k.rendezvous.unavailable = true
			options.Save = func(mesh.PublicCatalogConfig) error { return errRendezvousUnavailable }
			k.rendezvous.catalog, _ = mesh.NewPublicCatalog(mesh.PublicCatalogConfig{NeverPublic: true}, options)
		}
	})
	return k.rendezvous.catalog
}

func (k *Control) saveRendezvous(config mesh.PublicCatalogConfig) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	next := *k.file
	next.Rendezvous = config
	if err := saveFile(k.path, &next); err != nil {
		return err
	}
	k.file = &next
	return nil
}

func (k *Control) dhtOptions() mesh.DHTOptions {
	return mesh.DHTOptions{
		UseDefaultRouters: true,
		LoadRoutingTable: func() ([]mesh.DHTNode, error) {
			k.mu.Lock()
			defer k.mu.Unlock()
			return slices.Clone(k.file.RendezvousRouting), nil
		},
		SaveRoutingTable: k.saveDHTRouting,
	}
}

func (k *Control) saveDHTRouting(observed []mesh.DHTNode) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	cutoff := time.Now().Add(-24 * time.Hour)
	contacts := make(map[netip.AddrPort]mesh.DHTNode)
	for _, nodes := range [][]mesh.DHTNode{k.file.RendezvousRouting, observed} {
		for _, node := range nodes {
			if node.Seen.After(cutoff) && node.Seen.After(contacts[node.Addr].Seen) {
				contacts[node.Addr] = node
			}
		}
	}
	table := make([]mesh.DHTNode, 0, len(contacts))
	for _, contact := range contacts {
		table = append(table, contact)
	}
	slices.SortFunc(table, func(left, right mesh.DHTNode) int {
		if byTime := right.Seen.Compare(left.Seen); byTime != 0 {
			return byTime
		}
		return left.Addr.Compare(right.Addr)
	})
	table = table[:min(256, len(table))]
	if slices.EqualFunc(table, k.file.RendezvousRouting, func(left, right mesh.DHTNode) bool {
		return left.ID == right.ID && left.Addr == right.Addr && left.Seen.Equal(right.Seen)
	}) {
		return nil
	}
	next := *k.file
	next.RendezvousRouting = table
	if err := saveFile(k.path, &next); err != nil {
		return err
	}
	k.file = &next
	return nil
}

type rendezvousNetwork struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Public bool   `json:"public"`
}

func (k *Control) rendezvousRoutes(mux *http.ServeMux) {
	register := func(pattern string, handle func(http.ResponseWriter, *http.Request, *mesh.PublicCatalog)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			catalog := k.RendezvousCatalog()
			if k.rendezvous.unavailable {
				writeErr(w, http.StatusServiceUnavailable, errRendezvousUnavailable)
				return
			}
			handle(w, r, catalog)
		})
	}
	register("GET /v1/rendezvous", func(w http.ResponseWriter, r *http.Request, catalog *mesh.PublicCatalog) {
		result := struct {
			mesh.PublicCatalogView
			Networks []rendezvousNetwork `json:"networks"`
		}{PublicCatalogView: catalog.Snapshot(), Networks: []rendezvousNetwork{}}
		manager := k.OverlayManager()
		if manager != nil {
			for _, network := range manager.List() {
				result.Networks = append(result.Networks, rendezvousNetwork{ID: network.ID, Name: network.Name, Public: network.Public})
			}
		}
		writeJSON(w, result)
	})
	register("PATCH /v1/rendezvous", func(w http.ResponseWriter, r *http.Request, catalog *mesh.PublicCatalog) {
		var request struct {
			NeverPublic *bool `json:"never_public"`
		}
		if !decodeRendezvous(w, r, &request) || request.NeverPublic == nil {
			writeRendezvousInvalid(w)
			return
		}
		writeRendezvousMutation(w, catalog.SetNeverPublic(*request.NeverPublic))
	})
	register("POST /v1/rendezvous/endpoints", func(w http.ResponseWriter, r *http.Request, catalog *mesh.PublicCatalog) {
		var request struct {
			Kind    mesh.PublicKind `json:"kind"`
			Address string          `json:"address"`
		}
		if !decodeRendezvous(w, r, &request) {
			writeRendezvousInvalid(w)
			return
		}
		endpoint, err := catalog.AddEndpoint(request.Kind, request.Address)
		if err != nil {
			writeRendezvousError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		writeJSON(w, endpoint)
	})
	register("PATCH /v1/rendezvous/endpoints/{id}", func(w http.ResponseWriter, r *http.Request, catalog *mesh.PublicCatalog) {
		var request struct {
			Enabled *bool `json:"enabled"`
		}
		if !decodeRendezvous(w, r, &request) || request.Enabled == nil {
			writeRendezvousInvalid(w)
			return
		}
		writeRendezvousMutation(w, catalog.SetEndpointEnabled(r.PathValue("id"), *request.Enabled))
	})
	register("DELETE /v1/rendezvous/endpoints/{id}", func(w http.ResponseWriter, r *http.Request, catalog *mesh.PublicCatalog) {
		writeRendezvousMutation(w, catalog.RemoveEndpoint(r.PathValue("id")))
	})
}

func decodeRendezvous(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	return dec.Decode(dst) == nil && dec.Decode(new(any)) == io.EOF
}

func writeRendezvousInvalid(w http.ResponseWriter) {
	writeErr(w, http.StatusBadRequest, errors.New("invalid rendezvous request"))
}

func writeRendezvousMutation(w http.ResponseWriter, err error) {
	if err != nil {
		writeRendezvousError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeRendezvousError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, mesh.ErrPublicInvalid):
		writeErr(w, http.StatusBadRequest, err)
	case errors.Is(err, mesh.ErrPublicMissing):
		writeErr(w, http.StatusNotFound, err)
	case errors.Is(err, mesh.ErrPublicLocked):
		writeErr(w, http.StatusForbidden, err)
	case errors.Is(err, mesh.ErrPublicDuplicate), errors.Is(err, mesh.ErrPublicLimit):
		writeErr(w, http.StatusConflict, err)
	default:
		log.Printf("[rendezvous] %v", err)
		writeErr(w, http.StatusInternalServerError, errors.New("cannot save rendezvous settings"))
	}
}
