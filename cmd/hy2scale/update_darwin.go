//go:build darwin

package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const applyNow = "--apply" // Windows only

// reopen opens the app $2 once the process $1 is gone. The system takes the
// app for running a moment longer and refuses to open it (-600): again then.
const reopen = `while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
	/usr/bin/open "$2" 2>/dev/null && exit
	sleep 0.5
done`

// ownBundle is the .app this program runs from, where it can be replaced.
func ownBundle() (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	bundle := filepath.Dir(filepath.Dir(filepath.Dir(self)))
	if filepath.Ext(bundle) != ".app" {
		return "", errors.New("not running from an app")
	}
	// opened from the disk image, or moved aside by Gatekeeper: read-only
	if strings.HasPrefix(bundle, "/Volumes/") || strings.Contains(bundle, "/AppTranslocation/") {
		return "", errors.New("move HY2 SCALE to Applications first")
	}
	return bundle, nil
}

// applyUpdate has the installed daemon's program put the downloaded version
// in place, the app and the service (one administrator prompt), then opens
// the new app once this one has exited.
func (s *shell) applyUpdate(ctx context.Context) error {
	if err := s.daemon.Do(ctx, http.MethodPost, "/v1/update/package", nil, nil); err != nil {
		return err
	}
	bundle, err := ownBundle()
	if err != nil {
		return err
	}
	id, err := currentAccount()
	if err != nil {
		return err
	}
	if err := runInstalledElevated("apply-update", "-operator", id, bundle); err != nil {
		return err
	}
	open := exec.Command("/bin/sh", "-c", reopen, "sh", strconv.Itoa(os.Getpid()), bundle)
	open.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := open.Start(); err != nil {
		return err
	}
	go func() { time.Sleep(300 * time.Millisecond); quitApp(s.app) }()
	return nil
}

func dropReplaced([]string) {}
