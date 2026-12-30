//go:build windows || darwin

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/xninet/hy2scale-desktop/internal/ipc"
	"github.com/xninet/hy2scale-desktop/internal/uiserver"
)

var (
	//go:embed icons/appicon.png
	appIcon []byte
	//go:embed icons/tray.png
	trayIcon []byte
	//go:embed icons/tray-template.png
	trayIconTemplate []byte
)

// shell carries out the front end's native actions (uiserver.Shell).
type shell struct {
	app    *application.App
	win    *application.WebviewWindow
	tray   *application.WebviewWindow // the tray (menu bar) popover
	srv    *uiserver.Server
	daemon *ipc.Client

	mu sync.Mutex // one service action at a time
	// attached: this run of the app started the daemon (portable)
	attached atomic.Bool
	// replaced: this copy took over from an older one ("installed" or
	// "portable"; secondInstance)
	replaced string
	// apply: an update started this copy to install itself at once
	apply bool
	// uninstalling: this is the uninstall window (runUninstaller); purged:
	// its uninstall deleted the data too
	uninstalling, purged bool
	// web: native web views for sites opened through a node (webview.go);
	// nil where there are none
	web nativeWeb
}

// Info is the shell's state for the front end.
type Info struct {
	Version string `json:"version"`
	// Replaced: this newer copy took over from a running older one,
	// installed or portable (an installed one offers the upgrade).
	Replaced string `json:"replaced,omitempty"`
	// Apply: the upgrade was asked for already (an update downloaded by
	// the client): install without asking again.
	Apply bool `json:"apply,omitempty"`
	// Installed: this is the installed app (Windows: Program Files), not
	// a portable copy.
	Installed bool        `json:"installed"`
	OS        string      `json:"os"`
	Arch      string      `json:"arch"`
	Autostart bool        `json:"autostart"`
	Service   ServiceInfo `json:"service"`
	// Webview: sites open in native web views (else the page frames them)
	Webview bool `json:"webview"`
}

// ServiceInfo: the daemon is installed as a service, and answers; or it
// runs but refuses this account (Denied: not among its operators).
type ServiceInfo struct {
	Installed bool   `json:"installed"`
	Running   bool   `json:"running"`
	Denied    bool   `json:"denied,omitempty"`
	Path      string `json:"path,omitempty"`
	// Version: the running daemon's; Outdated: it is not this app's
	// (an update installed the app, not yet the service); Newer: this app
	// is the older one, and must not put its own version in place.
	Version  string `json:"version,omitempty"`
	Outdated bool   `json:"outdated,omitempty"`
	Newer    bool   `json:"newer,omitempty"`
	// Portable: the daemon runs for this run of the app only (Windows,
	// no service installed).
	Portable bool `json:"portable,omitempty"`
}

func (s *shell) Info() any {
	inf := Info{Version: Version, OS: runtime.GOOS, Arch: runtime.GOARCH, Installed: runsInstalled(), Replaced: s.replaced, Apply: s.apply, Webview: s.web != nil}
	if s.app != nil {
		inf.Autostart, _ = autostartEnabled(s.app)
	}
	inf.Service.Installed, inf.Service.Path = serviceInstalled()
	inf.Service.Portable = s.attached.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var sys struct {
		Version string `json:"version"`
	}
	err := s.daemon.Do(ctx, "GET", "/v1/system", nil, &sys)
	inf.Service.Running = err == nil
	inf.Service.Denied = err != nil && inf.Service.Installed && refused(err)
	if err == nil {
		inf.Service.Version = sys.Version
		inf.Service.Outdated, inf.Service.Newer = compareService(sys.Version, Version)
	}
	return inf
}

// compareService: what the service's version is to the app's.
func compareService(service, app string) (outdated, newer bool) {
	if service == "" || service == app {
		return false, false
	}
	newer = newerVersion(service, app)
	return !newer, newer
}

// firstInstall tells the installed app that nothing was installed before.
const firstInstall = "--first-install"

