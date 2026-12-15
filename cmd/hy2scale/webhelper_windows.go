//go:build windows

package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

// The web view of a site opened through a node runs in a process of its
// own (this executable with --webview): a WebView2 with its own profile
// and its own proxy cannot share the app's process (a second WebView2
// environment there never starts). The process makes a borderless window
// owned by the app's window (not a child: a child of another process
// would share the app's input state and keep its keyboard), which the app
// moves over its pages area, sizes, shows and hides; it takes
// commands on stdin and tells the address and title on stdout, a JSON
// object a line.

var (
	wvUser32          = windows.NewLazySystemDLL("user32.dll")
	wvRegisterClass   = wvUser32.NewProc("RegisterClassExW")
	wvCreateWindow    = wvUser32.NewProc("CreateWindowExW")
	wvDefWindowProc   = wvUser32.NewProc("DefWindowProcW")
	wvGetMessage      = wvUser32.NewProc("GetMessageW")
	wvTranslate       = wvUser32.NewProc("TranslateMessage")
	wvDispatch        = wvUser32.NewProc("DispatchMessageW")
	wvPostMessage     = wvUser32.NewProc("PostMessageW")
	wvSetDpiAwareness = wvUser32.NewProc("SetProcessDpiAwarenessContext")
	wvSetFocus        = wvUser32.NewProc("SetFocus")
	wvOle32           = windows.NewLazySystemDLL("ole32.dll")
	wvCoInit          = wvOle32.NewProc("CoInitializeEx")
)

const (
	wmSize    = 0x0005
	wmMove    = 0x0003
	wmShow    = 0x0018 // WM_SHOWWINDOW
	wmApp     = 0x8000
	wmRelease = wmApp + 1 // give the keyboard to the app's window
	webClass  = "hy2scale.web"
	webReport = `(()=>{let last='';const s=()=>{try{const v=JSON.stringify({u:location.href,t:document.title});if(v!==last){last=v;window.chrome.webview.postMessage(v)}}catch(e){}};addEventListener('DOMContentLoaded',s);addEventListener('load',s);setInterval(s,1500)})();`
)

type wndClassEx struct {
	Size, Style                        uint32
	WndProc                            uintptr
	ClsExtra, WndExtra                 int32
	Instance, Icon, Cursor, Background uintptr
	MenuName, ClassName                *uint16
	IconSm                             uintptr
}

type webCmd struct {
	Op  string `json:"op"`
	URL string `json:"url,omitempty"`
}

