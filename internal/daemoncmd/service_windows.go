//go:build windows

package daemoncmd

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"github.com/xninet/hy2scale-desktop/internal/selfupdate"
	"github.com/xninet/hy2scale-desktop/internal/wintundll"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
	"golang.org/x/sys/windows/svc/mgr"
)

const (
	serviceName    = "hy2scaled"
	serviceDirACL  = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
	serviceFileACL = "O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)"
	// the install folder, as Program Files: users read and run, only
	// administrators (and the system) change (the data folder above keeps
	// out users: it holds the configuration and the credentials)
	installDirACL  = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)"
	installFileACL = "O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)"
	serviceTimeout = 60 * time.Second
	servicePoll    = 200 * time.Millisecond
	eventSourceKey = `SYSTEM\CurrentControlSet\Services\EventLog\Application\hy2scaled`
)

// The install folder holds one program, the app that is the service too,
// with wintun.dll beside it and uninstall.exe; the data folder holds the
// configuration. Earlier builds kept the service as hy2scaled.exe and the
// app in an app folder (oldBin, oldAppDir): an update moves them over.
type servicePaths struct {
	binDir, dataDir, bin, config, wintun, uninstaller string
	oldBin, oldAppDir                                 string
}

func windowsServicePaths() (servicePaths, error) {
	programFiles, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		return servicePaths{}, err
	}
	programData, err := windows.KnownFolderPath(windows.FOLDERID_ProgramData, 0)
	if err != nil {
		return servicePaths{}, err
	}
	paths := servicePaths{binDir: filepath.Join(programFiles, "hy2scale"), dataDir: filepath.Join(programData, "hy2scale")}
	paths.bin = filepath.Join(paths.binDir, "hy2scale.exe")
	paths.config = filepath.Join(paths.dataDir, "hy2scale.yaml")
	paths.wintun = filepath.Join(paths.binDir, "wintun.dll")
	paths.uninstaller = filepath.Join(paths.binDir, "uninstall.exe")
	paths.oldBin = filepath.Join(paths.binDir, "hy2scaled.exe")
	paths.oldAppDir = filepath.Join(paths.binDir, "app")
	return paths, nil
}

func checkServicePath(path, acl string, directory bool) error {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	attrs, err := windows.GetFileAttributes(name)
	if err != nil {
		return err
	}
	if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || (attrs&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != directory {
		return fmt.Errorf("unexpected file type for %s", path)
	}
	actual, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := actual.Owner()
	if err != nil {
		return err
	}
	control, _, err := actual.Control()
	if err != nil {
		return err
	}
	expected, err := windows.SecurityDescriptorFromString(acl)
	if err != nil {
		return err
	}
	_, actualDACL, _ := strings.Cut(actual.String(), "D:")
	_, expectedDACL, _ := strings.Cut(expected.String(), "D:")
	actualDACL = strings.TrimLeft(actualDACL, "PAI")
	if !directory {
		actualDACL = strings.ReplaceAll(actualDACL, ";ID;", ";;")
	}
	if (owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) || owner.IsWellKnown(windows.WinLocalSystemSid)) &&
		(!directory || control&windows.SE_DACL_PROTECTED != 0) && actualDACL == strings.TrimLeft(expectedDACL, "PAI") {
		return nil
	}
	return fmt.Errorf("unexpected permissions for %s; expected only SYSTEM and Administrators", path)
}

func makeServiceDir(path string) error { return makeDir(path, serviceDirACL) }

// makeInstallDir makes the install folder, or gives the one there the
// install folder's permissions (an earlier build kept users out of it).
// Only a real folder owned by the administrators or the system is taken.
func makeInstallDir(path string) error {
	if err := makeDir(path, installDirACL); err == nil {
		return nil
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	attrs, err := windows.GetFileAttributes(name)
	if err != nil {
		return err
	}
	if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || attrs&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return fmt.Errorf("unexpected file type for %s", path)
	}
	actual, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := actual.Owner()
	if err != nil {
		return err
	}
	if !owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) && !owner.IsWellKnown(windows.WinLocalSystemSid) {
		return fmt.Errorf("unexpected owner of %s", path)
	}
	descriptor, err := windows.SecurityDescriptorFromString(installDirACL)
	if err != nil {
		return err
	}
	dacl, _, err := descriptor.DACL()
	if err != nil {
		return err
	}
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		return err
	}
	return checkServicePath(path, installDirACL, true)
}

