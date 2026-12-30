//go:build windows

package main

import (
	"bytes"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// secondTry marks a copy started again after a start that failed.
const secondTry = "--second-try"

const maxAppLog = 256 << 10

// appLog writes to the app's log file only: it is safe to use while the
// standard logger is writing (webviewWatch).
var appLog = log.New(io.Discard, "", log.LstdFlags)

// logToFile keeps the app's own log: a window program has no console, and
// what ends it at the start would leave no trace.
func logToFile() {
	var out io.Writer = io.Discard
	if base := os.Getenv("LOCALAPPDATA"); base != "" {
		dir := filepath.Join(base, "hy2scale")
		path := filepath.Join(dir, "app.log")
		os.MkdirAll(dir, 0o700)
		if info, err := os.Stat(path); err == nil && info.Size() > maxAppLog {
			os.Remove(path + ".old")
			os.Rename(path, path+".old")
		}
		if f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			out = f
		}
	}
	appLog.SetOutput(out)
	log.SetOutput(&webviewWatch{out: out, failed: startAgain})
	log.Printf("app %s, pid %d, args %q", Version, os.Getpid(), os.Args[1:])
}

// webviewWatch is the log's output. A web view that does not start ends the
// process inside the window library, which by then has dropped the app's
// error handler: the line it logs first is all there is to notice it by.
type webviewWatch struct {
	out    io.Writer
	failed func(reason string)
}

const webviewFailed = "[WebView2 Error] "

func (w *webviewWatch) Write(line []byte) (int, error) {
	n, err := w.out.Write(line)
	if _, reason, ok := bytes.Cut(line, []byte(webviewFailed)); ok {
		w.failed(string(bytes.TrimSpace(reason)))
	}
	return n, err
}

// onAppError logs the window library's errors; it ends the process after a
// fatal one.
func onAppError(err error) {
	log.Printf("app: %v", err)
	var fatal *application.FatalError
	if errors.As(err, &fatal) {
		startAgain(fatal.Unwrap().Error())
	}
}

var startingAgain atomic.Bool

// startAgain: this process is about to end because it could not start (the
// web view of the copy before was still closing, say). The app starts once
// more by itself, and says so if that fails too.
func startAgain(reason string) {
	if startingAgain.Swap(true) {
		return
	}
	self, err := os.Executable()
	if err == nil && !slices.Contains(os.Args[1:], secondTry) {
		if err = exec.Command(self, againArgs(os.Args[1:], os.Getpid())...).Start(); err == nil {
			return
		}
		appLog.Printf("start again: %v", err)
	}
	text, _ := windows.UTF16PtrFromString(tr("startFailed") + "\n\n" + reason)
	title, _ := windows.UTF16PtrFromString("HY2 SCALE")
	windows.MessageBox(0, text, title, windows.MB_OK|windows.MB_ICONERROR|windows.MB_SETFOREGROUND)
}

// againArgs are the arguments of the second try: the same, but it waits for
// this process instead of the one before it.
func againArgs(args []string, pid int) []string {
	again := []string{"--after", strconv.Itoa(pid), secondTry}
	for i := 0; i < len(args); i++ {
		if args[i] == "--after" {
			i++
			continue
		}
		again = append(again, args[i])
	}
	return again
}

// awaitWebview waits, for at most d, until the browser process of the copy
// before has let go of the web view's folder.
func awaitWebview(data string, d time.Duration) {
	path, err := windows.UTF16PtrFromString(filepath.Join(data, "EBWebView", "lockfile"))
	if data == "" || err != nil {
		return
	}
	for deadline := time.Now().Add(d); ; time.Sleep(100 * time.Millisecond) {
		h, err := windows.CreateFile(path, windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
			nil, windows.OPEN_EXISTING, 0, 0)
		if err == nil {
			windows.CloseHandle(h)
		}
		if !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
			return
		}
		if time.Now().After(deadline) {
			log.Printf("the web view of the copy before is still open")
			return
		}
	}
}

var (
	suSetWindowPos   = wvUser32.NewProc("SetWindowPos")
	suAllowForegound = wvUser32.NewProc("AllowSetForegroundWindow")
)

// giveForeground lets the copy just started come to the front.
func giveForeground(pid int) { suAllowForegound.Call(uintptr(uint32(pid))) }

// raiseWindow puts the window above the others: one that opens in place of
// another copy's does not always get the foreground, and would open behind
// them.
func raiseWindow(hwnd uintptr) {
	const (
		topmost, notTopmost = ^uintptr(0), ^uintptr(1) // HWND_TOPMOST, HWND_NOTOPMOST
		flags               = 0x0001 | 0x0002 | 0x0010 // SWP_NOSIZE, SWP_NOMOVE, SWP_NOACTIVATE
	)
	if hwnd == 0 {
		return
	}
	suSetWindowPos.Call(hwnd, topmost, 0, 0, 0, 0, flags)
	suSetWindowPos.Call(hwnd, notTopmost, 0, 0, 0, 0, flags)
}

// startCopy starts another copy of the app, which takes this one's place.
func startCopy(exe string, args ...string) error {
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		log.Printf("start %s: %v", exe, err)
		return err
	}
	log.Printf("started %s, pid %d", exe, cmd.Process.Pid)
	giveForeground(cmd.Process.Pid)
	return nil
}

// installedVersion is the installed app's version ("" when none is).
func installedVersion() string {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\hy2scale`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	v, _, _ := key.GetStringValue("DisplayVersion")
	return v
}
