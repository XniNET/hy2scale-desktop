package main

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Native web views: a site opened through a node lives in a web view of
// its own over the pages area, with its own profile, using the page's
// proxy (the UI server opened it through the daemon). The page says where
// the area is (its margins in the window, CSS pixels) and whether the
// view shows; while it does not (another page, a dialog over it), the view
// hides.

type webInsets struct {
	L float64 `json:"l"`
	T float64 `json:"t"`
	R float64 `json:"r"`
	B float64 `json:"b"`
}

type webState struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}

// nativeWeb is the platform's web views (webview_windows.go,
// webview_darwin.go); nil where there are none.
type nativeWeb interface {
	open(id, proxy, url string) error
	place(id string, in webInsets, visible bool) error
	nav(id, op, url string) error
	state(id string) (webState, bool)
	close(id string)
	closeAll()
	// releaseFocus: the views give the keyboard back to the app's window
	releaseFocus()
}

// webAction carries out a web-view-* action.
func (s *shell) webAction(name string, args json.RawMessage) (any, error) {
	if s.web == nil {
		return nil, fmt.Errorf("no native web view here")
	}
	var a struct {
		ID      string    `json:"id"`
		Proxy   string    `json:"proxy"`
		URL     string    `json:"url"`
		Op      string    `json:"op"`
		Insets  webInsets `json:"insets"`
		Visible bool      `json:"visible"`
	}
	if err := json.Unmarshal(args, &a); err != nil {
		return nil, err
	}
	if a.ID == "" {
		return nil, fmt.Errorf("a page id is required")
	}
	switch strings.TrimPrefix(name, "web-view-") {
	case "open":
		if !strings.HasPrefix(a.Proxy, "127.0.0.1:") {
			return nil, fmt.Errorf("proxy %q: a loopback proxy is required", a.Proxy)
		}
		return nil, s.web.open(a.ID, a.Proxy, a.URL)
	case "place":
		return nil, s.web.place(a.ID, a.Insets, a.Visible)
	case "nav":
		return nil, s.web.nav(a.ID, a.Op, a.URL)
	case "state":
		st, ok := s.web.state(a.ID)
		if !ok {
			return nil, fmt.Errorf("no web view %s", a.ID)
		}
		return st, nil
	case "close":
		s.web.close(a.ID)
		return nil, nil
	}
	return nil, fmt.Errorf("unknown action %q", name)
}