// putProgram puts this executable into the install folder as the program,
// and wintun.dll beside it (the one this build carries, or the one beside
// this executable). It returns what it wrote.
func putProgram(paths servicePaths, self string, replace bool) ([]string, error) {
	var put []string
	if !strings.EqualFold(filepath.Clean(self), filepath.Clean(paths.bin)) {
		in, err := os.Open(self)
		if err != nil {
			return put, err
		}
		err = publishFile(paths.bin, in, replace, installFileACL)
		in.Close()
		if err != nil {
			return put, fmt.Errorf("copy the program: %w", err)
		}
		put = append(put, paths.bin)
	}
	var dll io.Reader
	if b := wintundll.Bytes(); len(b) > 0 {
		dll = bytes.NewReader(b)
	} else if f, err := os.Open(filepath.Join(filepath.Dir(self), "wintun.dll")); err == nil {
		defer f.Close()
		dll = f
	}
	if dll != nil {
		if err := publishFile(paths.wintun, dll, true, installFileACL); err != nil {
			return put, fmt.Errorf("copy Wintun DLL: %w", err)
		}
		put = append(put, paths.wintun)
	}
	return put, nil
}

// removeOldLayout takes away an earlier build's files (the service as
// hy2scaled.exe, the app in its own folder); what is in use goes later.
func removeOldLayout(paths servicePaths) {
	old := filepath.Join(paths.oldAppDir, "hy2scale.exe")
	stopAppInstances(old)
	var later []string
	for _, f := range []string{paths.oldBin, old} {
		if err := removeServiceBinary(f); err != nil {
			later = append(later, f)
		}
	}
	if len(later) == 0 {
		os.Remove(paths.oldAppDir)
		return
	}
	deleteAfterExit(later, []string{paths.oldAppDir})
}

// makeDir creates path with acl (or checks the one there has it).
func makeDir(path, acl string) error {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	descriptor, err := windows.SecurityDescriptorFromString(acl)
	if err != nil {
		return err
	}
	attrs := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: descriptor}
	if err := windows.CreateDirectory(name, &attrs); err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return err
	}
	return checkServicePath(path, acl, true)
}

// Publish a complete copy without overwriting an existing destination.
func copyServiceFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s is not a regular file", src)
	}
	return publishServiceFile(dst, in, false)
}

// publishServiceFile writes r to a temporary file beside dst with the
// protected ACL, then moves it into place (replacing dst only when
// replace is set).
func publishServiceFile(dst string, r io.Reader, replace bool) error {
	return publishFile(dst, r, replace, serviceFileACL)
}

// publishFile is publishServiceFile with the given ACL.
func publishFile(dst string, r io.Reader, replace bool, acl string) error {
	out, err := os.CreateTemp(filepath.Dir(dst), ".hy2scaled-*")
	if err != nil {
		return err
	}
	defer os.Remove(out.Name())
	_, err = io.Copy(out, r)
	if err := errors.Join(err, out.Close()); err != nil {
		return err
	}
	descriptor, err := windows.SecurityDescriptorFromString(acl)
	if err != nil {
		return err
	}
	owner, _, err := descriptor.Owner()
	if err != nil {
		return err
	}
	dacl, _, err := descriptor.DACL()
	if err != nil {
		return err
	}
	if err := windows.SetNamedSecurityInfo(out.Name(), windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		owner, nil, dacl, nil); err != nil {
		return err
	}
	from, err := windows.UTF16PtrFromString(out.Name())
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(dst)
	if err != nil {
		return err
	}
	var flags uint32
	if replace {
		flags = windows.MOVEFILE_REPLACE_EXISTING
	}
	// The file may be in use a little longer: the service counts as stopped
	// before its process has gone, and a scanner may be reading the program.
	for deadline := time.Now().Add(fileInUse); ; time.Sleep(servicePoll) {
		err := windows.MoveFileEx(from, to, flags)
		if !replace || !errors.Is(err, windows.ERROR_ACCESS_DENIED) && !errors.Is(err, windows.ERROR_SHARING_VIOLATION) ||
			time.Now().After(deadline) {
			return err
		}
	}
}

