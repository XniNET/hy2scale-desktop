package uiserver

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/ipc"
)

// A panel is a node's own web panel (hy2scale's) opened in the app: a
// loopback server of its own, so the panel has its own origin (its
// storage and sign-in are its own, its scripts cannot read the app's
// page), forwarding every request over the node's management stream
// (the daemon's GET /v1/manage). The page frames it.
type panel struct {
	ID     string `json:"id"`
	Path   string `json:"path"`
	URL    string `json:"url"` // the address to open (carries a one-time key)
	Opened int64  `json:"opened"`
	// Login: the node wants signing in (no relay trust for this device):
	// the page asks for credentials (POST /panels/login) before opening
	Login bool `json:"login,omitempty"`

	base  string // the panel's own base on its server: /remote/<id>
	entry string // URL without a hand-off
	// Home: the panel's address once entered (its cookie admits the page):
	// a page that reloads opens its panels again here
	Home string `json:"home"`

	daemon *ipc.Client
	ln     net.Listener
	srv    *http.Server
	secret string

	mu      sync.Mutex
	key     string // one-time key of URL ("" once used)
	keyUsed bool
}

const (
	maxPanels     = 16
	panelCookie   = "h2p_" // + panel id
	manageUpgrade = "hy2scale-manage"
	// the address the node's panel believes it is served at (as
	// hy2scale's own proxy does); its pages live under /scale
	panelHost = "127.0.0.1:5565"
)

type panels struct {
	mu   sync.Mutex
	open map[string]*panel
}

func (s *Server) panelRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /panels", func(w http.ResponseWriter, r *http.Request) {
		// the panels the page opened (not one still waiting for sign-in)
		var out []*panel
		for _, p := range s.panels.list() {
			p.mu.Lock()
			entered := p.keyUsed
			p.mu.Unlock()
			if entered {
				out = append(out, p)
			}
		}
		writeJSON(w, nonNilPanels(out))
	})
	mux.HandleFunc("POST /panels/open", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Path string `json:"path"`
		}
		body, err := readBody(w, r, 64<<10)
		if err == nil {
			err = json.Unmarshal(body, &req)
		}
		if err != nil || strings.TrimSpace(req.Path) == "" {
			writeErr(w, http.StatusBadRequest, errors.New("a node path is required"))
			return
		}
		p, err := s.openPanel(r.Context(), strings.TrimSpace(req.Path))
		if err != nil {
			var ie *ipc.Error
			if errors.As(err, &ie) {
				writeErr(w, ie.Status, errors.New(ie.Message))
				return
			}
			writeErr(w, http.StatusBadGateway, err)
			return
		}
		writeJSON(w, p)
	})
	mux.HandleFunc("POST /panels/login", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Password string `json:"password"`
		}
		body, err := readBody(w, r, 64<<10)
		if err == nil {
			err = json.Unmarshal(body, &req)
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		s.panels.mu.Lock()
		p := s.panels.open[req.ID]
		s.panels.mu.Unlock()
		if p == nil {
			writeErr(w, http.StatusNotFound, errors.New("no such panel"))
			return
		}
		// hy2scale's sign-in takes the password's SHA-256, as its page sends it
		sum := sha256.Sum256([]byte(req.Password))
		in, _ := json.Marshal(map[string]string{"username": req.Username, "password": hex.EncodeToString(sum[:])})
		tok, err := p.token(r.Context(), "/scale/api/login", in)
		var se *statusError
		if errors.As(err, &se) {
			writeErr(w, se.code, errors.New(se.msg))
			return
		}
		if err != nil {
			writeErr(w, http.StatusBadGateway, err)
			return
		}
		writeJSON(w, map[string]string{"url": p.entry + "#tok=" + url.QueryEscape(tok)})
	})
	mux.HandleFunc("POST /panels/close", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID string `json:"id"`
		}
		body, err := readBody(w, r, 64<<10)
		if err == nil {
			err = json.Unmarshal(body, &req)
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		s.panels.close(req.ID)
		w.WriteHeader(http.StatusNoContent)
	})
}

