// Package selfupdate gives the daemon the program's own updates: the daemon
// looks for them and downloads them, as it reaches the network when the app
// may not.
package selfupdate

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"time"

	"github.com/FrankoonG/hy2scale/core/mesh"
	"github.com/FrankoonG/hy2scale/core/publist"
	"github.com/FrankoonG/hy2scale/core/sockmark"
	"github.com/xninet/hy2scale-desktop/internal/daemon"
	"github.com/xninet/hy2scale-desktop/internal/product"
	"github.com/xninet/hy2scale-desktop/internal/update"
)

// Dir keeps a downloaded update: the folder DirName beside the
// configuration, or the one the service command chose (Windows: in Program
// Files, where every user may run it and only administrators change it).
var Dir string

// DirName is the folder's name.
const DirName = "update"

// Extension is the updates of the daemon whose configuration file is at
// path ("" = none).
func Extension(path string) daemon.Option {
	return daemon.WithExtension(func(k *daemon.Control) daemon.Extension {
		dir := Dir
		if dir == "" && path != "" {
			dir = filepath.Join(filepath.Dir(path), DirName)
		}
		var settings update.Settings
		if err := k.UpdateSettings(&settings); err != nil {
			log.Printf("[update] settings not read: %v", err)
		}
		ranked := func(use string, addresses func(*publist.Updater) []string) []string {
			if u := k.PublicList(); u != nil {
				return u.Ranked(use, addresses(u))
			}
			return []string{"origin"}
		}
		return &extension{updates: update.New(update.Options{
			Version: product.Version, UserAgent: product.UserAgent(), Dir: dir,
			Settings: settings, Save: func(s update.Settings) error { return k.SaveUpdateSettings(s) }, Client: publicClient(),
			Raw:     func() []string { return ranked("raw", (*publist.Updater).RawAddresses) },
			Release: func() []string { return ranked("release", (*publist.Updater).ReleaseAddresses) },
			Report: func(use, address string, took time.Duration, err error) {
				if u := k.PublicList(); u != nil {
					u.Report(use, address, took, err)
				}
			},
		})}
	})
}

type extension struct{ updates *update.Keeper }

func (e *extension) Run(ctx context.Context) { e.updates.Run(ctx) }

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

func (e *extension) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/update", func(w http.ResponseWriter, _ *http.Request) { daemon.WriteJSON(w, e.updates.Status()) })
	mux.HandleFunc("PATCH /v1/update", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Channel string `json:"channel"`
			Auto    *bool  `json:"auto"`
		}
		if !daemon.ReadJSON(w, r, &req) {
			return
		}
		if err := e.updates.Set(req.Channel, req.Auto); err != nil {
			daemon.WriteError(w, http.StatusBadRequest, err)
			return
		}
		daemon.WriteJSON(w, e.updates.Status())
	})
	// the answer comes once the addresses have answered (20 s at most); a
	// failure is in the status
	mux.HandleFunc("POST /v1/update/check", func(w http.ResponseWriter, r *http.Request) {
		_ = e.updates.Check(context.WithoutCancel(r.Context()))
		daemon.WriteJSON(w, e.updates.Status())
	})
	mux.HandleFunc("POST /v1/update/download", func(w http.ResponseWriter, r *http.Request) {
		if err := e.updates.Download(context.WithoutCancel(r.Context())); err != nil {
			daemon.WriteError(w, http.StatusConflict, err)
			return
		}
		daemon.WriteJSON(w, e.updates.Status())
	})
	mux.HandleFunc("POST /v1/update/cancel", func(w http.ResponseWriter, _ *http.Request) {
		e.updates.Cancel()
		w.WriteHeader(http.StatusNoContent)
	})
	// the downloaded package, checked again: where it is, and its bytes (a
	// portable app cannot read the daemon's folder)
	pkg := func(w http.ResponseWriter) (version, path string, ok bool) {
		version, path, err := e.updates.Package()
		if err != nil {
			daemon.WriteError(w, http.StatusConflict, errors.New("the update must be downloaded again"))
			return "", "", false
		}
		return version, path, true
	}
	mux.HandleFunc("POST /v1/update/package", func(w http.ResponseWriter, _ *http.Request) {
		if version, path, ok := pkg(w); ok {
			daemon.WriteJSON(w, map[string]string{"version": version, "path": path})
		}
	})
	mux.HandleFunc("GET /v1/update/package", func(w http.ResponseWriter, r *http.Request) {
		if _, path, ok := pkg(w); ok {
			w.Header().Set("Content-Type", "application/octet-stream")
			http.ServeFile(w, r, path)
		}
	})
}