// fileInUse bounds the wait for a file that is to be replaced.
const fileInUse = 20 * time.Second

// checkOperator: a Windows SID.
func checkOperator(id string) error {
	if _, err := windows.StringToSid(id); err != nil {
		return fmt.Errorf("operator %q is not a SID: %w", id, err)
	}
	return nil
}

// writeOperators adds ids to the operators file beside the configuration.
func writeOperators(paths servicePaths, ids []string) error {
	path := filepath.Join(paths.dataDir, operatorsName)
	if err := checkServicePath(path, serviceFileACL, false); err != nil && !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return err
	}
	have, err := loadOperators(path)
	if err != nil {
		return err
	}
	return publishServiceFile(path, bytes.NewReader(formatOperators(addOperators(have, ids...))), true)
}

// allow adds an operator and restarts the service to apply it.
func allow(id string) error {
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	if err := makeServiceDir(paths.dataDir); err != nil {
		return err
	}
	if err := writeOperators(paths, []string{id}); err != nil {
		return err
	}
	return restart()
}

func registerServiceLog() error {
	key, _, err := registry.CreateKey(registry.LOCAL_MACHINE, eventSourceKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	return errors.Join(
		key.SetDWordValue("CustomSource", 1),
		key.SetExpandStringValue("EventMessageFile", `%SystemRoot%\System32\EventCreate.exe`),
		key.SetDWordValue("TypesSupported", eventlog.Info|eventlog.Warning|eventlog.Error),
	)
}

// install installs or updates the service, and with app the app as well.
func install(cfg string, operators []string, app bool) error {
	// an installed app stays one: updating only the service (the app's
	// update bar) updates the app's parts too (the program is one file)
	app = app || appInstalled()
	if err := installService(cfg, operators); err != nil {
		return err
	}
	if app {
		return installApp()
	}
	return nil
}

func installService(cfg string, operators []string) (err error) {
	manager, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("open SCM (requires administrator): %w", err)
	}
	defer manager.Disconnect()
	if existing, openErr := manager.OpenService(serviceName); openErr == nil {
		existing.Close()
		return upgrade(manager, operators)
	} else if !errors.Is(openErr, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return openErr
	}
	progress("prepare")
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if err := makeServiceDir(paths.dataDir); err != nil {
		return err
	}
	// A configuration published by this install is taken back if the
	// install fails, so that a corrected file is used next time; one that
	// was already there stays.
	newConfig := false
	if err := checkServicePath(paths.config, serviceFileACL, false); errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		if cfg == "" {
			return fmt.Errorf("first install requires a configuration file")
		}
		if err := copyServiceFile(cfg, paths.config); err != nil {
			return fmt.Errorf("copy configuration: %w", err)
		}
		newConfig = true
	} else if err != nil {
		return err
	}
	rollbackConfig := true
	defer func() {
		if err != nil && newConfig && rollbackConfig {
			if rmErr := os.Remove(paths.config); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
				err = errors.Join(err, fmt.Errorf("rollback configuration: %w", rmErr))
			}
		}
	}()
	if err := writeOperators(paths, operators); err != nil {
		return fmt.Errorf("operators: %w", err)
	}
	if err := makeInstallDir(paths.binDir); err != nil {
		return err
	}
	var copied []string
	rollbackFiles := true
	defer func() {
		if err != nil && rollbackFiles {
			for _, path := range copied {
				err = errors.Join(err, removeServiceBinary(path))
			}
		}
	}()
	progress("copy")
	put, err := putProgram(paths, self, false)
	copied = append(copied, put...)
	if err != nil {
		return err
	}
	progress("register")
	service, err := manager.CreateService(serviceName, paths.bin, mgr.Config{
		DisplayName: "hy2scale", StartType: mgr.StartAutomatic,
		ServiceStartName: "LocalSystem", ErrorControl: mgr.ErrorNormal,
	}, "-config", paths.config)
	if err != nil {
		return err
	}
	defer func() {
		defer service.Close()
		if err != nil {
			if stopErr := disableAndStopWindowsService(service); stopErr != nil {
				rollbackFiles = false
				rollbackConfig = false // the service may still use it
				err = errors.Join(err, fmt.Errorf("rollback stop: %w", stopErr))
			} else if deleteErr := service.Delete(); deleteErr != nil {
				rollbackFiles = false
				rollbackConfig = false
				err = errors.Join(err, fmt.Errorf("rollback delete: %w", deleteErr))
			} else {
				err = errors.Join(err, removeServiceLog())
			}
		}
	}()
	if err := registerServiceLog(); err != nil {
		return err
	}
	if err := setServiceSecurity(service); err != nil {
		return err
	}
	if err := service.SetRecoveryActions([]mgr.RecoveryAction{{Type: mgr.ServiceRestart, Delay: 5 * time.Second}}, 86400); err != nil {
		return err
	}
	if err := service.SetRecoveryActionsOnNonCrashFailures(true); err != nil {
		return err
	}
	progress("start")
	if err := service.Start(); err != nil {
		return err
	}
	for deadline := time.Now().Add(serviceTimeout); time.Now().Before(deadline); time.Sleep(servicePoll) {
		status, err := service.Query()
		if err != nil {
			return err
		}
		switch status.State {
		case svc.Running:
			return nil
		case svc.Stopped:
			return fmt.Errorf("service stopped during startup (Win32 exit %d, service exit %d); see the Application event log", status.Win32ExitCode, status.ServiceSpecificExitCode)
		}
	}
	return fmt.Errorf("timed out waiting for %s to start", serviceName)
}

