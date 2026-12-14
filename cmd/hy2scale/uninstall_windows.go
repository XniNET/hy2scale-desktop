//go:build windows

package main

import (
	"context"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"

	"github.com/xninets/hy2scale-desktop/internal/ipc"
	"github.com/xninets/hy2scale-desktop/internal/uiserver"
	"github.com/xninets/hy2scale-desktop/ui"
)

// runUninstaller is the uninstall window (uninstall.exe starts it from a
// copy of the app outside the install folder): a small window that asks
// whether to delete the data too, then runs the uninstall as administrator
// and shows its steps. After it closes, with the data deleted, the user's
// own folders go too (the window held them while open).
func runUninstaller() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dc := ipc.NewClient(ipc.DefaultPath())
	sh := &shell{daemon: dc, uninstalling: true}
	srv := &uiserver.Server{Addr: uiAddr(), Fallback: true, Assets: ui.FS(), Daemon: dc, Shell: sh, Logf: log.Printf}
	if err := srv.Start(ctx); err != nil {
		log.Fatalf("ui server: %v", err)
	}
	sh.srv = srv
	app := application.New(application.Options{
		Name:    "hy2scale",
		Icon:    appIcon,
		Windows: application.WindowsOptions{WebviewUserDataPath: windowsWebviewData()},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               "io.github.xninets.hy2scale.uninstall",
			OnSecondInstanceLaunch: func(application.SecondInstanceData) { sh.showWindow() },
		},
		OnShutdown: cancel,
	})
	sh.app = app
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "uninstall",
		Title:            "HY2 SCALE",
		Width:            520,
		Height:           420,
		DisableResize:    true,
		Frameless:        true,
		URL:              srv.PageURL("/uninstall"),
		BackgroundColour: application.NewRGB(0xf5, 0xf6, 0xfa),
	})
	sh.win = win
	ownerWindow = func() uintptr { return uintptr(win.NativeWindow()) }
	if err := app.Run(); err != nil {
		log.Print(err)
	}
	if sh.purged {
		cleanUpAfter(os.Getpid(), userDataDirs())
	}
}

// userDataDirs are this user's own folders of the app: the window's data
// and its settings.
func userDataDirs() []string {
	var dirs []string
	for _, env := range []string{"LOCALAPPDATA", "APPDATA"} {
		if base := os.Getenv(env); base != "" {
			dirs = append(dirs, filepath.Join(base, "hy2scale"))
		}
	}
	return dirs
}

// uninstallArgs is the uninstall command for this window.
func uninstallArgs(purge bool) []string {
	args := []string{"uninstall", "-keep", strconv.Itoa(os.Getpid())}
	if purge {
		args = append(args, "-purge")
		for _, dir := range userDataDirs() {
			args = append(args, "-userdata", dir)
		}
	}
	return args
}

// cleanUpAfter starts this program again, hidden, to delete dirs once the
// process pid has exited.
func cleanUpAfter(pid int, dirs []string) {
	self, err := os.Executable()
	if err != nil {
		return
	}
	cmd := exec.Command(self, append([]string{"--clean-up-after", strconv.Itoa(pid)}, dirs...)...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Start()
}

// cleanUp (--clean-up-after PID DIR...): wait for PID to exit, then delete
// the folders of ours among DIR.
func cleanUp(args []string) {
	if len(args) < 1 {
		return
	}
	if pid, err := strconv.ParseUint(args[0], 10, 32); err == nil {
		if h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid)); err == nil {
			windows.WaitForSingleObject(h, 30000)
			windows.CloseHandle(h)
		}
	}
	time.Sleep(time.Second) // the web view's own processes close a moment later
	for _, dir := range args[1:] {
		if filepath.IsAbs(dir) && filepath.Base(dir) == "hy2scale" {
			os.RemoveAll(dir)
		}
	}
}
