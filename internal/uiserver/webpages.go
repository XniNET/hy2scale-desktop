package uiserver

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/ipc"
)

// A web page is a site opened in the app through a node: the daemon opens
// an HTTP proxy port whose connections leave through the node (a forward,
// daemon/forward.go). The app's native web view uses that proxy; where
// there is none, the page frames the site through a loopback server of
// its own (the frame), which fetches it through the same proxy.
type webPage struct {
	ID    string `json:"id"`
	Path  string `json:"path"`
	URL   string `json:"url"`   // the address asked for
	Proxy string `json:"proxy"` // 127.0.0.1:port
	Frame string `json:"frame,omitempty"`
	// Home: the frame's address once entered (its cookie admits the page):
	// a page that reloads frames its sites again here
	Home   string `json:"home,omitempty"`
	Opened int64  `json:"opened"`

	forward string // the daemon's forward id
	target  *url.URL
	ln      net.Listener
	srv     *http.Server
	secret  string
	mu      sync.Mutex
	key     string
	keyUsed bool
}

type webPages struct {
	mu   sync.Mutex
	open map[string]*webPage
}

const (
	maxWebPages = 16
	frameCookie = "h2w_" // + page id
	frameEnter  = "/__h2d_enter"
)

func (s *Server) webRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /webpages", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.webs.list()) })
	mux.HandleFunc("POST /webpages/open", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Path  string `json:"path"`
			URL   string `json:"url"`
			Frame bool   `json:"frame"` // no native web view: frame it
		}
		body, err := readBody(w, r, 64<<10)
		if err == nil {
			err = json.Unmarshal(body, &req)
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		p, err := s.openWeb(r.Context(), strings.TrimSpace(req.Path), strings.TrimSpace(req.URL), req.Frame)
		if err != nil {
			var ie *ipc.Error
			if errors.As(err, &ie) {
				writeErr(w, ie.Status, errors.New(ie.Message))
				return
			}
			writeErr(w, http.StatusUnprocessableEntity, err)
			return
		}
		writeJSON(w, p)
	})
	mux.HandleFunc("POST /webpages/close", func(w http.ResponseWriter, r *http.Request) {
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
		s.closeWeb(req.ID)
		w.WriteHeader(http.StatusNoContent)
	})
}

// normalizeURL: an http(s) address; a bare host is taken as https.
func normalizeURL(raw string) (*url.URL, error) {
	if raw == "" {
		return nil, errors.New("an address is required")
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("address %q: an http or https address is expected", raw)
	}
	return u, nil
}

func (s *Server) openWeb(ctx context.Context, path, raw string, frame bool) (*webPage, error) {
	if path == "" {
		return nil, errors.New("a node path is required")
	}
	u, err := normalizeURL(raw)
	if err != nil {
		return nil, err
	}
	s.webs.mu.Lock()
	n := len(s.webs.open)
	s.webs.mu.Unlock()
	if n >= maxWebPages {
		return nil, fmt.Errorf("at most %d web pages are open", maxWebPages)
	}
	var fwd struct {
		ID     string `json:"id"`
		Listen string `json:"listen"`
	}
	if err := s.Daemon.Do(ctx, http.MethodPost, "/v1/forwards", map[string]any{"path": path, "kind": "proxy"}, &fwd); err != nil {
		return nil, err
	}
	p := &webPage{ID: random()[:12], Path: path, URL: u.String(), Proxy: fwd.Listen, Opened: time.Now().Unix(),
		forward: fwd.ID, target: &url.URL{Scheme: u.Scheme, Host: u.Host}}
	if frame {
		if err := s.startFrame(p, u); err != nil {
			s.Daemon.Do(context.Background(), http.MethodDelete, "/v1/forwards/"+fwd.ID, nil, nil)
			return nil, err
		}
	}
	s.webs.mu.Lock()
	if s.webs.open == nil {
		s.webs.open = map[string]*webPage{}
	}
	s.webs.open[p.ID] = p
	s.webs.mu.Unlock()
	return p, nil
}

func (s *Server) closeWeb(id string) {
	s.webs.mu.Lock()
	p := s.webs.open[id]
	delete(s.webs.open, id)
	s.webs.mu.Unlock()
	if p == nil {
		return
	}
	if p.srv != nil {
		p.srv.Close()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.Daemon.Do(ctx, http.MethodDelete, "/v1/forwards/"+p.forward, nil, nil)
}

func (ws *webPages) list() []*webPage {
	ws.mu.Lock()
	defer ws.mu.Unlock()
	out := make([]*webPage, 0, len(ws.open))
	for _, p := range ws.open {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Opened < out[j].Opened })
	return out
}