func disableAndStopWindowsService(service *mgr.Service) error {
	if err := windows.ChangeServiceConfig(service.Handle, windows.SERVICE_NO_CHANGE, windows.SERVICE_DISABLED,
		windows.SERVICE_NO_CHANGE, nil, nil, nil, nil, nil, nil, nil); err != nil {
		return fmt.Errorf("disable service before stopping: %w", err)
	}
	stopSent := false
	for deadline := time.Now().Add(serviceTimeout); time.Now().Before(deadline); time.Sleep(servicePoll) {
		status, err := service.Query()
		if err != nil {
			return err
		}
		switch status.State {
		case svc.Stopped:
			return nil
		case svc.StartPending, svc.StopPending:
		default:
			if !stopSent {
				if _, err := service.Control(svc.Stop); err == nil {
					stopSent = true
				} else if !errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) && !errors.Is(err, windows.ERROR_SERVICE_CANNOT_ACCEPT_CTRL) {
					return err
				}
			}
		}
	}
	return fmt.Errorf("timed out waiting for %s cleanup", serviceName)
}

func removeServiceLog() error {
	if err := eventlog.Remove(serviceName); !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return err
	}
	return nil
}

func removeServiceBinary(path string) error {
	deadline := time.Now().Add(5 * time.Second)
	for {
		err := os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if time.Now().After(deadline) || (!errors.Is(err, windows.ERROR_SHARING_VIOLATION) && !errors.Is(err, windows.ERROR_ACCESS_DENIED)) {
			return err
		}
		time.Sleep(servicePoll)
	}
}

