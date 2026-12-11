//go:build windows

package main

import (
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
func runElevated(bin string, args ...string) error {
	var params []string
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
	info.size = uint32(unsafe.Sizeof(info))
	if r, _, e := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&info))); r == 0 {
		if errors.Is(e, windows.ERROR_CANCELLED) {
			return fmt.Errorf("cancelled")
		}
		return fmt.Errorf("start as administrator: %w", e)
	}
	if info.process == 0 {
		return errors.New("start as administrator: no process")
	}
	defer windows.CloseHandle(info.process)
	if ev, err := windows.WaitForSingleObject(info.process, windows.INFINITE); err != nil || ev != windows.WAIT_OBJECT_0 {
		return fmt.Errorf("wait for hy2scaled %s: %v (%#x)", args[0], err, ev)
	}
	var code uint32
	if err := windows.GetExitCodeProcess(info.process, &code); err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("hy2scaled %s failed (exit %d; see the Application event log)", args[0], code)
	}
	return nil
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