func (s *Server) closeAllWeb() {
	s.webs.mu.Lock()
	ids := make([]string, 0, len(s.webs.open))
	for id := range s.webs.open {
		ids = append(ids, id)
	}
	s.webs.mu.Unlock()
	for _, id := range ids {
		s.closeWeb(id)
	}
}

// ---- the frame (no native web view) ----

// startFrame serves the site's origin on a loopback port of the page's
// own, fetched through the page's proxy: the site's own absolute paths
// keep working (the frame's root is the site's root). Other sites the
// page loads or links to are reached directly, not through the node.
func (s *Server) startFrame(p *webPage, u *url.URL) error {
	host, _, _ := net.SplitHostPort(s.ln.Addr().String())
	ln, err := net.Listen("tcp", net.JoinHostPort(host, "0"))
	if err != nil {
		return err
	}
	p.ln, p.secret, p.key = ln, random(), random()
	proxyURL, _ := url.Parse("http://" + p.Proxy)
	rp := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(p.target)
			r.Out.Host = p.target.Host
			r.Out.Header.Del("Origin")
			r.Out.Header.Del("Referer")
			var keep []string
			for _, c := range r.In.Cookies() {
				if !strings.HasPrefix(c.Name, frameCookie) && !ownCookie(c.Name) {
					keep = append(keep, c.Name+"="+c.Value)
				}
			}
			r.Out.Header.Del("Cookie")
			if len(keep) > 0 {
				r.Out.Header.Set("Cookie", strings.Join(keep, "; "))
			}
		},
		Transport:      &http.Transport{Proxy: http.ProxyURL(proxyURL), ForceAttemptHTTP2: true, ResponseHeaderTimeout: 60 * time.Second},
		ModifyResponse: func(resp *http.Response) error { frameResponse(p, resp); return nil },
		FlushInterval:  -1,
	}
	p.srv = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != ln.Addr().String() {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if r.URL.Path == frameEnter {
			p.mu.Lock()
			ok := !p.keyUsed && subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("k")), []byte(p.key)) == 1
			if ok {
				p.keyUsed = true
			}
			p.mu.Unlock()
			if !ok {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: frameCookie + p.ID, Value: p.secret, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			to := r.URL.Query().Get("to")
			if !strings.HasPrefix(to, "/") || strings.HasPrefix(to, "//") {
				to = "/"
			}
			http.Redirect(w, r, to, http.StatusFound)
			return
		}
		if c, err := r.Cookie(frameCookie + p.ID); err != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(p.secret)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		rp.ServeHTTP(w, r)
	}), ReadHeaderTimeout: 10 * time.Second}
	go p.srv.Serve(ln)
	to := u.EscapedPath()
	if to == "" {
		to = "/"
	}
	if u.RawQuery != "" {
		to += "?" + u.RawQuery
	}
	p.Frame = "http://" + ln.Addr().String() + frameEnter + "?k=" + p.key + "&to=" + url.QueryEscape(to)
	p.Home = "http://" + ln.Addr().String() + to
	return nil
}

var frameAncestors = regexp.MustCompile(`(?i)\s*frame-ancestors[^;]*;?`)

// frameResponse lets the site live in the frame: no refusal to be framed,
// its cookies kept on the frame's origin (no domain, not secure-only),
// its own absolute addresses kept on the frame.
func frameResponse(p *webPage, resp *http.Response) {
	h := resp.Header
	h.Del("X-Frame-Options")
	h.Del("Strict-Transport-Security")
	for _, k := range []string{"Content-Security-Policy", "Content-Security-Policy-Report-Only"} {
		if v := h.Get(k); v != "" {
			if v = strings.TrimSpace(frameAncestors.ReplaceAllString(v, "")); v == "" {
				h.Del(k)
			} else {
				h.Set(k, v)
			}
		}
	}
	if cookies := h.Values("Set-Cookie"); len(cookies) > 0 {
		h.Del("Set-Cookie")
		for _, c := range cookies {
			var parts []string
			for _, a := range strings.Split(c, ";") {
				la := strings.ToLower(strings.TrimSpace(a))
				if strings.HasPrefix(la, "domain=") || la == "secure" || la == "partitioned" {
					continue
				}
				if la == "samesite=none" {
					a = " SameSite=Lax"
				}
				parts = append(parts, a)
			}
			h.Add("Set-Cookie", strings.Join(parts, ";"))
		}
	}
	if loc := h.Get("Location"); loc != "" {
		if lu, err := url.Parse(loc); err == nil && lu.IsAbs() && strings.EqualFold(lu.Host, p.target.Host) {
			lu.Scheme, lu.Host = "", ""
			h.Set("Location", lu.String())
		}
	}
}
