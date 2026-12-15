//go:build windows

package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"image"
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
	wvSetWindowPos    = wvUser32.NewProc("SetWindowPos")
	wvShowWindowAsync = wvUser32.NewProc("ShowWindowAsync")
	wvGetClientRect   = wvUser32.NewProc("GetClientRect")
	wvGetDpiForWnd    = wvUser32.NewProc("GetDpiForWindow")
	wvClientToScreen  = wvUser32.NewProc("ClientToScreen")
	wvGetWindowRect   = wvUser32.NewProc("GetWindowRect")
	wvIsZoomed        = wvUser32.NewProc("IsZoomed")
	wvMetricsForDpi   = wvUser32.NewProc("GetSystemMetricsForDpi")
	wvDwmGetAttr      = windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmGetWindowAttribute")
	wvComctl32        = windows.NewLazySystemDLL("comctl32.dll")
	wvSetSubclass     = wvComctl32.NewProc("SetWindowSubclass")
	wvPrintWindow     = wvUser32.NewProc("PrintWindow")
	wvGetDC           = wvUser32.NewProc("GetDC")
	wvReleaseDC       = wvUser32.NewProc("ReleaseDC")
	wvGdi32           = windows.NewLazySystemDLL("gdi32.dll")
	wvCreateCompatDC  = wvGdi32.NewProc("CreateCompatibleDC")
	wvCreateDIBSect   = wvGdi32.NewProc("CreateDIBSection")
	wvSelectObject    = wvGdi32.NewProc("SelectObject")
	wvDeleteObject    = wvGdi32.NewProc("DeleteObject")
	wvDeleteDC        = wvGdi32.NewProc("DeleteDC")
	wvDefSubclassPrc  = wvComctl32.NewProc("DefSubclassProc")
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
//
// No window call is made under w.mu, and the views are moved and shown
// asynchronously: a view is another process's window, and waiting on it
// from the app's UI thread (or holding the lock that thread waits for)
// deadlocks once that process waits on the app's window in turn.
func (w *winWeb) followSize() {
	w.subProc = windows.NewCallback(func(hwnd, msg, wp, lp, id, ref uintptr) uintptr {
		switch msg {
		case wmSize, wmMove:
			for _, v := range w.views() {
				if v.visible {
					w.apply(v)
				}
			}
		case wmShow:
			// the window hidden (to the tray): its views too, which an
			// owned window is not by itself; shown again: back as they were
			for _, v := range w.views() {
				if wp == 0 {
					v.visible = false
				}
				if wp == 0 || v.visible {
					w.apply(v)
				}
			}
		}
		r, _, _ := wvDefSubclassPrc.Call(hwnd, msg, wp, lp)
		return r
	})
	wvSetSubclass.Call(w.parent(), w.subProc, 0x4857, 0)
}

type winRect struct{ L, T, R, B int32 }

// viewPlace: what placing a view needs, copied out from under the lock.
type viewPlace struct {
	hwnd    uintptr
	in      webInsets
	visible bool
	log     *os.File
}

func (w *winWeb) views() []viewPlace {
	w.mu.Lock()
	defer w.mu.Unlock()
	vs := make([]viewPlace, 0, len(w.pages))
	for _, p := range w.pages {
		vs = append(vs, viewPlace{p.hwnd, p.in, p.visible, p.log})
	}
	return vs
}

const (
	swHide, swShowNA = 0, 8
	// SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS
	swpPlace = 0x0004 | 0x0010 | 0x4000
)

