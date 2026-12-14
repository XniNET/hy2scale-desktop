//go:build windows

package daemoncmd

import (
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
)

// The installed app (install -app): the app's executable in its own
// folder under the service's, which users may read and run; a Start menu
// shortcut for every user; an entry in the system's list of apps, whose
// uninstall runs the app's executable with "uninstall".
const (
	appDirACL    = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)"
	appFileACL   = "O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)"
	uninstallKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\hy2scale`
)

// appName is the name people see: the Start menu, the list of apps.
const appName = "HY2 SCALE"

type appPaths struct{ dir, exe, shortcut, oldShortcut string }

func installedAppPaths() (appPaths, error) {
	paths, err := windowsServicePaths()
	if err != nil {
		return appPaths{}, err
	}
	programs, err := windows.KnownFolderPath(windows.FOLDERID_CommonPrograms, 0)
	if err != nil {
		return appPaths{}, err
	}
	dir := filepath.Join(paths.binDir, "app")
	return appPaths{dir: dir, exe: filepath.Join(dir, "hy2scale.exe"), shortcut: filepath.Join(programs, appName+".lnk"),
		oldShortcut: filepath.Join(programs, "hy2scale.lnk")}, nil
}

// installApp copies this executable (the single-file app) into place and
// adds the shortcut and the entry in the list of apps.
func installApp() error {
	progress("app")
	app, err := installedAppPaths()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if err := makeDir(app.dir, appDirACL); err != nil {
		return err
	}
	if !strings.EqualFold(filepath.Clean(self), filepath.Clean(app.exe)) {
		stopAppInstances(app.exe)
		in, err := os.Open(self)
		if err != nil {
			return err
		}
		err = publishFile(app.exe, in, true, appFileACL)
		in.Close()
		if err != nil {
			return fmt.Errorf("copy the app: %w", err)
		}
	}
	_ = os.Remove(app.oldShortcut) // an earlier build's, under the lower-case name
	if err := writeShortcut(app.shortcut, app.exe); err != nil {
		return fmt.Errorf("Start menu shortcut: %w", err)
	}
	size := uint32(0)
	if info, err := os.Stat(app.exe); err == nil {
		size = uint32(info.Size() / 1024)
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
		key.SetStringValue("DisplayIcon", app.exe),
		key.SetStringValue("InstallLocation", app.dir),
		key.SetStringValue("UninstallString", `"`+app.exe+`" uninstall`),
		key.SetDWordValue("NoModify", 1),
		key.SetDWordValue("NoRepair", 1),
		key.SetDWordValue("EstimatedSize", size),
	)
}

// removeApp takes the installed app away: its running windows, the
// shortcut, the entry and the files. It returns the file and folder left
// for after this process (this executable, or its caller's, is in use).
func removeApp() (files, dirs []string, err error) {
	app, err := installedAppPaths()
	if err != nil {
		return nil, nil, err
	}
	stopAppInstances(app.exe)
	errs := []error{}
	for _, lnk := range []string{app.shortcut, app.oldShortcut} {
		if err := os.Remove(lnk); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	if err := registry.DeleteKey(registry.LOCAL_MACHINE, uninstallKey); err != nil && !errors.Is(err, registry.ErrNotExist) {
		errs = append(errs, err)
	}
	self, _ := os.Executable()
	if strings.EqualFold(filepath.Clean(self), filepath.Clean(app.exe)) || removeServiceBinary(app.exe) != nil {
		return []string{app.exe}, []string{app.dir}, errors.Join(errs...)
	}
	if err := os.Remove(app.dir); err != nil && !errors.Is(err, os.ErrNotExist) {
		errs = append(errs, err)
	}
	return nil, nil, errors.Join(errs...)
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
