//go:build windows

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"time"

	"golang.org/x/sys/windows"
)

// startPortable starts the daemon for this run of the app (hy2scaled
// attach) and waits until it answers. It stops by itself when the app
// exits.
func (s *shell) startPortable(ctx context.Context) error {
	if installed, _ := serviceInstalled(); installed {
		return errors.New("the service is installed")
	}
	if s.answers(ctx) {
		s.attached.Store(true) // started earlier in this run
		return nil
	}
	bin, err := daemonPath()
	if err != nil {
		return err
	}
	id, err := currentAccount()
	if err != nil {
		return err
	}
	process, report, err := startElevated(bin, "attach", "-parent", strconv.Itoa(os.Getpid()), "-operator", id)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(process)
	defer report.close()
	deadline := time.Now().Add(30 * time.Second)
	for {
		if s.answers(ctx) {
			s.attached.Store(true)
			return nil
		}
		if ev, _ := windows.WaitForSingleObject(process, 300); ev == windows.WAIT_OBJECT_0 {
			if err := exitError(process, report, "attach"); err != nil {
				return err
			}
			return errors.New("hy2scaled attach stopped")
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return fmt.Errorf("the service does not answer")
		}
	}
}

// stopPortable stops the daemon this app started, and waits until it no
// longer answers (before the service is installed in its place).
func (s *shell) stopPortable(ctx context.Context) error {
	if !s.attached.Load() {
		return nil
	}
	c, cancel := context.WithTimeout(ctx, 2*time.Second)
	err := s.daemon.Do(c, "POST", "/v1/detach", nil, nil)
	cancel()
	if err != nil {
		return fmt.Errorf("stop the portable service: %w", err)
	}
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(200 * time.Millisecond) {
		if !s.answers(ctx) {
			s.attached.Store(false)
			return nil
		}
	}
	return errors.New("the portable service did not stop")
}
