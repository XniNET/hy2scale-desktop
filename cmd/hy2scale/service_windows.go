//go:build windows

package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const daemonService = "hy2scaled"

func serviceInstalled() (bool, string) {
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return false, ""
	}
	defer windows.CloseServiceHandle(m)
	name, _ := windows.UTF16PtrFromString(daemonService)
	s, err := windows.OpenService(m, name, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return false, ""
	}
	windows.CloseServiceHandle(s)
	return true, daemonService
}

// startService starts the stopped service with the user's own rights
// (the service grants interactive users start).
func startService() error {
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return err
	}
	defer windows.CloseServiceHandle(m)
	name, _ := windows.UTF16PtrFromString(daemonService)
	s, err := windows.OpenService(m, name, windows.SERVICE_START|windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return err
	}
	defer windows.CloseServiceHandle(s)
	if err := windows.StartService(s, 0, nil); err != nil && !errors.Is(err, windows.ERROR_SERVICE_ALREADY_RUNNING) {
		return err
	}
	return nil
}

// installedDaemon is the service's program, in Program Files.
func installedDaemon() string {
	pf, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		pf = `C:\Program Files`
	}
	return filepath.Join(pf, "hy2scale", "hy2scaled.exe")
}

// currentAccount is this process's user SID: the account the service is
// asked to accept.
func currentAccount() (string, error) {
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String(), nil
}

// refused: the socket's ACL turned this account away.
func refused(err error) bool {
	var errno syscall.Errno
	return errors.Is(err, os.ErrPermission) || (errors.As(err, &errno) && errno == windows.WSAEACCES)
}

// runElevated runs bin with args as administrator (the UAC prompt) and
// waits for it.
func runElevated(bin string, args ...string) error { return runElevatedOn(nil, bin, args...) }

// runElevatedOn is runElevated with each line the command reports passed
// to onLine as it comes (install progress).
func runElevatedOn(onLine func(string), bin string, args ...string) error {
	process, report, err := startElevatedOn(onLine, bin, args...)
	if err != nil {
		return err
	}
	defer report.close()
	defer windows.CloseHandle(process)
	if ev, err := windows.WaitForSingleObject(process, windows.INFINITE); err != nil || ev != windows.WAIT_OBJECT_0 {
		return fmt.Errorf("wait for hy2scaled %s: %v (%#x)", args[0], err, ev)
	}
	return exitError(process, report, args[0])
}

// exitError is the exited command's failure (nil when it succeeded).
func exitError(process windows.Handle, report *report, command string) error {
	var code uint32
	if err := windows.GetExitCodeProcess(process, &code); err != nil {
		return err
	}
	if code != 0 {
		if msg := report.text(); msg != "" {
			return fmt.Errorf("hy2scaled %s: %s", command, msg)
		}
		return fmt.Errorf("hy2scaled %s failed (exit %d; see the Application event log)", command, code)
	}
	return nil
}

// startElevated starts bin with args as administrator (the UAC prompt)
// and returns its process and the pipe it reports to; the caller closes
// both.
func startElevated(bin string, args ...string) (windows.Handle, *report, error) {
	return startElevatedOn(nil, bin, args...)
}

// ownerWindow is the main window's handle (0 before it exists): the UAC
// prompt belongs to it, so it comes up in front of the app rather than
// behind it.
var ownerWindow func() uintptr

func startElevatedOn(onLine func(string), bin string, args ...string) (windows.Handle, *report, error) {
	report, err := newReport(onLine)
	if err != nil {
		return 0, nil, err
	}
	params := []string{"-report", report.name}
	for _, a := range args {
		params = append(params, syscall.EscapeArg(a))
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, _ := windows.UTF16PtrFromString(bin)
	par, _ := windows.UTF16PtrFromString(strings.Join(params, " "))
	dir, _ := windows.UTF16PtrFromString(filepath.Dir(bin))
	info := shellExecuteInfo{
		mask:       seeMaskNoCloseProcess | seeMaskNoAsync,
		verb:       verb,
		file:       file,
		parameters: par,
		directory:  dir,
		show:       windows.SW_HIDE,
	}
	if ownerWindow != nil {
		info.hwnd = windows.Handle(ownerWindow())
	}
	info.size = uint32(unsafe.Sizeof(info))
	if r, _, e := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&info))); r == 0 {
		report.close()
		if errors.Is(e, windows.ERROR_CANCELLED) {
			return 0, nil, fmt.Errorf("cancelled")
		}
		return 0, nil, fmt.Errorf("start as administrator: %w", e)
	}
	if info.process == 0 {
		report.close()
		return 0, nil, errors.New("start as administrator: no process")
	}
	return info.process, report, nil
}

