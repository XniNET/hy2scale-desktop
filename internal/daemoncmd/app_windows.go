//go:build windows

package daemoncmd

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	ole "github.com/go-ole/go-ole"
	"github.com/go-ole/go-ole/oleutil"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"github.com/xninets/hy2scale-desktop/internal/daemon"
	"github.com/xninets/hy2scale-desktop/internal/uninstaller"
)

// The installed app (install -app): the program in the install folder
// (the service's too), a Start menu shortcut for every user, uninstall.exe
// beside the program, and an entry in the system's list of apps whose
// uninstall runs uninstall.exe.
const uninstallKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\hy2scale`

// appName is the name people see: the Start menu, the list of apps.
const appName = "HY2 SCALE"

type appPaths struct{ shortcut, oldShortcut string }

func installedAppPaths() (appPaths, error) {
	programs, err := windows.KnownFolderPath(windows.FOLDERID_CommonPrograms, 0)
	if err != nil {
		return appPaths{}, err
	}
	return appPaths{shortcut: filepath.Join(programs, appName+".lnk"), oldShortcut: filepath.Join(programs, "hy2scale.lnk")}, nil
}

// installApp adds what makes the installed program an app: the shortcut,
// uninstall.exe and the entry in the list of apps.
func installApp() error {
	progress("app")
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	app, err := installedAppPaths()
	if err != nil {
		return err
	}
	uninstallString := `"` + paths.bin + `" uninstall`
	if b := uninstaller.Bytes(); len(b) > 0 {
		if err := publishFile(paths.uninstaller, bytes.NewReader(b), true, installFileACL); err != nil {
			return fmt.Errorf("uninstall.exe: %w", err)
		}
		uninstallString = `"` + paths.uninstaller + `"`
	}
	_ = os.Remove(app.oldShortcut) // an earlier build's, under the lower-case name
	if err := writeShortcut(app.shortcut, paths.bin); err != nil {
		return fmt.Errorf("Start menu shortcut: %w", err)
	}
	size := uint32(0)
	for _, f := range []string{paths.bin, paths.wintun, paths.uninstaller} {
		if info, err := os.Stat(f); err == nil {
			size += uint32(info.Size() / 1024)
		}
	}
	key, _, err := registry.CreateKey(registry.LOCAL_MACHINE, uninstallKey, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("list of apps: %w", err)
	}
	defer key.Close()
	return errors.Join(
		key.SetStringValue("DisplayName", appName),
		key.SetStringValue("DisplayVersion", daemon.Version),
		key.SetStringValue("Publisher", "xninets"),
		key.SetStringValue("DisplayIcon", paths.bin),
		key.SetStringValue("InstallLocation", paths.binDir),
		key.SetStringValue("UninstallString", uninstallString),
		key.SetDWordValue("NoModify", 1),
		key.SetDWordValue("NoRepair", 1),
		key.SetDWordValue("EstimatedSize", size),
	)
}

// appInstalled: the app is installed (its entry in the list of apps).
func appInstalled() bool {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, uninstallKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	key.Close()
	return true
}

// removeApp takes the installed app away but its files (uninstall does
// those): its running windows, the shortcuts and the entry.
func removeApp() error {
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	app, err := installedAppPaths()
	if err != nil {
		return err
	}
	stopAppInstances(paths.bin)
	var errs []error
	for _, lnk := range []string{app.shortcut, app.oldShortcut} {
		if err := os.Remove(lnk); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	if err := registry.DeleteKey(registry.LOCAL_MACHINE, uninstallKey); err != nil && !errors.Is(err, registry.ErrNotExist) {
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}

// stopAppInstances ends the app's windows running from exe, except this
// process and the one that started it (an uninstall from the list of apps
// or from the app waits for this one).
func stopAppInstances(exe string) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return
	}
	defer windows.CloseHandle(snap)
	self, parent := uint32(os.Getpid()), uint32(os.Getppid())
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err := windows.Process32First(snap, &entry); err == nil; err = windows.Process32Next(snap, &entry) {
		if entry.ProcessID == self || entry.ProcessID == parent ||
			!strings.EqualFold(windows.UTF16ToString(entry.ExeFile[:]), filepath.Base(exe)) {
			continue
		}
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, entry.ProcessID)
		if err != nil {
			continue
		}
		buf := make([]uint16, windows.MAX_LONG_PATH)
		n := uint32(len(buf))
		if windows.QueryFullProcessImageName(h, 0, &buf[0], &n) == nil && strings.EqualFold(windows.UTF16ToString(buf[:n]), exe) {
			if windows.TerminateProcess(h, 0) == nil {
				windows.WaitForSingleObject(h, 5000)
			}
		}
		windows.CloseHandle(h)
	}
}

// writeShortcut makes a .lnk at path that starts target.
func writeShortcut(path, target string) error {
	if err := ole.CoInitializeEx(0, ole.COINIT_APARTMENTTHREADED); err != nil {
		var oleErr *ole.OleError
		if !errors.As(err, &oleErr) || oleErr.Code() != 1 { // S_FALSE: already initialised
			return err
		}
	}
	defer ole.CoUninitialize()
	unknown, err := oleutil.CreateObject("WScript.Shell")
	if err != nil {
		return err
	}
	defer unknown.Release()
	shell, err := unknown.QueryInterface(ole.IID_IDispatch)
	if err != nil {
		return err
	}
	defer shell.Release()
	result, err := oleutil.CallMethod(shell, "CreateShortcut", path)
	if err != nil {
		return err
	}
	link := result.ToIDispatch()
	defer link.Release()
	if _, err := oleutil.PutProperty(link, "TargetPath", target); err != nil {
		return err
	}
	if _, err := oleutil.PutProperty(link, "WorkingDirectory", filepath.Dir(target)); err != nil {
		return err
	}
	_, err = oleutil.CallMethod(link, "Save")
	return err
}

// elevated reports whether this process runs as administrator; commands
// that need it start themselves again as administrator otherwise (an
// uninstall from the list of apps runs with the user's rights).
func elevated() bool { return windows.GetCurrentProcessToken().IsElevated() }

// asAdministrator runs this command again as administrator (the UAC
// prompt), waits, and returns its exit code.
func asAdministrator() int {
	self, err := os.Executable()
	if err != nil {
		return 1
	}
	params := make([]string, 0, len(os.Args)-1)
	for _, a := range os.Args[1:] {
		params = append(params, windows.EscapeArg(a))
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, _ := windows.UTF16PtrFromString(self)
	par, _ := windows.UTF16PtrFromString(strings.Join(params, " "))
	info := shellExecuteInfo{mask: 0x40 | 0x100, verb: verb, file: file, parameters: par, show: windows.SW_HIDE} // NOCLOSEPROCESS | NOASYNC
	info.size = uint32(unsafe.Sizeof(info))
	if r, _, _ := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&info))); r == 0 || info.process == 0 {
		return 1
	}
	defer windows.CloseHandle(info.process)
	windows.WaitForSingleObject(info.process, windows.INFINITE)
	var code uint32
	if windows.GetExitCodeProcess(info.process, &code) != nil {
		return 1
	}
	return int(code)
}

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

var procShellExecuteExW = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW")

// needsElevation: an administrator command started without the rights.
func needsElevation() bool { return !elevated() }
