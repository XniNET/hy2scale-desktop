package uiserver

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A node's remote dialog (hy2scale's RemoteModal): this device signs in to
// the node once, by the node's relay trust or a password, and keeps the
// session token here (never in the page) while it is in use: remoteTTL
// past its last use (a dialog operation, a request of the node's panel).
// A node that forgets it (a restart) is signed in to again the same way,
// without asking. The node's panel and the dialog's operations (its version, a restart, an upgrade from
// GitHub, a binary pushed from a local file) all use it. Every request
// goes over the node's management stream (the daemon's GET /v1/manage).

const (
	// a session ends this long after its last use
	remoteTTL = 30 * time.Minute
	// a pushed binary: hy2scale's own upload limit
	maxPush = 200 << 20
)

type remoteSession struct {
	Path    string `json:"path"`
	Via     string `json:"via"` // trust | password
	Expires int64  `json:"expires"`
	token   string
	// how to sign in again: the login body (a password's digest), nil for trust
	login []byte
}

type remotes struct {
	mu sync.Mutex
	m  map[string]*remoteSession
}

func (rs *remotes) get(path string) *remoteSession {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	s := rs.m[path]
	if s != nil && time.Now().Unix() >= s.Expires {
		delete(rs.m, path)
		return nil
	}
	return s
}

// touch moves a live session's end to remoteTTL from now.
func (rs *remotes) touch(path string) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if s := rs.m[path]; s != nil && time.Now().Unix() < s.Expires {
		s.Expires = time.Now().Add(remoteTTL).Unix()
	}
}

func (rs *remotes) set(path, via, token string, login []byte) *remoteSession {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if rs.m == nil {
		rs.m = map[string]*remoteSession{}
	}
	s := &remoteSession{Path: path, Via: via, Expires: time.Now().Add(remoteTTL).Unix(), token: token, login: login}
	rs.m[path] = s
	return s
}

func (rs *remotes) drop(path string) *remoteSession {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	s := rs.m[path]
	delete(rs.m, path)
	return s
}