// openPanel checks the node answers its management stream, then serves
// its panel on a new loopback port.
func (s *Server) openPanel(ctx context.Context, path string) (*panel, error) {
	s.panels.mu.Lock()
	n := len(s.panels.open)
	s.panels.mu.Unlock()
	if n >= maxPanels {
		return nil, fmt.Errorf("at most %d panels are open", maxPanels)
	}
	// the daemon refuses here what it would refuse on every request
	// (a restricted gateway, a path off the nested rules, no route)
	probe, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	c, err := s.Daemon.Upgrade(probe, "/v1/manage?path="+url.QueryEscape(path), manageUpgrade)
	if err != nil {
		return nil, err
	}
	c.Close()
	host, _, _ := net.SplitHostPort(s.ln.Addr().String())
	ln, err := net.Listen("tcp", net.JoinHostPort(host, "0"))
	if err != nil {
		return nil, err
	}
	p := &panel{ID: random()[:12], Path: path, Opened: time.Now().Unix(), daemon: s.Daemon, ln: ln,
		secret: random(), key: random()}
	// a base with /remote/ in it: the panel then asks the node for a
	// session itself when it trusts this device (relay passthrough), as
	// in hy2scale's own remote view
	p.base = "/remote/" + p.ID
	p.entry = "http://" + ln.Addr().String() + p.base + "/?k=" + p.key
	p.Home = "http://" + ln.Addr().String() + p.base + "/"
	p.srv = &http.Server{Handler: p, ReadHeaderTimeout: 10 * time.Second}
	go p.srv.Serve(ln)
	// signed in already when the node trusts this device; the token is
	// handed to the panel in the address's fragment (never sent)
	if tok, err := p.token(ctx, "/scale/api/relay-passthrough-token", nil); err == nil {
		p.URL = p.entry + "#tok=" + url.QueryEscape(tok)
	} else {
		p.URL, p.Login = p.entry, true
	}
	s.panels.mu.Lock()
	if s.panels.open == nil {
		s.panels.open = map[string]*panel{}
	}
	s.panels.open[p.ID] = p
	s.panels.mu.Unlock()
	s.logf("panel %s: %s on %s", p.ID, path, ln.Addr())
	return p, nil
}

func (ps *panels) list() []*panel {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	out := make([]*panel, 0, len(ps.open))
	for _, p := range ps.open {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Opened < out[j].Opened })
	return out
}

func (ps *panels) close(id string) {
	ps.mu.Lock()
	p := ps.open[id]
	delete(ps.open, id)
	ps.mu.Unlock()
	if p != nil {
		p.srv.Close()
	}
}

func (ps *panels) closeAll() {
	ps.mu.Lock()
	open := ps.open
	ps.open = nil
	ps.mu.Unlock()
	for _, p := range open {
		p.srv.Close()
	}
}

func (p *panel) cookieName() string { return panelCookie + p.ID }

type statusError struct {
	code int
	msg  string
}

func (e *statusError) Error() string { return fmt.Sprintf("%d %s", e.code, e.msg) }

// token POSTs body to the node's remotePath over one management stream
// and returns the "token" of its answer; a refusal is a *statusError.
func (p *panel) token(ctx context.Context, remotePath string, body []byte) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	conn, err := p.daemon.Upgrade(ctx, "/v1/manage?path="+url.QueryEscape(p.Path), manageUpgrade)
	if err != nil {
		return "", err
	}
	defer conn.Close()
	if dl, ok := ctx.Deadline(); ok {
		conn.SetDeadline(dl)
	}
	req, _ := http.NewRequest(http.MethodPost, "http://"+panelHost+remotePath, strings.NewReader(string(body)))
	req.Host = panelHost
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Hy2scale-Proxy", "true")
	req.Close = true
	if err := req.Write(conn); err != nil {
		return "", err
	}
	resp, err := http.ReadResponse(bufio.NewReader(conn), req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return "", &statusError{resp.StatusCode, strings.TrimSpace(string(b))}
	}
	var out struct {
		Token string `json:"token"`
	}
	if json.Unmarshal(b, &out) != nil || out.Token == "" {
		return "", errors.New("no token in the node's answer")
	}
	return out.Token, nil
}

