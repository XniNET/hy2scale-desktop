// Package ipc is the daemon's local control channel: HTTP with JSON on a
// unix socket (macOS, and Windows 10 1803 or later), for the user
// interface and the command-line tool. Who may connect is decided by the
// socket's permissions and, where the system reports it, the peer's
// credentials (Authorize).
//
//	GET /v1/status   gateways, capture set, reconcile counters
//	GET /v1/tree     the node tree as the client sees it
//	GET /v1/config   the configuration in effect
//	PUT /v1/config   apply a new configuration (hot reload)
package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// Backend is what the daemon exposes.
type Backend interface {
	Status() any
	Tree() any
	Config() any
	// Reload validates and applies a configuration given as JSON.
	Reload(body []byte) error
}

// Server serves the control API on a unix socket.
type Server struct {
	Path    string
	Backend Backend
	Logf    func(format string, args ...any)

	srv *http.Server
	ln  net.Listener
}

// DefaultPath is the socket path for this system.
func DefaultPath() string { return defaultPath() }

// Listen creates the socket (replacing a stale one) with restricted
// permissions.
func (s *Server) Listen() error {
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o755); err != nil {
		return err
	}
	os.Remove(s.Path) // a stale socket from a previous run
	ln, err := net.Listen("unix", s.Path)
	if err != nil {
		return err
	}
	if err := restrict(s.Path); err != nil {
		ln.Close()
		os.Remove(s.Path)
		return fmt.Errorf("ipc: restrict %s: %w", s.Path, err)
	}
	s.ln = &authListener{Listener: ln, logf: s.logf}
	return nil
}

func (s *Server) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf("[ipc] "+format, args...)
	}
}

// Serve answers requests until Close.
func (s *Server) Serve() error {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/status", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Backend.Status()) })
	mux.HandleFunc("GET /v1/tree", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Backend.Tree()) })
	mux.HandleFunc("GET /v1/config", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.Backend.Config()) })
	mux.HandleFunc("PUT /v1/config", func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := s.Backend.Reload(body); err != nil {
			http.Error(w, err.Error(), http.StatusUnprocessableEntity)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	s.srv = &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	err := s.srv.Serve(s.ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// Close stops serving and removes the socket.
func (s *Server) Close() error {
	var err error
	if s.srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		err = s.srv.Shutdown(ctx)
		cancel()
	}
	os.Remove(s.Path)
	return err
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.Encode(v)
}

// authListener drops connections whose peer Authorize refuses.
type authListener struct {
	net.Listener
	logf func(format string, args ...any)
}

func (l *authListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if err := Authorize(c); err != nil {
			l.logf("refused a client: %v", err)
			c.Close()
			continue
		}
		return c, nil
	}
}

// Client talks to a daemon's socket.
type Client struct{ HTTP *http.Client }

// NewClient returns a client for the socket at path.
func NewClient(path string) *Client {
	return &Client{HTTP: &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", path)
		},
	}}}
}

// Get fetches path (e.g. "/v1/status") into v.
func (c *Client) Get(path string, v any) error {
	resp, err := c.HTTP.Get("http://hy2scaled" + path)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("%s: %s", resp.Status, b)
	}
	return json.NewDecoder(resp.Body).Decode(v)
}

// PutConfig sends a configuration (JSON) for hot reload.
func (c *Client) PutConfig(body []byte) error {
	req, _ := http.NewRequest(http.MethodPut, "http://hy2scaled/v1/config", bytesReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		b, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("%s: %s", resp.Status, b)
	}
	return nil
}
