//go:build windows || darwin

// hy2scale is the client's user interface: a window showing the front end
// (ui/) and a tray (menu bar) icon. It runs as the user, without rights;
// everything privileged is the daemon's (hy2scaled), reached over its
// control socket. The window loads the front end from a loopback server
// (internal/uiserver) that also proxies the daemon's API and carries the
// app's native actions.
package main

import (
	"context"
	"fmt"
	"hash/fnv"
	"log"
	"os"
	"os/user"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/xninet/hy2scale-desktop/internal/api"
	"github.com/xninet/hy2scale-desktop/internal/ipc"
	"github.com/xninet/hy2scale-desktop/internal/product"
	"github.com/xninet/hy2scale-desktop/internal/uiserver"
	"github.com/xninet/hy2scale-desktop/ui"
)

// Version of the app; set at build time (-ldflags -X main.Version=).
var Version = product.Version

func main() {
	// a site's web view (Windows: a process of its own, webhelper_windows.go)
	if len(os.Args) > 1 && os.Args[1] == "--webview" {
		runWebHelper(os.Args[2:])
		return
	}
	if daemonRole() {
		runDaemon()
		return
	}
	// uninstall.exe's window, and its clean-up after it (Windows)
	if len(os.Args) > 1 && os.Args[1] == "--uninstall-ui" {
		runUninstaller()
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--clean-up-after" {
		cleanUp(os.Args[2:])
		return
	}
	logToFile()
	waitAfter(os.Args[1:]) // the app that installed (or handed over to) this one exits first
	replacing := slices.Contains(os.Args[1:], "--after")
	if replacing {
		awaitWebview(windowsWebviewData(), 5*time.Second)
	}
	go dropReplaced(os.Args[1:])
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	dc := ipc.NewClient(ipc.DefaultPath())
	sh := &shell{daemon: dc, replaced: argValue(os.Args[1:], "--replaced"), apply: slices.Contains(os.Args[1:], applyNow)}
	srv := &uiserver.Server{Addr: uiAddr(), Fallback: true, Assets: ui.FS(), Daemon: dc, Shell: sh, Logf: log.Printf}
	if err := srv.Start(ctx); err != nil {
		log.Fatalf("ui server: %v", err)
	}
	sh.srv = srv

	id := instanceID()
	if id == appID {
		carryOver() // with an old copy running, this one is about to end
	}
	app := application.New(application.Options{
		Name:        "hy2scale",
		Description: "hy2scale client",
		Icon:        appIcon,
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		Windows: application.WindowsOptions{WebviewUserDataPath: windowsWebviewData(), WndProcInterceptor: messageHook},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: id,
			// a copy started while another runs tells it what it is; a
			// newer one takes over (secondInstance)
			OnSecondInstanceLaunch: sh.secondInstance,
			AdditionalData:         instanceData(),
		},
		OnShutdown:   cancel,
		ErrorHandler: onAppError,
		// macOS: the Dock's Quit and Command-Q put the window away; the
		// tray's Quit quits (quitApp)
		ShouldQuit: sh.shouldQuit,
		// a signal to end quits (quitOnSignal)
		DisableDefaultSignalHandler: true,
	})
	sh.app = app
	if slices.Contains(os.Args[1:], firstInstall) {
		sh.startAtLogin()
	}
	sh.quitOnSignal()

	sizePath := winSizePath()
	size := loadWinSize(sizePath).opening()
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "main",
		Title:            "HY2 SCALE",
		Width:            size.Width,
		Height:           size.Height,
		MinWidth:         minWidth,
		MinHeight:        minHeight,
		URL:              srv.URL(),
		BackgroundColour: application.NewRGB(0xf5, 0xf6, 0xfa),
		Hidden:           startHidden(),
		// The page draws the title bar: no frame on Windows (the page
		// asks for drags, resizes and the caption actions), a hidden
		// title with the traffic lights kept on macOS.
		Frameless: runtime.GOOS == "windows",
		Mac: application.MacWindow{
			TitleBar: application.MacTitleBar{
				AppearsTransparent:   true,
				HideTitle:            true,
				FullSizeContent:      true,
				UseToolbar:           true,
				HideToolbarSeparator: true,
				ToolbarStyle:         application.MacToolbarStyleUnifiedCompact,
			},
		},
	})
	sh.win = win
	// once the app runs: before that nothing runs what waits for the main
	// thread, and the app would hang without a window
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		watchWheel()
		fitWindow(win)
		if replacing && !startHidden() {
			raiseWindow(uintptr(win.NativeWindow()))
			win.Focus()
		}
	})
	if w := newNativeWeb(win); w != nil {
		sh.web = w
		defer w.closeAll()
	}
	ownerWindow = func() uintptr { return uintptr(win.NativeWindow()) }
	// the size it is left at is the size it opens at next time
	keep := &sizeKeeper{path: sizePath}
	win.OnWindowEvent(events.Common.WindowDidResize, func(*application.WindowEvent) {
		if !win.IsMaximised() {
			w, h := win.Size()
			keep.changed(winSize{w, h})
		}
	})
	// Closing the window keeps the app (and the tray) running; on macOS
	// the Dock icon goes with the window.
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		sh.hideWindow()
		e.Cancel()
	})
	// macOS: opening the app again (Finder, Spotlight) shows the window
	app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) {
		sh.showWindow()
	})
	// started at login: only the menu bar icon
	if startHidden() {
		app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
			setDockShown(false)
		})
	}

	tray := app.SystemTray.New()
	if runtime.GOOS == "darwin" {
		tray.SetTemplateIcon(trayIconTemplate)
	} else {
		tray.SetIcon(trayIcon)
	}
	tray.SetTooltip("HY2 SCALE")
	t := newTrayMenu(app, sh)
	tray.SetMenu(t.menu)
	// A click opens the popover under (or above) the icon; the menu stays
	// on the secondary click.
	pop := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "tray",
		Title:            "HY2 SCALE",
		Width:            popWidth,
		Height:           popHeight,
		URL:              srv.PageURL("/tray"),
		BackgroundColour: application.NewRGB(0xf5, 0xf6, 0xfa),
		Hidden:           true,
		Frameless:        true,
		AlwaysOnTop:      true,
		DisableResize:    true,
		HideOnFocusLost:  true,
		HideOnEscape:     true,
		Windows:          application.WindowsWindow{HiddenOnTaskbar: true},
	})
	sh.tray = pop
	pop.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		pop.Hide()
		e.Cancel()
	})
	attachPopover(tray, pop)
	go t.follow(ctx, dc)
	// a portable run starts its daemon at each launch (one UAC prompt);
	// a failure leaves the welcome page to offer it again
	if portableChosen() {
		if installed, _ := serviceInstalled(); !installed {
			go func() {
				sh.mu.Lock()
				defer sh.mu.Unlock()
				if sh.replaced == "portable" {
					sh.awaitOldDaemon(ctx)
				}
				if err := sh.startPortable(ctx); err != nil {
					log.Printf("portable service: %v", err)
				}
			}()
		}
	}

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// startHidden: started at login (by the autostart entry), the app shows
// only its tray icon.
func startHidden() bool {
	for _, a := range os.Args[1:] {
		if a == "--hidden" || a == "-hidden" {
			return true
		}
	}
	return false
}