// startAtLogin: once installed, the app opens at login (its icon with the
// service, which starts with the system); the welcome page and the settings
// switch it off. An update leaves the choice alone.
func (s *shell) startAtLogin() {
	if err := setAutostart(s.app, true); err != nil {
		log.Printf("start at login: %v", err)
	}
}

// answers: the daemon answers now.
func (s *shell) answers(ctx context.Context) bool {
	c, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	return s.daemon.Do(c, "GET", "/v1/status", nil, nil) == nil
}

// ready waits until the daemon answers, for at most d.
func (s *shell) ready(ctx context.Context, d time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, d)
	defer cancel()
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		c, cancelTry := context.WithTimeout(ctx, time.Second)
		err := s.daemon.Do(c, "GET", "/v1/status", nil, nil)
		cancelTry()
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			if refused(err) {
				return errors.New("the service refuses this account")
			}
			return fmt.Errorf("the service does not answer: %w", err)
		case <-tick.C:
		}
	}
}

func (s *shell) Action(ctx context.Context, name string, args json.RawMessage) (any, error) {
	switch name {
	case "open-url":
		var a struct{ URL string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, err
		}
		u, err := url.Parse(a.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
			return nil, errors.New("only http and https links open")
		}
		return nil, s.app.Browser.OpenURL(u.String())
	case "autostart":
		var a struct{ Enabled bool }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, err
		}
		err := setAutostart(s.app, a.Enabled)
		return s.Info(), err
	case "set-language":
		var a struct{ Lang string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, err
		}
		setLang(a.Lang)
		return nil, nil
	case "run-portable":
		// run without installing: the daemon runs while the app does
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := s.startPortable(ctx); err != nil {
			return nil, err
		}
		if err := choosePortable(true); err != nil {
			return nil, err
		}
		return s.Info(), nil
	case "uninstall":
		// the uninstall window: everything as administrator, steps shown
		var a struct {
			Purge bool `json:"purge"`
		}
		_ = json.Unmarshal(args, &a)
		s.mu.Lock()
		defer s.mu.Unlock()
		self, err := os.Executable()
		if err != nil {
			return nil, err
		}
		s.step("auth")
		err = runElevatedOn(s.stepLine, self, uninstallArgs(a.Purge)...)
		s.finish(err)
		if err != nil {
			return nil, err
		}
		s.purged = a.Purge
		forgetAutostart()
		return nil, nil
	case "save-file":
		return s.saveFile(args)
	case "pick-app":
		return s.pickApp(args)
	case "open-file":
		return s.openFile(args)
	case "apply-update":
		// the downloaded version in this one's place
		s.mu.Lock()
		defer s.mu.Unlock()
		return nil, s.applyUpdate(ctx)
	case "keep-installed":
		// the upgrade declined: the installed app again
		return nil, s.keepInstalled()
	case "install-app":
		// the service and the app (Windows); the installed app takes over
		s.mu.Lock()
		defer s.mu.Unlock()
		s.step("auth")
		had, _ := serviceInstalled()
		if err := s.stopPortable(ctx); err != nil {
			s.finish(err)
			return nil, err
		}
		if err := installAll(s.stepLine); err != nil {
			s.finish(err)
			return nil, err
		}
		s.finish(nil)
		if err := choosePortable(false); err != nil {
			return nil, err
		}
		var args []string
		if !had {
			args = []string{firstInstall}
		}
		if err := relaunchInstalled(args...); err != nil {
			return nil, err
		}
		go func() { time.Sleep(300 * time.Millisecond); quitApp(s.app) }()
		return s.Info(), nil
	case "install-service", "update-service", "uninstall-service", "restart-service", "start-service", "allow-account":
		s.mu.Lock()
		defer s.mu.Unlock()
		var err error
		switch name {
		case "install-service", "update-service":
			// over an installed service this updates or repairs it in
			// place, keeping its configuration and operators; a portable
			// run gives way to it (the same configuration)
			s.step("auth")
			had, _ := serviceInstalled()
			if err = s.stopPortable(ctx); err == nil {
				if err = installService(s.stepLine); err == nil {
					err = choosePortable(false)
				}
			}
			if err == nil && !had {
				s.startAtLogin()
			}
			s.finish(err)
		case "start-service":
			// without a prompt where the system lets users start it
			if err = startService(); err != nil {
				err = runInstalledElevated("restart")
			}
		case "uninstall-service":
			err = runInstalledElevated("uninstall")
		case "allow-account":
			var id string
			if id, err = currentAccount(); err == nil {
				err = runInstalledElevated("allow", id)
			}
		default:
			err = runInstalledElevated("restart")
		}
		if err != nil {
			return nil, err
		}
		if name == "uninstall-service" && runsInstalled() {
			// the installed app is gone with the service
			forgetAutostart()
			go func() { time.Sleep(300 * time.Millisecond); quitApp(s.app) }()
		}
		if name != "uninstall-service" {
			// the command succeeded; the daemon takes a moment to
			// open its socket
			if err := s.ready(ctx, 20*time.Second); err != nil {
				return nil, err
			}
		}
		return s.Info(), nil
	case "reveal-config":
		return nil, revealConfig()
	case "window-minimise":
		if s.win != nil {
			s.win.Minimise()
		}
		return nil, nil
	case "window-maximise":
		if s.win != nil {
			s.win.ToggleMaximise()
		}
		return nil, nil
	case "show":
		// from the tray popover: open the main window (at a page)
		var a struct {
			Path string `json:"path"`
		}
		_ = json.Unmarshal(args, &a)
		if s.tray != nil {
			s.tray.Hide()
		}
		s.showWindow()
		if a.Path != "" && s.win != nil {
			s.srv.Publish("navigate", a.Path)
		}
		return nil, nil
	case "tray-hide":
		if s.tray != nil {
			s.tray.Hide()
		}
		return nil, nil
	case "hide":
		if s.uninstalling { // the uninstall window closes for good
			go func() { time.Sleep(100 * time.Millisecond); quitApp(s.app) }()
			return nil, nil
		}
		s.hideWindow()
		return nil, nil
	case "quit":
		go func() { time.Sleep(100 * time.Millisecond); quitApp(s.app) }()
		return nil, nil
	case "focus-app":
		// the keyboard back to the app's page (a site's native web view,
		// another process on Windows, keeps it otherwise)
		if s.web != nil {
			s.web.releaseFocus()
		}
		if s.win != nil {
			s.win.Focus()
		}
		return nil, nil
	}
	if strings.HasPrefix(name, "web-view-") {
		return s.webAction(name, args)
	}
	return nil, fmt.Errorf("unknown action %q", name)
}

