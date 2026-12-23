//go:build windows || darwin

package main

import (
	"os"
	"os/signal"
	"runtime"
	"sync/atomic"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// quitting: the app itself asked to quit (the tray's Quit, an update, a
// handover), as opposed to the system asking it (macOS: the Dock's Quit,
// Command-Q), which only puts the window away.
var quitting atomic.Bool

// quitApp quits for good.
func quitApp(app *application.App) {
	quitting.Store(true)
	app.Quit()
}

// quitOnSignal quits when the process is told to end. Wails' own handler only
// asks shouldQuit, which on macOS puts the window away instead.
func (s *shell) quitOnSignal() {
	told := make(chan os.Signal, 1)
	signal.Notify(told, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-told
		signal.Stop(told) // a second one ends it at once
		quitApp(s.app)
	}()
}

// shouldQuit answers the system's request to quit. On macOS the app stays
// in the menu bar: the window and the Dock icon go, the daemon's control
// stays at hand. Logging out, restarting and shutting down quit it.
func (s *shell) shouldQuit() bool {
	if runtime.GOOS != "darwin" || quitting.Load() || quitForSession() {
		return true
	}
	s.hideWindow()
	return false
}

// hideWindow puts the main window away (and, on macOS, the Dock icon).
func (s *shell) hideWindow() {
	if s.win != nil {
		s.win.Hide()
	}
	setDockShown(false)
}
