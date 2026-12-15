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
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"regexp"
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
	// Fallback: when Addr is taken, listen on the same IP with any port.
	// The web view keeps a page's storage (theme, language, the welcome
	// page seen …) by its origin, so the app asks for the same port each
	// time and takes another only when that one is busy.
	Fallback bool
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

	csp string // Content-Security-Policy of the page

	mu    sync.Mutex
	used  bool
	pages map[string]string // one-time keys of other windows: key -> page path

	subMu sync.Mutex
	subs  map[chan []byte]struct{}

	panels panels   // nodes' own web panels open in the app (panels.go)
	webs   webPages // sites opened through a node (webpages.go)
	remote remotes  // sign-ins to nodes (remote.go)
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
	if err != nil && s.Fallback {
		ln, err = net.Listen("tcp", net.JoinHostPort(host, "0"))
	}
	if err != nil {
		return err
	}
	s.ln = ln
	if !s.Dev {
		s.key, s.session = random(), random()
	}
	s.subs = map[chan []byte]struct{}{}
	s.csp = pagePolicy(s.Assets)
	// Requests (event streams above all) end with the server: their
	// context is cancelled before shutting down, and connections still
	// open when the grace period ends are closed.
	base, cancelBase := context.WithCancel(context.Background())
	s.srv = &http.Server{Handler: s.handler(), ReadHeaderTimeout: 10 * time.Second,
		BaseContext: func(net.Listener) context.Context { return base }}
	go s.srv.Serve(ln)
	go func() {
		<-ctx.Done()
		cancelBase()
		s.panels.closeAll()
		s.closeAllWeb()
		c, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		if s.srv.Shutdown(c) != nil {
			s.srv.Close()
		}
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

// PageURL is a start URL for another window of the app that opens path
// (such as "/tray"). Each one works once, like URL.
func (s *Server) PageURL(path string) string {
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		path = "/"
	}
	if s.Dev {
		return fmt.Sprintf("http://%s%s", s.ln.Addr(), path)
	}
	k := random()
	s.mu.Lock()
	if s.pages == nil {
		s.pages = map[string]string{}
	}
	s.pages[k] = path
	s.mu.Unlock()
	return fmt.Sprintf("http://%s/?k=%s", s.ln.Addr(), k)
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
	s.panelRoutes(mux)
	s.remoteRoutes(mux)
	s.webRoutes(mux)
	mux.HandleFunc("GET /shell/info", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Shell.Info()) })
	mux.HandleFunc("POST /shell/{action}", func(w http.ResponseWriter, r *http.Request) {
		body, err := readBody(w, r, 1<<20)
		if err != nil { // an incomplete request runs nothing
			writeErr(w, bodyStatus(err), err)
			return
		}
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
		if s.csp != "" {
			w.Header().Set("Content-Security-Policy", s.csp)
		}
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
		// The cookie is not tied to the port (RFC 6265 8.5): requests
		// with effects must also come from this origin.
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !s.sameOrigin(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if k := r.URL.Query().Get("k"); k != "" && r.URL.Path == "/" {
			s.mu.Lock()
			ok, to := !s.used && subtle.ConstantTimeCompare([]byte(k), []byte(s.key)) == 1, "/"
			if ok {
				s.used = true
			} else if p, found := s.pages[k]; found {
				ok, to = true, p
				delete(s.pages, k)
			}
			s.mu.Unlock()
			if ok {
				// kept on disk, not in memory only: when the web view's
				// browser process fails, the window is rebuilt and loads its
				// page again with the stored cookies (a session cookie is gone
				// then, and every request would be refused). The value is new
				// at each start of the app, so a stored one outlives nothing.
				http.SetCookie(w, &http.Cookie{Name: cookieName, Value: s.session, Path: "/",
					MaxAge: 7 * 24 * 3600, HttpOnly: true, SameSite: http.SameSiteStrictMode})
				http.Redirect(w, r, to, http.StatusFound)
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

// sameOrigin: the request's Origin (when the browser sends one) is this
// server, and the fetch metadata does not mark it cross-site.
func (s *Server) sameOrigin(r *http.Request) bool {
	if o := r.Header.Get("Origin"); o != "" && o != "http://"+s.ln.Addr().String() {
		return false
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
		return true
	}
	return false
}

// readBody reads at most limit bytes of the request body; a longer or
// broken body is an error.
func readBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	return io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
}

func bodyStatus(err error) int {
	var mb *http.MaxBytesError
	if errors.As(err, &mb) {
		return http.StatusRequestEntityTooLarge
	}
	return http.StatusBadRequest
}

// proxy passes /api/v1/... to the daemon's /v1/..., keeping the path's
// escaping (a gateway name may hold reserved characters).
func (s *Server) proxy(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.EscapedPath(), "/api")
	if !strings.HasPrefix(path, "/v1/") {
		http.NotFound(w, r)
		return
	}
	if r.URL.RawQuery != "" {
		path += "?" + r.URL.RawQuery
	}
	var body []byte
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		b, err := readBody(w, r, 8<<20)
		if err != nil {
			writeErr(w, bodyStatus(err), err)
			return
		}
		body = b
	}
	// Control answers (an invite code among them) are never cached.
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	out, header, err := s.Daemon.RawHeader(ctx, r.Method, path, body)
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
	// an image (a program's icon) keeps its type and may be cached
	if ct := header.Get("Content-Type"); strings.HasPrefix(ct, "image/") {
		w.Header().Set("Content-Type", ct)
		if cc := header.Get("Cache-Control"); cc != "" {
			w.Header().Set("Cache-Control", cc)
		}
		w.Write(out)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(out)
}

// events streams the daemon's events and the shell's as server-sent
// events; while the daemon is unreachable it says so every few seconds
// and keeps trying.
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	lines := make(chan []byte, 256)
	mine := make(chan []byte, 64)
	s.subMu.Lock()
	if len(s.subs) >= maxStreams {
		s.subMu.Unlock()
		writeErr(w, http.StatusServiceUnavailable, errors.New("too many event streams"))
		return
	}
	s.subs[mine] = struct{}{}
	s.subMu.Unlock()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	rc := http.NewResponseController(w)
	// send writes one chunk; a reader that stops reading ends the stream.
	send := func(chunk string) bool {
		rc.SetWriteDeadline(time.Now().Add(writeTimeout))
		if _, err := io.WriteString(w, chunk); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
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
	if !send("retry: 2000\n\n") {
		return
	}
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
			if !send(": ping\n\n") {
				return
			}
			continue
		}
		if !send("data: " + string(b) + "\n\n") {
			return
		}
	}
}

const (
	maxStreams   = 16
	writeTimeout = 10 * time.Second
)

// pagePolicy is the page's Content-Security-Policy: its own files only,
// plus the inline scripts index.html carries (by hash).
func pagePolicy(assets fs.FS) string {
	script := "'self'"
	if assets != nil {
		if b, err := fs.ReadFile(assets, "index.html"); err == nil {
			for _, m := range inlineScript.FindAllSubmatch(b, -1) {
				sum := sha256.Sum256(m[1])
				script += " 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
			}
		}
	}
	return "default-src 'self'; script-src " + script + "; style-src 'self' 'unsafe-inline'; " +
		"img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
		"form-action 'none'; frame-ancestors 'none'; " +
		// nodes' panels, each on a loopback port of its own (panels.go)
		"frame-src http://127.0.0.1:*"
}

var inlineScript = regexp.MustCompile(`(?s)<script>(.*?)</script>`)

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
}