func (s *shell) showWindow() {
	if s.win == nil {
		return
	}
	setDockShown(true)
	s.win.Show()
	s.win.UnMinimise()
	s.win.Focus()
}

// daemonPath: on Windows the app's own executable is the daemon (one
// file); on macOS hy2scaled ships in the bundle's MacOS folder, beside
// the app. Only a first install (and a portable run) runs this copy as
// administrator; later service actions run the installed copy
// (installedDaemon), which only administrators can change.
func daemonPath() (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" {
		// an older copy opened beside a newer installed one (a download
		// kept from before) repairs that one, never replaces it
		if newerVersion(installedVersion(), Version) {
			return installedDaemon(), nil
		}
		return self, nil
	}
	p := filepath.Join(filepath.Dir(self), "hy2scaled")
	if _, err := os.Stat(p); err != nil {
		return "", fmt.Errorf("the service program is missing: %s", p)
	}
	return p, nil
}

// firstConfig writes the configuration a fresh install starts with: this
// device's name, no gateways, the system's resolvers. The daemon copies it
// to its own place; the temporary file is removed after.
func firstConfig() (string, error) {
	host, _ := os.Hostname()
	host = strings.TrimSuffix(host, ".local")
	if host == "" {
		host = "desktop"
	}
	f, err := os.CreateTemp("", "hy2scale-*.yaml")
	if err != nil {
		return "", err
	}
	_, err = fmt.Fprintf(f, "name: %q\ngateways: []\ntun:\n  name: hy2scale\n  mtu: 1400\nconnect: false\n", host)
	if err = errors.Join(err, f.Close()); err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

// installService installs the bundled daemon with a first configuration
// and this account as its operator; onLine gets the command's lines.
func installService(onLine func(string)) error {
	bin, err := daemonPath()
	if err != nil {
		return err
	}
	id, err := currentAccount()
	if err != nil {
		return err
	}
	cfg, err := firstConfig()
	if err != nil {
		return err
	}
	defer os.Remove(cfg)
	return runElevatedOn(onLine, bin, "install", "-operator", id, cfg)
}

// runInstalledElevated runs the installed daemon with args as
// administrator.
func runInstalledElevated(args ...string) error {
	bin := installedDaemon()
	// only administrators may read the installed copy (Windows): a
	// refusal still means it is there
	if _, err := os.Stat(bin); errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("the service is not installed: %s", bin)
	}
	return runElevated(bin, args...)
}