// report is a pipe the elevated command writes its messages to (it has
// no console the app could read).
type report struct {
	name   string
	h      windows.Handle
	done   chan struct{}
	buf    []byte
	onLine func(string) // each complete line as it arrives (optional)
}

func newReport(onLine func(string)) (*report, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	r := &report{name: "hy2scale-report-" + hex.EncodeToString(id[:]), done: make(chan struct{}), onLine: onLine}
	path, _ := windows.UTF16PtrFromString(`\\.\pipe\` + r.name)
	h, err := windows.CreateNamedPipe(path, windows.PIPE_ACCESS_INBOUND|windows.FILE_FLAG_FIRST_PIPE_INSTANCE,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		1, 0, 64<<10, 0, nil)
	if err != nil {
		return nil, fmt.Errorf("report pipe: %w", err)
	}
	r.h = h
	go func() {
		defer close(r.done)
		if err := windows.ConnectNamedPipe(h, nil); err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
			return
		}
		b := make([]byte, 4096)
		for len(r.buf) < 64<<10 {
			var n uint32
			if err := windows.ReadFile(h, b, &n, nil); err != nil || n == 0 {
				return
			}
			start := len(r.buf)
			r.buf = append(r.buf, b[:n]...)
			if r.onLine != nil {
				// the lines completed by this read
				from := bytes.LastIndexByte(r.buf[:start], '\n') + 1
				for {
					i := bytes.IndexByte(r.buf[from:], '\n')
					if i < 0 {
						break
					}
					r.onLine(strings.TrimSpace(string(r.buf[from : from+i])))
					from += i + 1
				}
			}
		}
	}()
	return r, nil
}

// text is what the command wrote, once it has exited; its last line is
// the error (log lines carry a date and time first).
func (r *report) text() string {
	r.unblock()
	<-r.done
	lines := strings.Split(strings.TrimSpace(string(r.buf)), "\n")
	last := strings.TrimSpace(lines[len(lines)-1])
	if f := strings.SplitN(last, " ", 3); len(f) == 3 && strings.Count(f[0], "/") == 2 {
		last = f[2]
	}
	return last
}

// unblock ends a ConnectNamedPipe still waiting (the command never
// connected) by connecting once ourselves.
func (r *report) unblock() {
	select {
	case <-r.done:
		return
	default:
	}
	path, _ := windows.UTF16PtrFromString(`\\.\pipe\` + r.name)
	if h, err := windows.CreateFile(path, windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING, 0, 0); err == nil {
		windows.CloseHandle(h)
	}
}

func (r *report) close() {
	r.unblock()
	windows.CloseHandle(r.h)
	<-r.done
}

func revealConfig() error {
	pd, err := windows.KnownFolderPath(windows.FOLDERID_ProgramData, 0)
	if err != nil {
		return err
	}
	conf := filepath.Join(pd, "hy2scale", "hy2scale.yaml")
	if _, err := os.Stat(filepath.Dir(conf)); err != nil {
		return err
	}
	return exec.Command("explorer.exe", "/select,"+conf).Start()
}

func platformLang() string {
	buf := make([]uint16, 85)
	r, _, _ := procGetUserDefaultLocaleName.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if r == 0 {
		return "en"
	}
	switch l := strings.ToLower(windows.UTF16ToString(buf)); {
	case strings.HasPrefix(l, "zh"):
		return "zh"
	case strings.HasPrefix(l, "ko"):
		return "ko"
	}
	return "en"
}

const (
	seeMaskNoCloseProcess = 0x00000040
	seeMaskNoAsync        = 0x00000100
)

// shellExecuteInfo is SHELLEXECUTEINFOW.
type shellExecuteInfo struct {
	size          uint32
	mask          uint32
	hwnd          windows.Handle
	verb          *uint16
	file          *uint16
	parameters    *uint16
	directory     *uint16
	show          int32
	instApp       windows.Handle
	idList        uintptr
	class         *uint16
	keyClass      windows.Handle
	hotKey        uint32
	iconOrMonitor windows.Handle
	process       windows.Handle
}

var (
	shell32                      = windows.NewLazySystemDLL("shell32.dll")
	kernel32                     = windows.NewLazySystemDLL("kernel32.dll")
	procShellExecuteExW          = shell32.NewProc("ShellExecuteExW")
	procGetUserDefaultLocaleName = kernel32.NewProc("GetUserDefaultLocaleName")
)
