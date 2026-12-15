//go:build windows

package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
)

var (
	wvSetWindowPos   = wvUser32.NewProc("SetWindowPos")
	wvShowWindow     = wvUser32.NewProc("ShowWindow")
	wvGetClientRect  = wvUser32.NewProc("GetClientRect")
	wvGetDpiForWnd   = wvUser32.NewProc("GetDpiForWindow")
	wvClientToScreen = wvUser32.NewProc("ClientToScreen")
	wvGetWindowRect  = wvUser32.NewProc("GetWindowRect")
	wvIsZoomed       = wvUser32.NewProc("IsZoomed")
	wvMetricsForDpi  = wvUser32.NewProc("GetSystemMetricsForDpi")
	wvDwmGetAttr     = windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmGetWindowAttribute")
	wvComctl32       = windows.NewLazySystemDLL("comctl32.dll")
	wvSetSubclass    = wvComctl32.NewProc("SetWindowSubclass")
	wvDefSubclassPrc = wvComctl32.NewProc("DefSubclassProc")
)

type winWebPage struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	hwnd    uintptr
	data    string
	log     *os.File
	st      webState
	in      webInsets
	visible bool
}

// winWeb: each page's web view is a helper process (webhelper_windows.go)
// whose window is a child of the app's.
type winWeb struct {
	win        *application.WebviewWindow
	mu         sync.Mutex
	pages      map[string]*winWebPage
	subclassed bool
	subProc    uintptr
}

func newNativeWeb(win *application.WebviewWindow) nativeWeb {
	return &winWeb{win: win, pages: map[string]*winWebPage{}}
}

func (w *winWeb) parent() uintptr { return uintptr(w.win.NativeWindow()) }

