//go:build windows

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// secondInstance: another copy of the app was started while this one runs.
// A newer copy takes over: this one starts it again, telling it what it
// replaces, and quits (the new one waits for that). An equal or older
// copy only brings this window forward.
func (s *shell) secondInstance(d application.SecondInstanceData) {
	exe := d.AdditionalData["exe"]
	if !newerVersion(d.AdditionalData["version"], Version) || !filepath.IsAbs(exe) || !strings.EqualFold(filepath.Ext(exe), ".exe") {
		s.showWindow()
		return
	}
	if _, err := os.Stat(exe); err != nil {
		s.showWindow()
		return
	}
	role := "portable"
	if runsInstalled() {
		role = "installed"
	}
	if err := exec.Command(exe, "--after", strconv.Itoa(os.Getpid()), "--replaced", role).Start(); err != nil {
		s.showWindow()
		return
	}
	go func() { time.Sleep(200 * time.Millisecond); quitApp(s.app) }()
}

// keepInstalled: the newer copy is not installed after all; the installed
// app opens again in its place.
func (s *shell) keepInstalled() error {
	if err := relaunchInstalled(); err != nil {
		return err
	}
	go func() { time.Sleep(200 * time.Millisecond); quitApp(s.app) }()
	return nil
}

// replacedPortable: a portable run's daemon stops a moment after its app;
// wait for that before starting this one's.
func (s *shell) awaitOldDaemon(ctx context.Context) {
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline) && s.answers(ctx); {
		time.Sleep(200 * time.Millisecond)
	}
}