func uninstall(opts uninstallOptions) error {
	manager, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("open SCM (requires administrator): %w", err)
	}
	defer manager.Disconnect()
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	progress("halt")
	// every copy of the app first (the installed one, portable ones, whose
	// daemons then put the system back), then the service
	stopAllApps(opts.keep)
	service, err := manager.OpenService(serviceName)
	if err == nil {
		if err := disableAndStopWindowsService(service); err != nil {
			service.Close()
			return err
		}
		err = service.Delete()
		service.Close()
		if err != nil {
			return err
		}
	} else if !errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return err
	}
	progress("remove")
	errs := []error{removeApp(), removeServiceLog()}
	os.RemoveAll(filepath.Join(paths.dataDir, selfupdate.DirName))
	if _, err := os.Stat(paths.binDir); err == nil {
		os.RemoveAll(filepath.Join(paths.binDir, selfupdate.DirName))
		// Windows does not delete a running program: run from the install
		// folder (not by uninstall.exe, which runs a copy elsewhere), this
		// one and what is in use go once this process has exited.
		var later []string
		running := runningPrograms()
		for _, f := range []string{paths.bin, paths.wintun, paths.uninstaller, paths.oldBin, filepath.Join(paths.oldAppDir, "hy2scale.exe")} {
			if running[strings.ToLower(filepath.Clean(f))] || removeServiceBinary(f) != nil {
				later = append(later, f)
			}
		}
		if len(later) > 0 {
			errs = append(errs, deleteAfterExit(later, []string{paths.oldAppDir, paths.binDir}))
		} else {
			os.Remove(paths.oldAppDir)
			errs = append(errs, os.Remove(paths.binDir))
		}
	}
	if opts.purge {
		progress("purge")
		errs = append(errs, os.RemoveAll(paths.dataDir))
		for _, dir := range opts.userData {
			// only a folder of ours (the window's own data may still be in
			// use: the app deletes it again once it has closed)
			if filepath.IsAbs(dir) && strings.EqualFold(filepath.Base(dir), "hy2scale") {
				os.RemoveAll(dir)
			}
		}
	}
	forgetOwnCopy(paths)
	return errors.Join(errs...)
}

// stopAllApps ends every copy of the app but this process, the one that
// started it and keep (the uninstall window).
func stopAllApps(keep uint32) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return
	}
	defer windows.CloseHandle(snap)
	self, parent := uint32(os.Getpid()), uint32(os.Getppid())
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err := windows.Process32First(snap, &entry); err == nil; err = windows.Process32Next(snap, &entry) {
		name := strings.ToLower(windows.UTF16ToString(entry.ExeFile[:]))
		if entry.ProcessID == self || entry.ProcessID == parent || entry.ProcessID == keep ||
			!strings.HasPrefix(name, "hy2scale") || !strings.HasSuffix(name, ".exe") {
			continue
		}
		if h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, entry.ProcessID); err == nil {
			if windows.TerminateProcess(h, 0) == nil {
				windows.WaitForSingleObject(h, 5000)
			}
			windows.CloseHandle(h)
		}
	}
}

// forgetOwnCopy: run as the copy uninstall.exe made outside the install
// folder, this program (and its folder) go at the next restart.
func forgetOwnCopy(paths servicePaths) {
	self, err := os.Executable()
	if err != nil || strings.HasPrefix(strings.ToLower(filepath.Clean(self)), strings.ToLower(paths.binDir)+`\`) {
		return
	}
	if !strings.HasPrefix(strings.ToLower(filepath.Base(filepath.Dir(self))), "hy2scale-uninstall") {
		return
	}
	for _, f := range []string{self, filepath.Dir(self)} {
		if name, err := windows.UTF16PtrFromString(f); err == nil {
			windows.MoveFileEx(name, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
		}
	}
}

// deleteAfterExit removes files and then their (empty) folders, in
// order, after this process (and the app that waits for it) has exited,
// from a detached cmd that waits a moment first. The paths are the fixed
// install location, quoted for cmd.
func deleteAfterExit(files, dirs []string) error {
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	all := strings.Join(append(append([]string{}, files...), dirs...), "")
	if strings.ContainsAny(all, `"%&|<>^`) {
		return fmt.Errorf("unexpected characters in %s", all)
	}
	script := ""
	for _, f := range files {
		script += fmt.Sprintf(` & del /f /q "%s"`, f)
	}
	for _, d := range dirs {
		script += fmt.Sprintf(` & rmdir "%s"`, d)
	}
	cmdExe := filepath.Join(sys, "cmd.exe")
	c := exec.Command(cmdExe)
	c.SysProcAttr = &syscall.SysProcAttr{
		HideWindow: true,
		// a console of its own, hidden, which ping shares (detached, cmd
		// had none and ping opened a visible one)
		CreationFlags: windows.CREATE_NO_WINDOW,
		CmdLine:       fmt.Sprintf(`"%s" /d /c "%s -n 6 127.0.0.1 >nul%s"`, cmdExe, filepath.Join(sys, "PING.EXE"), script),
	}
	return c.Start()
}