// remotePath: where a request to the panel's server goes on the node
// (the panel's base is the node's /scale).
func (p *panel) remotePath(escaped string) string {
	if escaped == p.base || strings.HasPrefix(escaped, p.base+"/") {
		return "/scale" + strings.TrimPrefix(escaped, p.base)
	}
	return escaped
}

func (p *panel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != p.ln.Addr().String() {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if k := r.URL.Query().Get("k"); k != "" {
		p.mu.Lock()
		ok := !p.keyUsed && subtle.ConstantTimeCompare([]byte(k), []byte(p.key)) == 1
		if ok {
			p.keyUsed = true
		}
		p.mu.Unlock()
		if ok {
			http.SetCookie(w, &http.Cookie{Name: p.cookieName(), Value: p.secret, Path: "/",
				HttpOnly: true, SameSite: http.SameSiteStrictMode})
			q := r.URL.Query()
			q.Del("k")
			to := r.URL.EscapedPath()
			if len(q) > 0 {
				to += "?" + q.Encode()
			}
			http.Redirect(w, r, to, http.StatusFound)
			return
		}
	}
	if c, err := r.Cookie(p.cookieName()); err != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(p.secret)) != 1 {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	p.forward(w, r)
}

// hop-by-hop headers, not forwarded either way
var hopHeaders = map[string]bool{"connection": true, "proxy-connection": true, "keep-alive": true,
	"te": true, "trailer": true, "trailers": true, "transfer-encoding": true, "upgrade": true}

// cookies of the app's own servers: never sent on to a node
func ownCookie(name string) bool { return name == cookieName || strings.HasPrefix(name, panelCookie) }

func (p *panel) forward(w http.ResponseWriter, r *http.Request) {
	dial, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	conn, err := p.daemon.Upgrade(dial, "/v1/manage?path="+url.QueryEscape(p.Path), manageUpgrade)
	cancel()
	if err != nil {
		code := http.StatusBadGateway
		var ie *ipc.Error
		if errors.As(err, &ie) {
			code, err = ie.Status, errors.New(ie.Message)
		}
		http.Error(w, err.Error(), code)
		return
	}
	defer conn.Close()

	upgrade := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	remote := p.remotePath(r.URL.EscapedPath())
	if remote == "/scale" {
		remote = "/scale/"
	}
	out, _ := http.NewRequest(r.Method, "http://"+panelHost+remote, r.Body)
	out.URL.RawQuery = r.URL.RawQuery
	out.Host = panelHost
	for k, vv := range r.Header {
		lk := strings.ToLower(k)
		if hopHeaders[lk] || lk == "cookie" || lk == "origin" || lk == "referer" {
			continue
		}
		out.Header[k] = vv
	}
	var keep []string
	for _, c := range r.Cookies() {
		if !ownCookie(c.Name) {
			keep = append(keep, c.Name+"="+c.Value)
		}
	}
	if len(keep) > 0 {
		out.Header.Set("Cookie", strings.Join(keep, "; "))
	}
	// as hy2scale's own panel proxy: the node refuses chaining further
	out.Header.Set("X-Hy2scale-Proxy", "true")
	out.ContentLength = r.ContentLength
	if upgrade {
		out.Header.Set("Connection", "Upgrade")
		out.Header.Set("Upgrade", r.Header.Get("Upgrade"))
		p.splice(w, out, conn)
		return
	}
	out.Close = true
	stop := context.AfterFunc(r.Context(), func() { conn.Close() })
	defer stop()
	if err := out.Write(conn); err != nil {
		http.Error(w, "write to the node: "+err.Error(), http.StatusBadGateway)
		return
	}
	resp, err := http.ReadResponse(bufio.NewReader(conn), out)
	if err != nil {
		http.Error(w, "answer from the node: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	for k, vv := range resp.Header {
		lk := strings.ToLower(k)
		if hopHeaders[lk] || lk == "content-length" {
			continue
		}
		for _, v := range vv {
			if lk == "location" && strings.HasPrefix(v, "/scale/") {
				v = p.base + "/" + strings.TrimPrefix(v, "/scale/")
			}
			w.Header().Add(k, v)
		}
	}
	if strings.Contains(resp.Header.Get("Content-Type"), "text/html") {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		// the panel runs as one seen through a proxy, as in hy2scale's own
		// remote view (it leaves managing further nodes to this app)
		html := strings.Replace(string(body), `window.__BASE__="/scale"`, `window.__BASE__="`+p.base+`";window.__PROXY__=true`, 1)
		// the app's theme before anything reads the scheme (the panel's own
		// first script does)
		if i := strings.Index(html, "<head>"); i >= 0 {
			html = html[:i+len("<head>")] + "<script>" + themeScript + "</script>" + html[i+len("<head>"):]
		}
		w.WriteHeader(resp.StatusCode)
		io.WriteString(w, html)
		return
	}
	w.WriteHeader(resp.StatusCode)
	fl, _ := w.(http.Flusher)
	buf := make([]byte, 16<<10)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return
			}
			if fl != nil {
				fl.Flush() // event streams arrive as they come
			}
		}
		if rerr != nil {
			return
		}
	}
}

