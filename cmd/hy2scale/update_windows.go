//go:build windows

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Arguments of the copy an update starts: applyUpdate, it is to install
// itself at once; replacesFile FILE, the portable copy it came instead of.
const (
	applyNow     = "--apply"
	replacesFile = "--replaces"
)

// releasedName is a portable copy under its release's name; one the user
// renamed keeps its name.
var releasedName = regexp.MustCompile(`(?i)^hy2scale-.*-portable\.exe$`)

// applyUpdate starts the downloaded version in this one's place. Installed:
// it opens on the upgrade page and installs itself (the UAC prompt is its).
// Portable: it takes this copy's place in its folder and runs from there.
func (s *shell) applyUpdate(ctx context.Context) error {
	var p struct{ Version, Path string }
	if err := s.daemon.Do(ctx, http.MethodPost, "/v1/update/package", nil, &p); err != nil {
		return err
	}
	args := []string{"--after", strconv.Itoa(os.Getpid())}
	exe := p.Path
	if installed, _ := serviceInstalled(); installed || runsInstalled() {
		args = append(args, "--replaced", "installed", applyNow)
	} else {
		self, err := os.Executable()
		if err != nil {
			return err
		}
		old, err := s.replacePortable(ctx, self, filepath.Base(p.Path))
		if err != nil {
			return err
		}
		exe = filepath.Join(filepath.Dir(self), portableName(self, filepath.Base(p.Path)))
		args = append(args, "--replaced", "portable", replacesFile, old)
		if on, _ := autostartEnabled(s.app); on {
			args = append(args, firstInstall) // the login entry names the file
		}
	}
	if err := exec.Command(exe, args...).Start(); err != nil {
		return err
	}
	go func() { time.Sleep(300 * time.Millisecond); quitApp(s.app) }()
	return nil
}

// portableName is the new version's file name in the place of self.
func portableName(self, released string) string {
	if base := filepath.Base(self); !releasedName.MatchString(base) {
		return base
	}
	return released
}

// replacePortable puts the downloaded program beside self (the daemon hands
// it over: its folder is closed to users) and returns where self is now: a
// running program can be renamed, not replaced.
func (s *shell) replacePortable(ctx context.Context, self, released string) (old string, err error) {
	dst := filepath.Join(filepath.Dir(self), portableName(self, released))
	out, err := os.CreateTemp(filepath.Dir(self), ".hy2scale-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(out.Name())
	err = func() error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://hy2scaled/v1/update/package", nil)
		if err != nil {
			return err
		}
		resp, err := s.daemon.HTTP.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("the service answered %d", resp.StatusCode)
		}
		n, err := io.Copy(out, resp.Body)
		if err == nil && n != resp.ContentLength {
			err = io.ErrUnexpectedEOF
		}
		return err
	}()
	if err := errors.Join(err, out.Close()); err != nil {
		return "", err
	}
	old = self
	if strings.EqualFold(dst, self) {
		old = self + ".old"
		os.Remove(old)
		if err := os.Rename(self, old); err != nil {
			return "", err
		}
	}
	if err := os.Rename(out.Name(), dst); err != nil {
		if old != self {
			os.Rename(old, self)
		}
		return "", err
	}
	return old, nil
}

// dropReplaced deletes the portable copy this one came instead of (it has
// exited: waitAfter); only one in this program's own folder.
func dropReplaced(args []string) {
	old := argValue(args, replacesFile)
	self, err := os.Executable()
	if old == "" || err != nil || !strings.EqualFold(filepath.Dir(old), filepath.Dir(self)) || strings.EqualFold(old, self) {
		return
	}
	for range 20 {
		if err := os.Remove(old); err == nil || errors.Is(err, os.ErrNotExist) {
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
}
