// Package uiserver serves the user interface to the app's web view on a
// loopback port: the front end's files, the daemon's control API under
// /api (proxied to its socket, events as server-sent events) and the
// app's own native actions under /shell.
//
// In production, the web view opens the page with a one-time key in
// the URL, which the server exchanges for a session cookie (HttpOnly,
// SameSite=Strict); every other request needs the cookie, and the Host
// header must be the loopback address the server listens on (no DNS
// rebinding).
package uiserver

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/ipc"
)

// Shell is what the app does natively for the front end.
type Shell interface {
	// Action runs a native action (open-url, quit, install-service, ...)
	// with its JSON arguments and returns a JSON-encodable answer.
	Action(ctx context.Context, name string, args json.RawMessage) (any, error)
	// Info is the shell's own state (version, autostart, service, ...).
	Info() any
}

// Server is the user interface's server.
type Server struct {
	// Addr is a literal loopback IP and port. The default is 127.0.0.1:0.
	Addr string
	// Dev disables the bootstrap key, session cookie and Host check for a local dev proxy.
	// It must not be used with the production daemon or native shell.
	Dev bool
	// Assets is the built front end (index.html at the root), or nil if unavailable.
	Assets fs.FS
	// Daemon: the control socket's client.
	Daemon *ipc.Client
	Shell  Shell
	Logf   func(format string, args ...any)

	ln      net.Listener
	srv     *http.Server
	key     string // the one-time key of the start URL
	session string

	mu   sync.Mutex
	used bool

	subMu sync.Mutex
	subs  map[chan []byte]struct{}
}

func random() string {
	b := make([]byte, 24)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// Start listens on a loopback port and serves until ctx ends.
func (s *Server) Start(ctx context.Context) error {
	addr := s.Addr
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return fmt.Errorf("ui: Addr must be a literal loopback IP and port: %q", addr)
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	s.ln = ln
	if !s.Dev {
		s.key, s.session = random(), random()
	}
	s.subs = map[chan []byte]struct{}{}
	s.srv = &http.Server{Handler: s.handler(), ReadHeaderTimeout: 10 * time.Second}
	go s.srv.Serve(ln)
	go func() {
		<-ctx.Done()
		c, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		s.srv.Shutdown(c)
		cancel()
	}()
	return nil
}

// URL is the page to open in the web view. In production it works once.
func (s *Server) URL() string {
	if s.Dev {
		return fmt.Sprintf("http://%s/", s.ln.Addr())
	}
	return fmt.Sprintf("http://%s/?k=%s", s.ln.Addr(), s.key)
}

// Publish sends a shell event to every open event stream.
func (s *Server) Publish(typ string, data any) {
	b, err := json.Marshal(map[string]any{"type": typ, "data": data})
	if err != nil {
		return
	}
	s.subMu.Lock()
	defer s.subMu.Unlock()
	for ch := range s.subs {
		select {
		case ch <- b:
		default:
		}
	}
}

func (s *Server) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf("[ui] "+format, args...)
	}
}

const cookieName = "h2d_session"

func (s *Server) authorized(r *http.Request) bool {
	c, err := r.Cookie(cookieName)
	return err == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(s.session)) == 1
}