// nodeCall sends one request to the node at path over a management stream
// and returns its status and (bounded) body.
func (s *Server) nodeCall(ctx context.Context, path, method, remotePath, token string, body io.Reader, contentType string, size int64) (int, []byte, error) {
	conn, err := s.Daemon.Upgrade(ctx, "/v1/manage?path="+url.QueryEscape(path), manageUpgrade)
	if err != nil {
		return 0, nil, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	req, _ := http.NewRequest(method, "http://"+panelHost+remotePath, body)
	req.Host = panelHost
	req.Header.Set("X-Hy2scale-Proxy", "true")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if size >= 0 && body != nil {
		req.ContentLength = size
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Close = true
	// the node may answer before reading all of a large body (a refusal)
	werr := make(chan error, 1)
	go func() { werr <- req.Write(conn) }()
	resp, err := http.ReadResponse(bufio.NewReader(conn), req)
	if err != nil {
		if we := <-werr; we != nil {
			return 0, nil, we
		}
		return 0, nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, b, nil
}

// nodeToken posts to one of the node's sign-in paths and returns its token.
func (s *Server) nodeToken(ctx context.Context, path, remotePath string, body []byte) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	code, b, err := s.nodeCall(ctx, path, http.MethodPost, remotePath, "", rd, "application/json", int64(len(body)))
	if err != nil {
		return "", err
	}
	if code != http.StatusOK {
		return "", &statusError{code, strings.TrimSpace(string(b))}
	}
	var out struct {
		Token string `json:"token"`
	}
	if json.Unmarshal(b, &out) != nil || out.Token == "" {
		return "", errors.New("no token in the node's answer")
	}
	return out.Token, nil
}

// trustSession signs in by the node's relay trust (no password).
func (s *Server) trustSession(ctx context.Context, path string) (*remoteSession, error) {
	tok, err := s.nodeToken(ctx, path, "/scale/api/relay-passthrough-token", nil)
	if err != nil {
		return nil, err
	}
	return s.remote.set(path, "trust", tok, nil), nil
}

// passwordSession signs in with a password (sent as hy2scale's page sends it: its SHA-256).
func (s *Server) passwordSession(ctx context.Context, path, user, password string) (*remoteSession, error) {
	sum := sha256.Sum256([]byte(password))
	in, _ := json.Marshal(map[string]string{"username": user, "password": hex.EncodeToString(sum[:])})
	tok, err := s.nodeToken(ctx, path, "/scale/api/login", in)
	if err != nil {
		return nil, err
	}
	return s.remote.set(path, "password", tok, in), nil
}

// renew signs in again the way rs was (the node forgot its token).
func (s *Server) renew(ctx context.Context, rs *remoteSession) (*remoteSession, error) {
	if rs.login == nil {
		return s.trustSession(ctx, rs.Path)
	}
	tok, err := s.nodeToken(ctx, rs.Path, "/scale/api/login", rs.login)
	if err != nil {
		return nil, err
	}
	return s.remote.set(rs.Path, "password", tok, rs.login), nil
}

// remoteAPI: the node API paths the dialog may call, and how.
var remoteAPI = map[string]string{
	"system/arch":      http.MethodGet,
	"node":             http.MethodGet,
	"system/restart":   http.MethodPost,
	"upgrade/check":    http.MethodGet,
	"upgrade/download": http.MethodPost,
	"upgrade/status":   http.MethodGet,
	"upgrade/apply":    http.MethodPost,
}

func (s *Server) remoteRoutes(mux *http.ServeMux) {
	pathOf := func(w http.ResponseWriter, r *http.Request) (string, bool) {
		p := strings.TrimSpace(r.URL.Query().Get("path"))
		if p == "" {
			writeErr(w, http.StatusBadRequest, errors.New("a node path is required"))
			return "", false
		}
		return p, true
	}
	fail := func(w http.ResponseWriter, err error) {
		var se *statusError
		if errors.As(err, &se) {
			// a node's 401 is not the app's: told as a refusal
			code := se.code
			if code == http.StatusUnauthorized {
				code = http.StatusForbidden
			}
			writeErr(w, code, errors.New(se.msg))
			return
		}
		writeErr(w, http.StatusBadGateway, err)
	}
	// the session: a live one, else (auto=1) the node's relay trust
	mux.HandleFunc("GET /remote/session", func(w http.ResponseWriter, r *http.Request) {
		p, ok := pathOf(w, r)
		if !ok {
			return
		}
		if rs := s.remote.get(p); rs != nil {
			writeJSON(w, rs)
			return
		}
		if r.URL.Query().Get("auto") == "1" {
			if rs, err := s.trustSession(r.Context(), p); err == nil {
				writeJSON(w, rs)
				return
			}
		}
		writeJSON(w, map[string]any{"path": p})
	})
	mux.HandleFunc("POST /remote/session", func(w http.ResponseWriter, r *http.Request) {
		p, ok := pathOf(w, r)
		if !ok {
			return
		}
		var req struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		body, err := readBody(w, r, 64<<10)
		if err == nil {
			err = json.Unmarshal(body, &req)
		}
		if err != nil || req.Username == "" {
			writeErr(w, http.StatusBadRequest, errors.New("a username and password are required"))
			return
		}
		rs, err := s.passwordSession(r.Context(), p, req.Username, req.Password)
		if err != nil {
			var se *statusError
			if errors.As(err, &se) && se.code == http.StatusUnauthorized {
				writeErr(w, http.StatusUnauthorized, errors.New("wrong username or password"))
				return
			}
			fail(w, err)
			return
		}
		writeJSON(w, rs)
	})
	mux.HandleFunc("DELETE /remote/session", func(w http.ResponseWriter, r *http.Request) {
		p, ok := pathOf(w, r)
		if !ok {
			return
		}
		if rs := s.remote.drop(p); rs != nil {
			// the node's session ends too
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			s.nodeCall(ctx, p, http.MethodPost, "/scale/api/logout", rs.token, nil, "", -1)
			cancel()
		}
		w.WriteHeader(http.StatusNoContent)
	})
	// one of the node's API calls with the session (remoteAPI); the answer
	// is the node's, its status in X-Node-Status (a 401 ends the session)
	mux.HandleFunc("POST /remote/call", func(w http.ResponseWriter, r *http.Request) {
		p, ok := pathOf(w, r)
		if !ok {
			return
		}
		api := r.URL.Query().Get("api")
		method, known := remoteAPI[api]
		if !known {
			writeErr(w, http.StatusBadRequest, errors.New("unknown node call"))
			return
		}
		rs := s.remote.get(p)
		if rs == nil {
			writeErr(w, http.StatusForbidden, errors.New("not signed in to this node"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		var body io.Reader
		if method == http.MethodPost {
			body = strings.NewReader("{}")
		}
		code, b, err := s.nodeCall(ctx, p, method, "/scale/api/"+api, rs.token, body, "application/json", 2)
		if err == nil && code == http.StatusUnauthorized {
			// the node forgot the session (it restarted): signed in again as before
			if nrs, rerr := s.renew(ctx, rs); rerr == nil {
				if method == http.MethodPost {
					body = strings.NewReader("{}")
				}
				code, b, err = s.nodeCall(ctx, p, method, "/scale/api/"+api, nrs.token, body, "application/json", 2)
			}
		}
		if err != nil {
			fail(w, err)
			return
		}
		if code == http.StatusUnauthorized {
			s.remote.drop(p)
		} else {
			s.remote.touch(p)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Node-Status", strconv.Itoa(code))
		if code != http.StatusOK && !json.Valid(b) {
			b, _ = json.Marshal(map[string]string{"error": strings.TrimSpace(string(b))})
		}
		if len(b) == 0 {
			b = []byte("null")
		}
		w.Write(b)
	})
	// a binary pushed from a local file: a release archive (gzipped tar)
	// goes as it is, a bare binary is packed as one; the node checks its
	// platform and signature (409 for an unofficial one on an official
	// node: allow=1 to install it anyway), installs it and restarts
	mux.HandleFunc("POST /remote/push", func(w http.ResponseWriter, r *http.Request) {
		p, ok := pathOf(w, r)
		if !ok {
			return
		}
		rs := s.remote.get(p)
		if rs == nil {
			writeErr(w, http.StatusForbidden, errors.New("not signed in to this node"))
			return
		}
		if r.ContentLength <= 0 || r.ContentLength > maxPush {
			writeErr(w, http.StatusRequestEntityTooLarge, errors.New("the file must be 1 byte to 200 MB"))
			return
		}
		in := bufio.NewReaderSize(io.LimitReader(r.Body, r.ContentLength), 64<<10)
		head, _ := in.Peek(2)
		var body io.Reader = in
		size := r.ContentLength
		if !(len(head) == 2 && head[0] == 0x1f && head[1] == 0x8b) {
			// a bare binary: hy2scale's own archive layout ("hy2scale")
			pr, pw := io.Pipe()
			go func() { pw.CloseWithError(packBinary(pw, in, r.ContentLength)) }()
			body, size = pr, -1
		}
		target := "/scale/api/upgrade"
		if r.URL.Query().Get("allow") == "1" {
			target += "?allow_unofficial=1"
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Minute)
		defer cancel()
		code, b, err := s.nodeCall(ctx, p, http.MethodPost, target, rs.token, body, "application/gzip", size)
		if err != nil {
			fail(w, err)
			return
		}
		out := map[string]any{"ok": code == http.StatusOK, "status": code, "message": strings.TrimSpace(string(b))}
		var un struct {
			Error  string `json:"error"`
			Reason string `json:"reason"`
		}
		if code == http.StatusConflict && json.Unmarshal(b, &un) == nil && un.Error == "unofficial" {
			out["unofficial"] = true
			out["message"] = un.Reason
		}
		if code == http.StatusUnauthorized {
			s.remote.drop(p)
		} else {
			s.remote.touch(p)
		}
		s.logf("pushed a binary (%d bytes) to %s: %d", r.ContentLength, p, code)
		writeJSON(w, out)
	})
}

// packBinary writes a bare binary of size bytes as an upgrade archive: a
// gzipped tar holding "hy2scale".
func packBinary(w io.Writer, bin io.Reader, size int64) error {
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	err := tw.WriteHeader(&tar.Header{Name: "hy2scale", Mode: 0o755, Size: size, ModTime: time.Now(), Typeflag: tar.TypeReg})
	if err == nil {
		_, err = io.CopyN(tw, bin, size)
	}
	if err == nil {
		err = tw.Close()
	}
	if err == nil {
		err = gz.Close()
	}
	return err
}