// apply places and shows (or hides) a view from its margins, without
// waiting on its process.
func (w *winWeb) apply(v viewPlace) {
	if !v.visible {
		wvShowWindowAsync.Call(v.hwnd, swHide)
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
	x, y := int32(v.in.L*s), int32(v.in.T*s)
	cw, ch := rc.R-rc.L, rc.B-rc.T
	wd, ht := cw-x-int32(v.in.R*s), ch-y-int32(v.in.B*s)
	// the view is a window of its own: screen coordinates
	pt := struct{ X, Y int32 }{x, y}
	wvClientToScreen.Call(parent, uintptr(unsafe.Pointer(&pt)))
	// kept inside the window as drawn, and off its resizing band (left,
	// right, bottom; the band is the app's, Wails' frameless hit test):
	// the window keeps its edges and its rounded corners, whose radius is
	// no wider than the band
	l, t, r, b := pt.X, pt.Y, pt.X+wd, pt.Y+ht
	fi := frameInside(parent, uint32(dpi))
	l, r, b = max(l, fi.L), min(r, fi.R), min(b, fi.B)
	if r-l < 1 || b-t < 1 {
		wvShowWindowAsync.Call(v.hwnd, swHide)
		return
	}
	// owned: above the app's window already, its z-order untouched
	r1, _, e1 := wvSetWindowPos.Call(v.hwnd, 0, uintptr(l), uintptr(t), uintptr(r-l), uintptr(b-t), swpPlace)
	wvShowWindowAsync.Call(v.hwnd, swShowNA)
	if v.log != nil {
		fmt.Fprintf(v.log, "place %d,%d %dx%d (dpi %d, client %dx%d): %v %v\n", l, t, r-l, b-t, dpi, cw, ch, r1, e1)
	}
}

func (w *winWeb) place(id string, in webInsets, visible bool) error {
	w.mu.Lock()
	p := w.pages[id]
	if p == nil {
		w.mu.Unlock()
		return fmt.Errorf("no web view %s", id)
	}
	p.in, p.visible = in, visible
	v := viewPlace{p.hwnd, p.in, p.visible, p.log}
	w.mu.Unlock()
	w.apply(v)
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
	wvShowWindowAsync.Call(p.hwnd, swHide)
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

// snap pictures a view's window with its full content (PW_RENDERFULLCONTENT
// reaches the web view's composited surface), from this process: the
// helper is not asked, so nothing waits on its thread.
func (w *winWeb) snap(id string) (webSnap, error) {
	w.mu.Lock()
	p := w.pages[id]
	var v viewPlace
	if p != nil {
		v = viewPlace{p.hwnd, p.in, p.visible, p.log}
	}
	w.mu.Unlock()
	if p == nil {
		return webSnap{}, fmt.Errorf("no web view %s", id)
	}
	if !v.visible {
		return webSnap{}, fmt.Errorf("web view %s is hidden", id)
	}
	var wr winRect
	wvGetWindowRect.Call(v.hwnd, uintptr(unsafe.Pointer(&wr)))
	wd, ht := wr.R-wr.L, wr.B-wr.T
	if wd < 1 || ht < 1 {
		return webSnap{}, fmt.Errorf("web view %s has no size", id)
	}
	screen, _, _ := wvGetDC.Call(0)
	defer wvReleaseDC.Call(0, screen)
	dc, _, _ := wvCreateCompatDC.Call(screen)
	if dc == 0 {
		return webSnap{}, fmt.Errorf("no memory DC")
	}
	defer wvDeleteDC.Call(dc)
	// a top-down 32-bit DIB whose bits are read in place
	bmi := struct {
		Size                 uint32
		Width, Height        int32
		Planes, BitCount     uint16
		Compression, SizeImg uint32
		XPels, YPels         int32
		ClrUsed, ClrImp      uint32
	}{Width: wd, Height: -ht, Planes: 1, BitCount: 32}
	bmi.Size = uint32(unsafe.Sizeof(bmi))
	var bits unsafe.Pointer
	bmp, _, _ := wvCreateDIBSect.Call(dc, uintptr(unsafe.Pointer(&bmi)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if bmp == 0 || bits == nil {
		return webSnap{}, fmt.Errorf("no bitmap")
	}
	defer wvDeleteObject.Call(bmp)
	old, _, _ := wvSelectObject.Call(dc, bmp)
	const pwRenderFullContent = 2
	ok, _, err := wvPrintWindow.Call(v.hwnd, dc, pwRenderFullContent)
	wvSelectObject.Call(dc, old)
	if ok == 0 {
		return webSnap{}, fmt.Errorf("PrintWindow: %v", err)
	}
	src := unsafe.Slice((*byte)(bits), int(wd)*int(ht)*4)
	img := image.NewRGBA(image.Rect(0, 0, int(wd), int(ht)))
	for i := 0; i < len(src); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = src[i+2], src[i+1], src[i], 255
	}
	u, err := jpegURL(img)
	if err != nil {
		return webSnap{}, err
	}
	// where it lies in the area: the area's top left is the client point
	// of its margins
	parent := w.parent()
	dpi, _, _ := wvGetDpiForWnd.Call(parent)
	if dpi == 0 {
		dpi = 96
	}
	s := float64(dpi) / 96
	pt := struct{ X, Y int32 }{0, 0}
	wvClientToScreen.Call(parent, uintptr(unsafe.Pointer(&pt)))
	return webSnap{
		X:   float64(wr.L-pt.X)/s - v.in.L,
		Y:   float64(wr.T-pt.Y)/s - v.in.T,
		W:   float64(wd) / s,
		H:   float64(ht) / s,
		Img: u,
	}, nil
}