func serviceRun() (bool, error) {
	underSCM, err := svc.IsWindowsService()
	if err != nil {
		return true, err
	}
	if !underSCM {
		return false, nil
	}
	return true, svc.Run(serviceName, daemonService{})
}

type daemonService struct{}

func (daemonService) Execute(_ []string, requests <-chan svc.ChangeRequest, updates chan<- svc.Status) (bool, uint32) {
	status := svc.Status{State: svc.StartPending, CheckPoint: 1, WaitHint: 10000}
	updates <- status
	logger, _ := eventlog.Open(serviceName)
	if logger != nil {
		defer logger.Close()
		logger.Info(1, "hy2scaled is starting")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ready := make(chan struct{})
	done := make(chan error, 1)
	if paths, err := windowsServicePaths(); err == nil {
		// every user may run it from there, only administrators change it
		selfupdate.Dir = filepath.Join(paths.binDir, selfupdate.DirName)
	}
	go func() { done <- runContext(ctx, func() { close(ready) }, nil) }()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ready:
			ready = nil
			if status.State == svc.StartPending {
				status = svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
				updates <- status
				if logger != nil {
					logger.Info(2, "hy2scaled is running")
				}
			}
		case request := <-requests:
			switch request.Cmd {
			case svc.Interrogate:
				updates <- status
			case svc.Stop, svc.Shutdown:
				if status.State != svc.StopPending {
					status = svc.Status{State: svc.StopPending, CheckPoint: 1, WaitHint: 10000}
					updates <- status
					cancel()
					if logger != nil {
						logger.Info(3, "hy2scaled is stopping")
					}
				}
			}
		case <-ticker.C:
			if status.State != svc.Running {
				status.CheckPoint++
				updates <- status
			}
		case err := <-done:
			if err != nil || status.State != svc.StopPending {
				if logger != nil {
					logger.Error(4, "hy2scaled exited unexpectedly; check the configuration and daemon prerequisites")
				}
				return true, 1
			}
			if logger != nil {
				logger.Info(5, "hy2scaled finished shutting down")
			}
			return false, 0
		}
	}
}

// restart stops the installed service (waiting for its cleanup) and
// starts it again.
func restart() error {
	manager, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("open SCM (requires administrator): %w", err)
	}
	defer manager.Disconnect()
	service, err := manager.OpenService(serviceName)
	if err != nil {
		return err
	}
	defer service.Close()
	if err := stopWait(service); err != nil {
		return err
	}
	return startWait(service)
}

// stopWait stops the service and waits until it has.
func stopWait(service *mgr.Service) error {
	stopSent := false
	for deadline := time.Now().Add(serviceTimeout); time.Now().Before(deadline); time.Sleep(servicePoll) {
		status, err := service.Query()
		if err != nil {
			return err
		}
		switch status.State {
		case svc.Stopped:
			return nil
		case svc.StartPending, svc.StopPending:
		default:
			if !stopSent {
				// The state may change between Query and Control: query
				// again until the deadline instead of failing.
				if _, err := service.Control(svc.Stop); err == nil {
					stopSent = true
				} else if !errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) && !errors.Is(err, windows.ERROR_SERVICE_CANNOT_ACCEPT_CTRL) {
					return err
				}
			}
		}
	}
	return fmt.Errorf("timed out waiting for %s to stop", serviceName)
}