// tray labels, in the language the front end last chose (else the
// system's)
var (
	langMu sync.Mutex
	lang   = systemLang()
)

func setLang(l string) {
	langMu.Lock()
	defer langMu.Unlock()
	if _, ok := trayWords[l]; ok {
		lang = l
	}
}

var trayWords = map[string]map[string]string{
	"en": {"connect": "Connect", "disconnect": "Disconnect", "open": "Open HY2 SCALE", "quit": "Quit",
		"connected": "Connected", "off": "Off", "serviceDown": "Service not running", "startFailed": "The app could not start."},
	"zh": {"connect": "连接", "disconnect": "断开", "open": "打开 HY2 SCALE", "quit": "退出",
		"connected": "已连接", "off": "未开启", "serviceDown": "服务未运行", "startFailed": "应用无法启动。"},
	"ko": {"connect": "연결", "disconnect": "연결 해제", "open": "HY2 SCALE 열기", "quit": "종료",
		"connected": "연결됨", "off": "꺼짐", "serviceDown": "서비스 중지됨", "startFailed": "앱을 시작할 수 없습니다."},
}

func tr(key string) string {
	langMu.Lock()
	l := lang
	langMu.Unlock()
	if w, ok := trayWords[l][key]; ok {
		return w
	}
	return trayWords["en"][key]
}

func systemLang() string {
	for _, v := range []string{os.Getenv("LC_ALL"), os.Getenv("LC_MESSAGES"), os.Getenv("LANG")} {
		v = strings.ToLower(v)
		switch {
		case strings.HasPrefix(v, "zh"):
			return "zh"
		case strings.HasPrefix(v, "ko"):
			return "ko"
		case v != "":
			return "en"
		}
	}
	return platformLang()
}

// An install's progress for the page: "auth" while the system asks for
// permission, then the steps the elevated command reports ("progress
// copy" ...), then "done" or "failed".
func (s *shell) step(step string) {
	if s.srv != nil {
		s.srv.Publish("install", map[string]string{"step": step})
	}
}

// stepLine passes on a step the elevated command reported.
func (s *shell) stepLine(line string) {
	if step := stepOf(line); step != "" {
		s.step(step)
	}
}

// stepOf is the step in a reported line ("2026/12/15 01:15:28 progress
// copy" → "copy"), or "".
func stepOf(line string) string {
	i := strings.LastIndex(line, "progress ")
	if i < 0 {
		return ""
	}
	step := strings.TrimSpace(line[i+len("progress "):])
	if step == "" || strings.ContainsAny(step, " /:") {
		return ""
	}
	return step
}

func (s *shell) finish(err error) {
	if err != nil {
		s.step("failed")
	} else {
		s.step("done")
	}
}