// fitWindow gives a window larger than its screen (the screen was a larger
// one, or the size was kept wrong) the default size: its edges and buttons
// would be out of reach.
func fitWindow(win *application.WebviewWindow) {
	screen, err := win.GetScreen()
	if err != nil || screen == nil || win.IsMaximised() {
		return
	}
	w, h := win.Size()
	if s := (winSize{w, h}).within(screen.WorkArea.Width, screen.WorkArea.Height); s != (winSize{w, h}) {
		win.SetSize(s.Width, s.Height)
		win.Center()
	}
}

// trayMenu is the tray's menu, kept in step with the daemon's state.
type trayMenu struct {
	menu   *application.Menu
	state  *application.MenuItem
	toggle *application.MenuItem
	open   *application.MenuItem
	quit   *application.MenuItem
	sh     *shell

	mu sync.Mutex
	on bool
	up bool
}

func newTrayMenu(app *application.App, sh *shell) *trayMenu {
	t := &trayMenu{menu: application.NewMenu(), sh: sh}
	t.state = t.menu.Add("HY2 SCALE").SetEnabled(false)
	t.menu.AddSeparator()
	t.toggle = t.menu.Add(tr("connect")).OnClick(func(*application.Context) { t.flip() })
	t.open = t.menu.Add(tr("open")).OnClick(func(*application.Context) { sh.showWindow() })
	t.menu.AddSeparator()
	t.quit = t.menu.Add(tr("quit")).OnClick(func(*application.Context) { quitApp(app) })
	return t
}

func (t *trayMenu) flip() {
	t.mu.Lock()
	on, up := t.on, t.up
	t.mu.Unlock()
	if !up {
		t.sh.showWindow()
		return
	}
	path := "/v1/connect"
	if on {
		path = "/v1/disconnect"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := t.sh.daemon.Do(ctx, "POST", path, nil, nil); err != nil {
		log.Printf("tray: %s: %v", path, err)
	}
}

// follow polls the daemon's status for the menu (the tray does not need
// the event stream's detail).
func (t *trayMenu) follow(ctx context.Context, dc *ipc.Client) {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		var st api.Status
		c, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := dc.Do(c, "GET", "/v1/status", nil, &st)
		cancel()
		t.mu.Lock()
		t.up = err == nil
		t.on = err == nil && (st.State.State == "on" || st.State.State == "connecting")
		on, up := t.on, t.up
		t.mu.Unlock()
		// every label follows the language the window chose
		t.open.SetLabel(tr("open"))
		t.quit.SetLabel(tr("quit"))
		switch {
		case !up:
			t.state.SetLabel(tr("serviceDown"))
			t.toggle.SetLabel(tr("connect")).SetEnabled(false)
		case on:
			t.state.SetLabel(tr("connected"))
			t.toggle.SetLabel(tr("disconnect")).SetEnabled(true)
		default:
			t.state.SetLabel(tr("off"))
			t.toggle.SetLabel(tr("connect")).SetEnabled(true)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// uiAddr is the window's loopback address: the same port at every launch
// (the web view keeps the page's storage by origin), different for each
// account on the machine, outside the usual ephemeral ranges.
func uiAddr() string {
	id := ""
	if u, err := user.Current(); err == nil {
		id = u.Uid
	}
	h := fnv.New32a()
	h.Write([]byte("hy2scale-ui/" + id))
	return fmt.Sprintf("127.0.0.1:%d", 21000+h.Sum32()%9000)
}

// instanceData is what this copy tells a running one (secondInstance).
func instanceData() map[string]string {
	exe, _ := os.Executable()
	installed := ""
	if runsInstalled() {
		installed = "1"
	}
	return map[string]string{"version": Version, "exe": exe, "installed": installed}
}

// argValue is the value after name in args ("" when absent).
func argValue(args []string, name string) string {
	for i, a := range args {
		if a == name && i+1 < len(args) {
			return args[i+1]
		}
	}
	return ""
}
