// Package ipc is the daemon's local control channel: HTTP with JSON on a
// unix socket (macOS, and Windows 10 1803 or later), for the user
// interface and the command-line tool. Who may connect is decided by the
// socket's permissions and, where the system reports it, the peer's
// credentials (Authorize). The routes are the daemon's (package api);
// this package carries them.
package ipc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const maxEventLineBytes = 16 << 20

// Server serves a handler on a unix socket.
type Server struct {
	Path    string
	Handler http.Handler
	Logf    func(format string, args ...any)
	// Allow lists the accounts that may use the socket besides the
	// system itself (SYSTEM and Administrators on Windows, root on
	// macOS): Windows SIDs or macOS user IDs.
	Allow []string

	srv       *http.Server
	ln        net.Listener
	cancel    context.CancelFunc
	closeOnce sync.Once
	closeErr  error
}

// DefaultPath is the socket path for this system.
func DefaultPath() string { return defaultPath() }

// Listen creates the socket (replacing a stale one) with restricted
// permissions. It must succeed once before Serve or Close is called.
func (s *Server) Listen() error {
	if s.srv != nil {
		return errors.New("ipc: server already initialized")
	}
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o755); err != nil {
		return err
	}
	os.Remove(s.Path) // a stale socket from a previous run
	ln, err := net.Listen("unix", s.Path)
	if err != nil {
		return err
	}
	if err := restrict(s.Path, s.Allow); err != nil {
		ln.Close()
		os.Remove(s.Path)
		return fmt.Errorf("ipc: restrict %s: %w", s.Path, err)
	}
	s.ln = &authListener{Listener: ln, allow: s.Allow, logf: s.logf}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.srv = &http.Server{
		Handler:           s.Handler,
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	return nil
}

func (s *Server) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf("[ipc] "+format, args...)
	}
}

// Serve answers requests until Close.
func (s *Server) Serve() error {
	if s.srv == nil {
		return errors.New("ipc: Listen must succeed before Serve")
	}
	err := s.srv.Serve(s.ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// Close cancels request contexts, stops serving, and removes the socket.
// It force-closes remaining connections if graceful shutdown times out.
func (s *Server) Close() error {
	if s.srv == nil {
		return nil
	}
	s.closeOnce.Do(func() {
		s.cancel()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		s.closeErr = s.srv.Shutdown(ctx)
		if s.closeErr != nil {
			_ = s.srv.Close()
		}
		// Shutdown does not own the listener if Serve has not started.
		if err := s.ln.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
			s.closeErr = errors.Join(s.closeErr, err)
		}
	})
	return s.closeErr
}

// authListener drops connections whose peer authorize refuses.
type authListener struct {
	net.Listener
	allow []string
	logf  func(format string, args ...any)
}

func (l *authListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if err := authorize(c, l.allow); err != nil {
			l.logf("refused a client: %v", err)
			c.Close()
			continue
		}
		return c, nil
	}
}

// Client talks to a daemon's socket.
type Client struct {
	HTTP *http.Client
	// stream: the same transport without a timeout, for event streams.
	stream *http.Client
	dial   func(ctx context.Context) (net.Conn, error)
}

// NewClient returns a client for the socket at path.
func NewClient(path string) *Client {
	dial := func(ctx context.Context) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "unix", path)
	}
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return dial(ctx) },
	}
	return &Client{HTTP: &http.Client{Timeout: 30 * time.Second, Transport: tr}, stream: &http.Client{Transport: tr}, dial: dial}
}

// Upgrade sends GET path asking to switch to protocol and returns the
// connection after the daemon's 101: a raw two-way stream. A refusal is
// an *Error carrying the daemon's message.
func (c *Client) Upgrade(ctx context.Context, path, protocol string) (net.Conn, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, err
	}
	if dl, ok := ctx.Deadline(); ok {
		conn.SetDeadline(dl)
	}
	req := "GET " + path + " HTTP/1.1\r\nHost: hy2scaled\r\nConnection: Upgrade\r\nUpgrade: " + protocol + "\r\n\r\n"
	if _, err := io.WriteString(conn, req); err != nil {
		conn.Close()
		return nil, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		conn.Close()
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		defer conn.Close()
		return nil, readError(resp)
	}
	conn.SetDeadline(time.Time{})
	return &bufferedConn{Conn: conn, r: br}, nil
}

// bufferedConn reads what the reader already holds first.
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(b []byte) (int, error) { return c.r.Read(b) }

// Error is a refusal from the daemon: the HTTP status and its message.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string {
	return fmt.Sprintf("%d %s: %s", e.Status, http.StatusText(e.Status), e.Message)
}

// Do sends a request; in (when not nil) is sent as JSON, a JSON answer
// is decoded into out (when not nil). A status of 400 or above is an
// *Error carrying the daemon's message.
func (c *Client) Do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://hy2scaled"+path, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return readError(resp)
	}
	if out == nil {
		io.Copy(io.Discard, resp.Body)
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// Raw sends a request with a raw body and returns the raw answer (the
// user interface's bridge passes JSON through unchanged).
func (c *Client) Raw(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	out, _, err := c.RawHeader(ctx, method, path, body)
	return out, err
}

// RawHeader is Raw that also returns the answer's headers (an image's
// type and caching, for one).
func (c *Client) RawHeader(ctx context.Context, method, path string, body []byte) ([]byte, http.Header, error) {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://hy2scaled"+path, rd)
	if err != nil {
		return nil, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, nil, readError(resp)
	}
	out, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	return out, resp.Header, err
}

func readError(resp *http.Response) error {
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	var e struct {
		Error string `json:"error"`
	}
	msg := string(bytes.TrimSpace(b))
	if json.Unmarshal(b, &e) == nil && e.Error != "" {
		msg = e.Error
	}
	return &Error{Status: resp.StatusCode, Message: msg}
}

// Get fetches path (e.g. "/v1/status") into v.
func (c *Client) Get(path string, v any) error {
	return c.Do(context.Background(), http.MethodGet, path, nil, v)
}

// Events reads an event stream (newline-delimited JSON) until ctx ends
// or the daemon closes it, calling fn with each line. The frame limit
// leaves room for larger non-log events and for the daemon's 16 KiB log
// messages (up to six encoded bytes per raw byte, plus frame metadata).
func (c *Client) Events(ctx context.Context, path string, fn func(line []byte)) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://hy2scaled"+path, nil)
	if err != nil {
		return err
	}
	resp, err := c.stream.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return readError(resp)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64<<10), maxEventLineBytes)
	for sc.Scan() {
		if len(sc.Bytes()) > 0 {
			fn(sc.Bytes())
		}
	}
	if err := sc.Err(); err != nil {
		return err
	}
	return io.EOF
}