// runWebHelper is the --webview process.
func runWebHelper(args []string) {
	fs := flag.NewFlagSet("webview", flag.ExitOnError)
	parent := fs.Uint64("parent", 0, "the app's window")
	proxy := fs.String("proxy", "", "the page's proxy (127.0.0.1:port)")
	data := fs.String("data", "", "the page's profile directory")
	start := fs.String("url", "about:blank", "the address to open")
	fs.Parse(args)
	runtime.LockOSThread()
	wvSetDpiAwareness.Call(^uintptr(3)) // per-monitor aware (v2): the app places it in pixels
	wvCoInit.Call(0, 2)                 // apartment threaded

	var outMu sync.Mutex
	emit := func(v any) {
		outMu.Lock()
		defer outMu.Unlock()
		b, _ := json.Marshal(v)
		os.Stdout.Write(append(b, '\n'))
	}
	cmds := make(chan webCmd, 32)
	var c *edge.Chromium
	proc := windows.NewCallback(func(hwnd, msg, wp, lp uintptr) uintptr {
		switch msg {
		case wmSize:
			if c != nil {
				c.Resize()
			}
		case wmShow:
			// the app shows or hides the window: so does the web view
			// (it stays hidden otherwise once made in a hidden window)
			if c != nil {
				if wp != 0 {
					c.Show()
					c.Resize()
				} else {
					c.Hide()
				}
			}
		case wmRelease:
			wvSetFocus.Call(uintptr(*parent))
			return 0
		case wmApp:
			for {
				select {
				case cmd := <-cmds:
					if c == nil {
						continue
					}
					switch cmd.Op {
					case "go":
						c.Navigate(cmd.URL)
					case "back":
						c.Eval("history.back()")
					case "forward":
						c.Eval("history.forward()")
					case "reload":
						c.Eval("location.reload()")
					case "theme":
						setColorScheme(c, cmd.URL)
					}
					continue
				default:
				}
				break
			}
			return 0
		}
		r, _, _ := wvDefWindowProc.Call(hwnd, msg, wp, lp)
		return r
	})
	var inst windows.Handle
	windows.GetModuleHandleEx(0, nil, &inst)
	cls, _ := syscall.UTF16PtrFromString(webClass)
	wc := wndClassEx{WndProc: proc, Instance: uintptr(inst), ClassName: cls}
	wc.Size = uint32(unsafe.Sizeof(wc))
	wvRegisterClass.Call(uintptr(unsafe.Pointer(&wc)))
	// made visible (a web view made in a hidden window stays hidden), 1x1
	// off screen until the app places it; owned by the app's window (above
	// it, minimised with it), no taskbar entry
	const wsPopup, wsVisible, wsClipChildren, wsExToolWindow = 0x80000000, 0x10000000, 0x02000000, 0x00000080
	hwnd, _, err := wvCreateWindow.Call(wsExToolWindow, uintptr(unsafe.Pointer(cls)), 0, wsPopup|wsVisible|wsClipChildren,
		^uintptr(31999), ^uintptr(31999), 1, 1, uintptr(*parent), 0, uintptr(inst), 0)
	if hwnd == 0 {
		fmt.Fprintln(os.Stderr, "webview: no window:", err)
		os.Exit(1)
	}
	c = edge.NewChromium()
	c.SetErrorCallback(func(err error) { fmt.Fprintln(os.Stderr, "webview:", err) })
	c.DataPath = *data
	c.AdditionalBrowserArgs = []string{"--proxy-server=http://" + *proxy}
	c.MessageCallback = func(message string, _ *edge.ICoreWebView2, _ *edge.ICoreWebView2WebMessageReceivedEventArgs) {
		var m struct{ U, T string }
		if json.Unmarshal([]byte(message), &m) == nil {
			emit(map[string]string{"ev": "nav", "url": m.U, "title": m.T})
		}
	}
	c.NavigationCompletedCallback = func(sender *edge.ICoreWebView2, _ *edge.ICoreWebView2NavigationCompletedEventArgs) {
		if u, err := sender.GetSource(); err == nil {
			emit(map[string]string{"ev": "nav", "url": u})
		}
	}
	if !c.Embed(hwnd) {
		fmt.Fprintln(os.Stderr, "webview: embedding failed")
		os.Exit(1)
	}
	c.Init(webReport)
	c.Resize()
	c.Navigate(*start)
	emit(map[string]any{"ev": "ready", "hwnd": hwnd})

	// commands from the app; the app gone (stdin closed), the view goes
	go func() {
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			var cmd webCmd
			if json.Unmarshal(sc.Bytes(), &cmd) == nil {
				cmds <- cmd
				wvPostMessage.Call(hwnd, wmApp, 0, 0)
			}
		}
		os.Exit(0)
	}()
	var msg [48]byte
	for {
		r, _, _ := wvGetMessage.Call(uintptr(unsafe.Pointer(&msg[0])), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		wvTranslate.Call(uintptr(unsafe.Pointer(&msg[0])))
		wvDispatch.Call(uintptr(unsafe.Pointer(&msg[0])))
	}
}

// setColorScheme makes the site's prefers-color-scheme the app's theme
// (dark or light): DevTools media emulation, which holds across the page's
// navigations and reaches its style sheets as well as its scripts.
func setColorScheme(c *edge.Chromium, theme string) {
	ctl := c.GetController()
	if ctl == nil {
		return
	}
	wv, err := ctl.GetCoreWebView2()
	if err != nil || wv == nil {
		return
	}
	if theme != "dark" {
		theme = "light"
	}
	method, _ := windows.UTF16PtrFromString("Emulation.setEmulatedMedia")
	params, _ := windows.UTF16PtrFromString(`{"features":[{"name":"prefers-color-scheme","value":"` + theme + `"}]}`)
	// ICoreWebView2::CallDevToolsProtocolMethod (vtable slot 36; go-webview2
	// does not expose it), no completion handler
	obj := (*struct{ vtbl *[64]uintptr })(unsafe.Pointer(wv))
	hr, _, _ := syscall.SyscallN(obj.vtbl[36], uintptr(unsafe.Pointer(wv)), uintptr(unsafe.Pointer(method)), uintptr(unsafe.Pointer(params)), 0)
	if hr != 0 {
		fmt.Fprintf(os.Stderr, "webview: color scheme %s: %#x\n", theme, hr)
	}
}
