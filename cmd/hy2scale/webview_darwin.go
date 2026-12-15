//go:build darwin

package main

import (
	"encoding/base64"
	"fmt"
	"net"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// macOS: each page's web view is a WKWebView over the app window's
// content, with a data store of its own whose traffic goes to the page's
// proxy (WKWebsiteDataStore.proxyConfigurations, macOS 14 and later;
// without it there are no native web views and the page frames sites).

type nsRect struct{ X, Y, W, H float64 }

var (
	nwEndpointCreateHost       func(host, port *byte) uintptr
	nwProxyConfigCreateConnect func(endpoint, tls uintptr) uintptr
	macWebOnce                 sync.Once
	macWebOK                   bool
)

func wsel(s string) objc.SEL { return objc.RegisterName(s) }

func wcls(s string) objc.ID { return objc.ID(objc.GetClass(s)) }

func cstr(s string) *byte { b := append([]byte(s), 0); return &b[0] }

func nsStr(s string) objc.ID { return wcls("NSString").Send(wsel("stringWithUTF8String:"), cstr(s)) }

func goStr(ns objc.ID) string {
	if ns == 0 {
		return ""
	}
	p := objc.Send[*byte](ns, wsel("UTF8String"))
	if p == nil {
		return ""
	}
	n := 0
	for *(*byte)(unsafe.Add(unsafe.Pointer(p), n)) != 0 {
		n++
	}
	return string(unsafe.Slice(p, n))
}

// macWebSupported: a data store takes its own proxy (macOS 14+).
func macWebSupported() bool {
	macWebOnce.Do(func() {
		h, err := purego.Dlopen("/System/Library/Frameworks/Network.framework/Network", purego.RTLD_NOW|purego.RTLD_GLOBAL)
		if err != nil {
			return
		}
		if _, err := purego.Dlsym(h, "nw_proxy_config_create_http_connect"); err != nil {
			return
		}
		purego.RegisterLibFunc(&nwEndpointCreateHost, h, "nw_endpoint_create_host")
		purego.RegisterLibFunc(&nwProxyConfigCreateConnect, h, "nw_proxy_config_create_http_connect")
		if _, err := purego.Dlopen("/System/Library/Frameworks/WebKit.framework/WebKit", purego.RTLD_NOW|purego.RTLD_GLOBAL); err != nil {
			return
		}
		store := wcls("WKWebsiteDataStore").Send(wsel("nonPersistentDataStore"))
		macWebOK = store != 0 && objc.Send[bool](store, wsel("respondsToSelector:"), wsel("setProxyConfigurations:"))
	})
	return macWebOK
}

type macWebPage struct {
	wv      objc.ID
	in      webInsets
	visible bool
}

type macWeb struct {
	win   *application.WebviewWindow
	mu    sync.Mutex
	pages map[string]*macWebPage
}

func newNativeWeb(win *application.WebviewWindow) nativeWeb {
	if !macWebSupported() {
		return nil
	}
	return &macWeb{win: win, pages: map[string]*macWebPage{}}
}

func runWebHelper([]string) {}

func (m *macWeb) content() objc.ID { return objc.ID(m.win.NativeWindow()).Send(wsel("contentView")) }

func (m *macWeb) open(id, proxy, url string) error {
	host, port, err := net.SplitHostPort(proxy)
	if err != nil {
		return err
	}
	m.mu.Lock()
	_, have := m.pages[id]
	m.mu.Unlock()
	if have {
		return nil
	}
	var wv objc.ID
	application.InvokeSync(func() {
		store := wcls("WKWebsiteDataStore").Send(wsel("nonPersistentDataStore"))
		ep := nwEndpointCreateHost(cstr(host), cstr(port))
		pc := nwProxyConfigCreateConnect(ep, 0)
		store.Send(wsel("setProxyConfigurations:"), wcls("NSArray").Send(wsel("arrayWithObject:"), objc.ID(pc)))
		cfg := wcls("WKWebViewConfiguration").Send(wsel("alloc")).Send(wsel("init"))
		cfg.Send(wsel("setWebsiteDataStore:"), store)
		wv = wcls("WKWebView").Send(wsel("alloc")).Send(wsel("initWithFrame:configuration:"), nsRect{0, 0, 1, 1}, cfg)
		wv.Send(wsel("setHidden:"), true)
		// width and height follow the window; the margins stay
		wv.Send(wsel("setAutoresizingMask:"), uint64(2|16))
		m.content().Send(wsel("addSubview:"), wv)
		u := wcls("NSURL").Send(wsel("URLWithString:"), nsStr(url))
		wv.Send(wsel("loadRequest:"), wcls("NSURLRequest").Send(wsel("requestWithURL:"), u))
	})
	if wv == 0 {
		return fmt.Errorf("the web view did not start")
	}
	m.mu.Lock()
	m.pages[id] = &macWebPage{wv: wv}
	m.mu.Unlock()
	return nil
}

func (m *macWeb) place(id string, in webInsets, visible bool) error {
	m.mu.Lock()
	p := m.pages[id]
	if p != nil {
		p.in, p.visible = in, visible
	}
	m.mu.Unlock()
	if p == nil {
		return fmt.Errorf("no web view %s", id)
	}
	application.InvokeSync(func() {
		if visible {
			content := m.content()
			b := objc.Send[nsRect](content, wsel("bounds"))
			w, h := b.W-in.L-in.R, b.H-in.T-in.B
			if w > 0 && h > 0 {
				y := in.B // the content view's origin is its bottom left
				if objc.Send[bool](content, wsel("isFlipped")) {
					y = in.T
				}
				p.wv.Send(wsel("setFrame:"), nsRect{in.L, y, w, h})
			}
		}
		p.wv.Send(wsel("setHidden:"), !visible)
	})
	return nil
}

func (m *macWeb) nav(id, op, url string) error {
	m.mu.Lock()
	p := m.pages[id]
	m.mu.Unlock()
	if p == nil {
		return fmt.Errorf("no web view %s", id)
	}
	application.InvokeSync(func() {
		switch op {
		case "back":
			p.wv.Send(wsel("goBack"))
		case "forward":
			p.wv.Send(wsel("goForward"))
		case "reload":
			p.wv.Send(wsel("reload"))
		case "go":
			u := wcls("NSURL").Send(wsel("URLWithString:"), nsStr(url))
			p.wv.Send(wsel("loadRequest:"), wcls("NSURLRequest").Send(wsel("requestWithURL:"), u))
		case "theme":
			// the site's prefers-color-scheme follows the view's appearance
			name := "NSAppearanceNameAqua"
			if url == "dark" {
				name = "NSAppearanceNameDarkAqua"
			}
			p.wv.Send(wsel("setAppearance:"), wcls("NSAppearance").Send(wsel("appearanceNamed:"), nsStr(name)))
		}
	})
	return nil
}

func (m *macWeb) state(id string) (webState, bool) {
	m.mu.Lock()
	p := m.pages[id]
	m.mu.Unlock()
	if p == nil {
		return webState{}, false
	}
	var st webState
	application.InvokeSync(func() {
		if u := p.wv.Send(wsel("URL")); u != 0 {
			st.URL = goStr(u.Send(wsel("absoluteString")))
		}
		st.Title = goStr(p.wv.Send(wsel("title")))
	})
	return st, true
}

func (m *macWeb) close(id string) {
	m.mu.Lock()
	p := m.pages[id]
	delete(m.pages, id)
	m.mu.Unlock()
	if p == nil {
		return
	}
	application.InvokeSync(func() {
		p.wv.Send(wsel("stopLoading"))
		p.wv.Send(wsel("removeFromSuperview"))
		p.wv.Send(wsel("release"))
	})
}

func (m *macWeb) releaseFocus() {}

func (m *macWeb) closeAll() {
	m.mu.Lock()
	ids := make([]string, 0, len(m.pages))
	for id := range m.pages {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		m.close(id)
	}
}

// snap: WKWebView's own snapshot (the page is drawn in another process, so
// the view's layer has nothing to copy), as JPEG.
func (m *macWeb) snap(id string) (webSnap, error) {
	m.mu.Lock()
	p := m.pages[id]
	m.mu.Unlock()
	if p == nil {
		return webSnap{}, fmt.Errorf("no web view %s", id)
	}
	type shot struct {
		b    []byte
		w, h float64
	}
	done := make(chan shot, 1)
	var blk objc.Block
	blk = objc.NewBlock(func(_ objc.Block, img objc.ID, _ objc.ID) {
		defer blk.Release()
		if img == 0 {
			done <- shot{}
			return
		}
		size := objc.Send[struct{ W, H float64 }](img, wsel("size"))
		tiff := img.Send(wsel("TIFFRepresentation"))
		rep := wcls("NSBitmapImageRep").Send(wsel("imageRepWithData:"), tiff)
		if rep == 0 {
			done <- shot{}
			return
		}
		const jpegType = 3 // NSBitmapImageFileTypeJPEG
		props := wcls("NSDictionary").Send(wsel("dictionaryWithObject:forKey:"),
			wcls("NSNumber").Send(wsel("numberWithDouble:"), 0.85), nsStr("NSImageCompressionFactor"))
		data := rep.Send(wsel("representationUsingType:properties:"), uint64(jpegType), props)
		if data == 0 {
			done <- shot{}
			return
		}
		n := objc.Send[uint64](data, wsel("length"))
		ptr := objc.Send[unsafe.Pointer](data, wsel("bytes"))
		done <- shot{b: append([]byte(nil), unsafe.Slice((*byte)(ptr), n)...), w: size.W, h: size.H}
	})
	application.InvokeSync(func() {
		p.wv.Send(wsel("takeSnapshotWithConfiguration:completionHandler:"), objc.ID(0), blk)
	})
	select {
	case sh := <-done:
		if sh.b == nil {
			return webSnap{}, fmt.Errorf("no snapshot of %s", id)
		}
		// the view lies on the area exactly
		return webSnap{W: sh.w, H: sh.h, Img: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(sh.b)}, nil
	case <-time.After(2 * time.Second):
		return webSnap{}, fmt.Errorf("snapshot of %s timed out", id)
	}
}
