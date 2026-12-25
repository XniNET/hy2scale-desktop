package daemon

import (
	"context"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"time"

	"github.com/FrankoonG/hy2scale/core/mesh"
	"github.com/FrankoonG/hy2scale/core/sockmark"
	"github.com/xninet/hy2scale-desktop/internal/update"
)

// UpdateDir keeps a downloaded update: the folder UpdateDirName beside the
// configuration, or the one the service command chose (Windows: in Program
// Files, where every user may run it and only administrators change it).
var UpdateDir string

// UpdateDirName is the folder's name.
const UpdateDirName = "update"

func (k *Control) newUpdates() *update.Keeper {
	dir := UpdateDir
	if dir == "" && k.path != "" {
		dir = filepath.Join(filepath.Dir(k.path), UpdateDirName)
	}
	return update.New(update.Options{
		Version: Version, UserAgent: "hy2scale-desktop/" + Version, Dir: dir,
		Settings: k.file.Update, Save: k.saveUpdateSettings, Client: publicClient(),
		Raw: func() []string {
			if u := k.rendezvous.list; u != nil {
				return u.Ranked("raw", u.RawAddresses())
			}
			return []string{"origin"}
		},
		Release: func() []string {
			if u := k.rendezvous.list; u != nil {
				return u.Ranked("release", u.ReleaseAddresses())
			}
			return []string{"origin"}
		},
		Report: func(use, address string, took time.Duration, err error) {
			if u := k.rendezvous.list; u != nil {
				u.Report(use, address, took, err)
			}
		},
	})
}

func (k *Control) saveUpdateSettings(s update.Settings) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	next := *k.file
	next.Update = s
	if err := saveFile(k.path, &next); err != nil {
		return err
	}
	k.file = &next
	return nil
}

// publicClient reaches GitHub and its mirrors: names are resolved by the
// public resolver first (the system's may answer wrongly for them), then by
// the system's.
func publicClient() *http.Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	system := sockmark.Dialer(net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second})
	t.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		public, cancel := context.WithTimeout(ctx, 8*time.Second)
		conn, err := mesh.DialPublic(public, network, address)
		cancel()
		if err == nil || ctx.Err() != nil {
			return conn, err
		}
		return system.DialContext(ctx, network, address)
	}
	return &http.Client{Transport: t}
}

// Updates is the client's own updates.
func (k *Control) Updates() *update.Keeper { return k.updates }

func (k *Control) updateRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/update", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, k.updates.Status()) })
	mux.HandleFunc("PATCH /v1/update", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Channel string `json:"channel"`
			Auto    *bool  `json:"auto"`
		}
		if !readOverlayJSON(w, r, &req) {
			return
		}
		if err := k.updates.Set(req.Channel, req.Auto); err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, k.updates.Status())
	})
	// the answer comes once the addresses have answered (20 s at most); a
	// failure is in the status
	mux.HandleFunc("POST /v1/update/check", func(w http.ResponseWriter, r *http.Request) {
		_ = k.updates.Check(context.WithoutCancel(r.Context()))
		writeJSON(w, k.updates.Status())
	})
	mux.HandleFunc("POST /v1/update/download", func(w http.ResponseWriter, r *http.Request) {
		if err := k.updates.Download(context.WithoutCancel(r.Context())); err != nil {
			writeErr(w, http.StatusConflict, err)
			return
		}
		writeJSON(w, k.updates.Status())
	})
	mux.HandleFunc("POST /v1/update/cancel", func(w http.ResponseWriter, _ *http.Request) {
		k.updates.Cancel()
		w.WriteHeader(http.StatusNoContent)
	})
	// the downloaded package, checked again: where it is, and its bytes (a
	// portable app cannot read the daemon's folder)
	pkg := func(w http.ResponseWriter) (version, path string, ok bool) {
		version, path, err := k.updates.Package()
		if err != nil {
			writeErr(w, http.StatusConflict, errors.New("the update must be downloaded again"))
			return "", "", false
		}
		return version, path, true
	}
	mux.HandleFunc("POST /v1/update/package", func(w http.ResponseWriter, _ *http.Request) {
		if version, path, ok := pkg(w); ok {
			writeJSON(w, map[string]string{"version": version, "path": path})
		}
	})
	mux.HandleFunc("GET /v1/update/package", func(w http.ResponseWriter, r *http.Request) {
		if _, path, ok := pkg(w); ok {
			w.Header().Set("Content-Type", "application/octet-stream")
			http.ServeFile(w, r, path)
		}
	})
}