// startWait starts the service and waits until it runs.
func startWait(service *mgr.Service) error {
	if err := service.Start(); err != nil {
		return err
	}
	for deadline := time.Now().Add(serviceTimeout); time.Now().Before(deadline); time.Sleep(servicePoll) {
		status, err := service.Query()
		if err != nil {
			return err
		}
		switch status.State {
		case svc.Running:
			return nil
		case svc.Stopped:
			return fmt.Errorf("service stopped during startup (Win32 exit %d, service exit %d); see the Application event log", status.Win32ExitCode, status.ServiceSpecificExitCode)
		}
	}
	return fmt.Errorf("timed out waiting for %s to start", serviceName)
}

// serviceSDDL is the service's own security: the system and
// administrators manage it; interactive users may query and start it (a
// stopped service comes back without an administrator), not stop or
// change it.
const serviceSDDL = "D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWRPLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)"

func setServiceSecurity(service *mgr.Service) error {
	sd, err := windows.SecurityDescriptorFromString(serviceSDDL)
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetSecurityInfo(service.Handle, windows.SE_SERVICE, windows.DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
}

// upgrade replaces the installed service's program (and Wintun DLL) with
// this one, adds operators and starts it again; the configuration stays.
// It is what install does when the service exists: an update, or a
// repair of a broken installation.
func upgrade(manager *mgr.Mgr, operators []string) error {
	progress("prepare")
	service, err := manager.OpenService(serviceName)
	if err != nil {
		return err
	}
	defer service.Close()
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if err := makeServiceDir(paths.dataDir); err != nil {
		return err
	}
	if err := makeInstallDir(paths.binDir); err != nil {
		return err
	}
	progress("stop")
	if err := stopWait(service); err != nil {
		return err
	}
	// the installed app's windows hold the program too (repairing from
	// the installed copy itself replaces nothing: putProgram skips it)
	stopAppInstances(paths.bin)
	progress("copy")
	if _, err := putProgram(paths, self, true); err != nil {
		// the installed program is still there: it goes on
		return errors.Join(err, startWait(service))
	}
	if err := writeOperators(paths, operators); err != nil {
		return fmt.Errorf("operators: %w", err)
	}
	progress("register")
	// the program's place, as an earlier build may have had it elsewhere
	command, err := windows.UTF16PtrFromString(windows.EscapeArg(paths.bin) + " -config " + windows.EscapeArg(paths.config))
	if err != nil {
		return err
	}
	if err := windows.ChangeServiceConfig(service.Handle, windows.SERVICE_NO_CHANGE, windows.SERVICE_AUTO_START,
		windows.SERVICE_NO_CHANGE, command, nil, nil, nil, nil, nil, nil); err != nil {
		return err
	}
	removeOldLayout(paths)
	if err := setServiceSecurity(service); err != nil {
		return err
	}
	if err := registerServiceLog(); err != nil {
		return err
	}
	progress("start")
	return startWait(service)
}

func replaceServiceFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	return publishServiceFile(dst, in, true)
}

// progress tells the app that asked for an install (through its report
// pipe) which step it has reached; the app shows it as it goes.
func progress(step string) { log.Printf("progress %s", step) }

// runningPrograms: this program and the one that started it (lower case),
// which cannot be deleted before they exit.
func runningPrograms() map[string]bool {
	out := map[string]bool{}
	if self, err := os.Executable(); err == nil {
		out[strings.ToLower(filepath.Clean(self))] = true
	}
	if h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(os.Getppid())); err == nil {
		buf := make([]uint16, windows.MAX_LONG_PATH)
		n := uint32(len(buf))
		if windows.QueryFullProcessImageName(h, 0, &buf[0], &n) == nil {
			out[strings.ToLower(filepath.Clean(windows.UTF16ToString(buf[:n])))] = true
		}
		windows.CloseHandle(h)
	}
	return out
}