func (w *winWeb) open(id, proxy, url string) error {
	w.mu.Lock()
	if _, ok := w.pages[id]; ok {
		w.mu.Unlock()
		return nil
	}
	w.mu.Unlock()
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	data := filepath.Join(os.TempDir(), "hy2scale-web", id)
	cmd := exec.Command(exe, "--webview", "-parent", strconv.FormatUint(uint64(w.parent()), 10),
		"-proxy", proxy, "-data", data, "-url", url)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	// what the view says goes to a log beside its profile
	os.MkdirAll(filepath.Dir(data), 0o700)
	logf, _ := os.Create(data + ".log")
	if logf != nil {
		cmd.Stderr = logf
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	p := &winWebPage{cmd: cmd, stdin: stdin, data: data, st: webState{URL: url}, log: logf}
	ready := make(chan uintptr, 1)
	go func() {
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		for sc.Scan() {
			var ev struct {
				Ev    string  `json:"ev"`
				HWND  uintptr `json:"hwnd"`
				URL   string  `json:"url"`
				Title *string `json:"title"`
			}
			if json.Unmarshal(sc.Bytes(), &ev) != nil {
				continue
			}
			switch ev.Ev {
			case "ready":
				ready <- ev.HWND
			case "nav":
				w.mu.Lock()
				if ev.URL != "" {
					p.st.URL = ev.URL
				}
				if ev.Title != nil {
					p.st.Title = *ev.Title
				}
				w.mu.Unlock()
			}
		}
		cmd.Wait()
	}()
	select {
	case h := <-ready:
		p.hwnd = h
	case <-time.After(30 * time.Second):
		cmd.Process.Kill()
		return fmt.Errorf("the web view did not start")
	}
	w.mu.Lock()
	w.pages[id] = p
	need := !w.subclassed
	w.subclassed = true
	w.mu.Unlock()
	if need {
		application.InvokeSync(w.followSize)
	}
	return nil
}

// followSize keeps the shown views on their areas in the app window's own
// WM_SIZE (no round trip through the page): a live resize does not leave
// them behind.
func (w *winWeb) followSize() {
	w.subProc = windows.NewCallback(func(hwnd, msg, wp, lp, id, ref uintptr) uintptr {
		switch msg {
		case wmSize, wmMove:
			w.mu.Lock()
			for _, p := range w.pages {
				if p.visible {
					w.applyLocked(p)
				}
			}
			w.mu.Unlock()
		case wmShow:
			// the window hidden (to the tray): its views too, which an
			// owned window is not by itself; shown again: back as they were
			w.mu.Lock()
			for _, p := range w.pages {
				if wp == 0 {
					wvShowWindow.Call(p.hwnd, 0)
				} else if p.visible {
					w.applyLocked(p)
				}
			}
			w.mu.Unlock()
		}
		r, _, _ := wvDefSubclassPrc.Call(hwnd, msg, wp, lp)
		return r
	})
	wvSetSubclass.Call(w.parent(), w.subProc, 0x4857, 0)
}

type winRect struct{ L, T, R, B int32 }

// applyLocked places and shows (or hides) p's window from its margins.
func (w *winWeb) applyLocked(p *winWebPage) {
	if !p.visible {
		wvShowWindow.Call(p.hwnd, 0) // SW_HIDE
		return
	}
	parent := w.parent()
	var rc winRect
	wvGetClientRect.Call(parent, uintptr(unsafe.Pointer(&rc)))
	dpi, _, _ := wvGetDpiForWnd.Call(parent)
	if dpi == 0 {
		dpi = 96
	}
	s := float64(dpi) / 96
	x, y := int32(p.in.L*s), int32(p.in.T*s)
	cw, ch := rc.R-rc.L, rc.B-rc.T
	wd, ht := cw-x-int32(p.in.R*s), ch-y-int32(p.in.B*s)
	// the view is a window of its own: screen coordinates
	pt := struct{ X, Y int32 }{x, y}
	wvClientToScreen.Call(parent, uintptr(unsafe.Pointer(&pt)))
	// kept inside the window as drawn, and off its resizing band (left,
	// right, bottom; the band is the app's, Wails' frameless hit test):
	// the window keeps its edges and its rounded corners, whose radius is
	// no wider than the band
	l, t, r, b := pt.X, pt.Y, pt.X+wd, pt.Y+ht
	in := frameInside(parent, uint32(dpi))
	l, r, b = max(l, in.L), min(r, in.R), min(b, in.B)
	pt.X, wd, ht = l, r-l, b-t
	if wd < 1 || ht < 1 {
		wvShowWindow.Call(p.hwnd, 0)
		return
	}
	// owned: above the app's window already, its z-order untouched
	const swpNoZOrder, swpNoActivate = 0x0004, 0x0010
	r1, _, e1 := wvSetWindowPos.Call(p.hwnd, 0, uintptr(pt.X), uintptr(pt.Y), uintptr(wd), uintptr(ht), swpNoZOrder|swpNoActivate)
	wvShowWindow.Call(p.hwnd, 8) // SW_SHOWNA
	if p.log != nil {
		fmt.Fprintf(p.log, "place %d,%d %dx%d (dpi %d, client %dx%d): %v %v\n", x, y, wd, ht, dpi, cw, ch, r1, e1)
	}
}

func (w *winWeb) place(id string, in webInsets, visible bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	p := w.pages[id]
	if p == nil {
		return fmt.Errorf("no web view %s", id)
	}
	p.in, p.visible = in, visible
	w.applyLocked(p)
	return nil
}

func (w *winWeb) nav(id, op, url string) error {
	w.mu.Lock()
	p := w.pages[id]
	w.mu.Unlock()
	if p == nil {
		return fmt.Errorf("no web view %s", id)
	}
	b, _ := json.Marshal(webCmd{Op: op, URL: url})
	_, err := p.stdin.Write(append(b, '\n'))
	return err
}

func (w *winWeb) state(id string) (webState, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	p := w.pages[id]
	if p == nil {
		return webState{}, false
	}
	return p.st, true
}

func (w *winWeb) close(id string) {
	w.mu.Lock()
	p := w.pages[id]
	delete(w.pages, id)
	w.mu.Unlock()
	if p == nil {
		return
	}
	wvShowWindow.Call(p.hwnd, 0)
	if p.log != nil {
		p.log.Close()
	}
	p.stdin.Close()
	p.cmd.Process.Kill()
	// the profile goes with the page, once its browser processes let go
	go func() {
		for i := 0; i < 20; i++ {
			os.Remove(p.data + ".log")
			if os.RemoveAll(p.data) == nil {
				return
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()
}

// releaseFocus: nothing to give back (the views are windows of their own,
// with their own input state; a press on the app's window activates it).
func (w *winWeb) releaseFocus() {}

func (w *winWeb) closeAll() {
	w.mu.Lock()
	ids := make([]string, 0, len(w.pages))
	for id := range w.pages {
		ids = append(ids, id)
	}
	w.mu.Unlock()
	for _, id := range ids {
		w.close(id)
	}
}

// frameInside is the app window as drawn, less its resizing band unless it
// is maximised (no band then), in screen pixels.
func frameInside(hwnd uintptr, dpi uint32) winRect {
	var wr winRect
	wvGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&wr)))
	var vf winRect
	const dwmwaExtendedFrameBounds = 9
	if hr, _, _ := wvDwmGetAttr.Call(hwnd, dwmwaExtendedFrameBounds, uintptr(unsafe.Pointer(&vf)), unsafe.Sizeof(vf)); hr == 0 && vf.R > vf.L {
		wr = winRect{max(wr.L, vf.L), max(wr.T, vf.T), min(wr.R, vf.R), min(wr.B, vf.B)}
	}
	if z, _, _ := wvIsZoomed.Call(hwnd); z != 0 {
		return wr
	}
	const smCxSizeFrame, smCySizeFrame, smCxPaddedBorder = 32, 33, 92
	metric := func(i int) int32 {
		v, _, _ := wvMetricsForDpi.Call(uintptr(i), uintptr(dpi))
		return int32(v)
	}
	bx := metric(smCxSizeFrame) + metric(smCxPaddedBorder)
	by := metric(smCySizeFrame) + metric(smCxPaddedBorder)
	return winRect{wr.L + bx, wr.T, wr.R - bx, wr.B - by}
}