func (s *Server) handler() http.Handler {
	dev := s.Dev
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/events", s.events)
	mux.HandleFunc("/api/", s.proxy)
	mux.HandleFunc("GET /shell/info", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Shell.Info()) })
	mux.HandleFunc("POST /shell/{action}", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if len(body) == 0 {
			body = []byte("null")
		}
		out, err := s.Shell.Action(r.Context(), r.PathValue("action"), body)
		if err != nil {
			writeErr(w, http.StatusUnprocessableEntity, err)
			return
		}
		writeJSON(w, out)
	})
	files := http.FileServerFS(s.Assets)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		// single-page app: unknown paths get index.html
		if s.Assets != nil && r.URL.Path != "/" {
			if f, err := s.Assets.Open(strings.TrimPrefix(r.URL.Path, "/")); err == nil {
				f.Close()
				if strings.HasPrefix(r.URL.Path, "/assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				files.ServeHTTP(w, r)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		if dev {
			if s.Assets == nil || missingIndex(s.Assets) {
				http.Error(w, "UI assets not found. Open the Vite dev server or build the UI.", http.StatusNotFound)
				return
			}
		} else if s.Assets == nil {
			http.NotFound(w, r)
			return
		}
		http.ServeFileFS(w, r, s.Assets, "index.html")
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !dev && r.Host != s.ln.Addr().String() {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if dev {
			mux.ServeHTTP(w, r)
			return
		}
		if k := r.URL.Query().Get("k"); k != "" && r.URL.Path == "/" {
			s.mu.Lock()
			ok := !s.used && subtle.ConstantTimeCompare([]byte(k), []byte(s.key)) == 1
			if ok {
				s.used = true
			}
			s.mu.Unlock()
			if ok {
				http.SetCookie(w, &http.Cookie{Name: cookieName, Value: s.session, Path: "/",
					HttpOnly: true, SameSite: http.SameSiteStrictMode})
				http.Redirect(w, r, "/", http.StatusFound)
				return
			}
		}
		if !s.authorized(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func missingIndex(assets fs.FS) bool {
	info, err := fs.Stat(assets, "index.html")
	return errors.Is(err, fs.ErrNotExist) || (err == nil && info.IsDir())
}

// proxy passes /api/v1/... to the daemon's /v1/....
func (s *Server) proxy(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api")
	if !strings.HasPrefix(path, "/v1/") {
		http.NotFound(w, r)
		return
	}
	if r.URL.RawQuery != "" {
		path += "?" + r.URL.RawQuery
	}
	var body []byte
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		b, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
		if err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		body = b
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	out, err := s.Daemon.Raw(ctx, r.Method, path, body)
	if err != nil {
		var ie *ipc.Error
		if errors.As(err, &ie) {
			writeErr(w, ie.Status, errors.New(ie.Message))
			return
		}
		// no daemon: the front end shows the service screen
		writeErr(w, http.StatusBadGateway, fmt.Errorf("daemon: %w", err))
		return
	}
	if len(out) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(out)
}

// events streams the daemon's events and the shell's as server-sent
// events; while the daemon is unreachable it says so every few seconds
// and keeps trying.
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, errors.New("no streaming"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	ctx := r.Context()
	lines := make(chan []byte, 256)
	mine := make(chan []byte, 64)
	s.subMu.Lock()
	s.subs[mine] = struct{}{}
	s.subMu.Unlock()
	defer func() {
		s.subMu.Lock()
		delete(s.subs, mine)
		s.subMu.Unlock()
	}()
	q := ""
	if r.URL.RawQuery != "" {
		q = "?" + r.URL.RawQuery
	}
	go func() {
		for ctx.Err() == nil {
			err := s.Daemon.Events(ctx, "/v1/events"+q, func(line []byte) {
				select {
				case lines <- append([]byte(nil), line...):
				case <-ctx.Done():
				}
			})
			if ctx.Err() != nil {
				return
			}
			b, _ := json.Marshal(map[string]any{"type": "daemon", "data": map[string]any{"up": false, "error": err.Error()}})
			select {
			case lines <- b:
			case <-ctx.Done():
				return
			}
			select {
			case <-time.After(2 * time.Second):
			case <-ctx.Done():
				return
			}
		}
	}()
	io.WriteString(w, "retry: 2000\n\n")
	fl.Flush()
	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	for {
		var b []byte
		select {
		case <-ctx.Done():
			return
		case b = <-lines:
		case b = <-mine:
		case <-ping.C:
			io.WriteString(w, ": ping\n\n")
			fl.Flush()
			continue
		}
		fmt.Fprintf(w, "data: %s\n\n", b)
		fl.Flush()
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
}