// splice passes a WebSocket through: the request goes to the node and
// both connections are joined.
func (p *panel) splice(w http.ResponseWriter, out *http.Request, conn net.Conn) {
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "upgrade unsupported", http.StatusInternalServerError)
		return
	}
	client, rw, err := hj.Hijack()
	if err != nil {
		return
	}
	defer client.Close()
	if err := out.Write(conn); err != nil {
		return
	}
	if n := rw.Reader.Buffered(); n > 0 {
		b, _ := rw.Reader.Peek(n)
		conn.Write(b)
	}
	done := make(chan struct{})
	go func() { io.Copy(client, conn); client.Close(); close(done) }()
	io.Copy(conn, client)
	conn.Close()
	<-done
}

func nonNilPanels(p []*panel) []*panel {
	if p == nil {
		return []*panel{}
	}
	return p
}

// themeScript makes a framed panel's prefers-color-scheme the app's theme,
// so the panel's "system" theme follows the app rather than the OS (an
// explicit light or dark choice in the panel still wins). The theme comes
// in the frame's address (#h2d-theme=, taken out before the panel reads
// its own #tok=), is kept for the frame's later loads, and changes by a
// message from the app.
const themeScript = `(function(){var K="h2d-theme",t=null,h=location.hash,m=/(^#|&)h2d-theme=(dark|light)(&|$)/.exec(h);` +
	`if(m){t=m[2];try{sessionStorage.setItem(K,t)}catch(e){}` +
	`var r=h.slice(1).split("&").filter(function(x){return x.indexOf("h2d-theme=")!==0}).join("&");` +
	`history.replaceState(history.state,"",location.pathname+location.search+(r?"#"+r:""))}` +
	`else{try{t=sessionStorage.getItem(K)}catch(e){}}` +
	`if(!window.matchMedia)return;var real=window.matchMedia.bind(window),L=[];` +
	`function q(s){var d=/dark/.test(s),l={media:s,onchange:null,f:[],` +
	`get matches(){return t?(d?t==="dark":t==="light"):real(s).matches},` +
	`addEventListener:function(y,g){if(y==="change")l.f.push(g)},removeEventListener:function(y,g){l.f=l.f.filter(function(x){return x!==g})},` +
	`addListener:function(g){l.f.push(g)},removeListener:function(g){l.f=l.f.filter(function(x){return x!==g})},dispatchEvent:function(){return true}};` +
	`real(s).addEventListener("change",function(){if(!t)fire(l)});L.push(l);return l}` +
	`function fire(l){var e={matches:l.matches,media:l.media};l.f.forEach(function(g){try{g(e)}catch(x){}});if(l.onchange)try{l.onchange(e)}catch(x){}}` +
	`window.matchMedia=function(s){return /prefers-color-scheme/.test(s)?q(s):real(s)};` +
	`addEventListener("message",function(e){var v=e.data&&e.data.h2dTheme;if(e.source!==parent||(v!=="dark"&&v!=="light")||v===t)return;` +
	`t=v;try{sessionStorage.setItem(K,t)}catch(x){}L.forEach(fire)})})();`
