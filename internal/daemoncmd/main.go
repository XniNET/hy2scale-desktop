// Package daemoncmd is hy2scaled, the client's privileged daemon: it runs the engine, and
// the TUN and network stack while capture is on. The user interface and
// h2dctl control it over the control socket (package api). It runs as a
// launchd daemon (macOS) or a Windows service, or in the foreground:
//
//	hy2scaled -config hy2scale.yaml
//	hy2scaled install [-app] [-operator ID]... [hy2scale.yaml]   (as root / administrator)
//	hy2scaled allow ID                                    (adds an operator)
//	hy2scaled uninstall
//	hy2scaled restart
//	hy2scaled apply-update [-operator ID]... APP          (installs the downloaded update, macOS)
//	hy2scaled attach -parent PID [-operator ID]...       (the portable app, Windows)
//
// On Windows the app's own executable is the daemon too (Role).
package daemoncmd

import (
	"github.com/xninet/hy2scale-desktop/internal/selfupdate"
	"github.com/xninet/hy2scale-desktop/internal/product"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/xninet/hy2scale-desktop/internal/client"
	"github.com/xninet/hy2scale-desktop/internal/daemon"
	"github.com/xninet/hy2scale-desktop/internal/engine"
	"github.com/xninet/hy2scale-desktop/internal/ipc"
)

// Main is hy2scaled: the daemon, or one of its service commands (os.Args).
func Main() {
	// hy2scaled -report NAME <command> ...: the app that asked for this
	// command (as administrator, with no console to read) gets its
	// messages through the pipe NAME it opened (Windows).
	if len(os.Args) > 3 && os.Args[1] == "-report" {
		reportTo(os.Args[2])
		os.Args = append(os.Args[:1], os.Args[3:]...)
	}
	// the app's executable as the daemon in the foreground: daemon -config ...
	if len(os.Args) > 1 && os.Args[1] == "daemon" {
		os.Args = append(os.Args[:1], os.Args[2:]...)
	}
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "install", "uninstall", "allow", "restart":
			// started without administrator rights (the list of apps runs
			// an uninstall so): again, as administrator
			if needsElevation() {
				os.Exit(asAdministrator())
			}
		}
		switch os.Args[1] {
		case "install": // hy2scaled install [-app] [-operator ID]... [config.yaml]
			fs := flag.NewFlagSet("install", flag.ExitOnError)
			var ops operatorFlags
			fs.Var(&ops, "operator", "an account allowed to use the control socket (repeatable)")
			app := fs.Bool("app", false, "install the app as well (Windows: Program Files, Start menu, list of apps)")
			fs.Parse(os.Args[2:])
			if err := install(fs.Arg(0), ops, *app); err != nil {
				log.Fatalf("install: %v", err)
			}
			return
		case "allow": // hy2scaled allow ID
			if len(os.Args) != 3 {
				log.Fatalf("usage: hy2scaled allow ID")
			}
			if err := checkOperator(os.Args[2]); err != nil {
				log.Fatalf("allow: %v", err)
			}
			if err := allow(os.Args[2]); err != nil {
				log.Fatalf("allow: %v", err)
			}
			return
		case "uninstall": // hy2scaled uninstall [-purge] [-userdata DIR]...
			fs := flag.NewFlagSet("uninstall", flag.ExitOnError)
			purge := fs.Bool("purge", false, "delete the configuration and data too")
			var userData listFlags
			fs.Var(&userData, "userdata", "a user's own data folder to delete with -purge (repeatable)")
			keep := fs.Uint("keep", 0, "a process of the app not to end (the uninstall window)")
			fs.Parse(os.Args[2:])
			if err := uninstall(uninstallOptions{purge: *purge, userData: userData, keep: uint32(*keep)}); err != nil {
				log.Fatalf("uninstall: %v", err)
			}
			return
		case "attach": // hy2scaled attach -parent PID [-operator ID]...
			fs := flag.NewFlagSet("attach", flag.ExitOnError)
			parent := fs.Uint("parent", 0, "the app's process; the daemon stops when it exits")
			var ops operatorFlags
			fs.Var(&ops, "operator", "an account allowed to use the control socket (repeatable)")
			fs.Parse(os.Args[2:])
			if *parent == 0 {
				log.Fatalf("usage: hy2scaled attach -parent PID [-operator ID]...")
			}
			for _, id := range ops {
				if err := checkOperator(id); err != nil {
					log.Fatalf("attach: %v", err)
				}
			}
			err := attach(uint32(*parent), ops)
			if reported != nil && err != nil {
				fmt.Fprintf(reported, "attach: %v\n", err)
			}
			if err != nil {
				log.Fatalf("attach: %v", err)
			}
			log.Printf("hy2scaled: stopped")
			return
		case "apply-update": // hy2scaled apply-update [-operator ID]... APP
			fs := flag.NewFlagSet("apply-update", flag.ExitOnError)
			var ops operatorFlags
			fs.Var(&ops, "operator", "an account allowed to use the control socket (repeatable)")
			fs.Parse(os.Args[2:])
			if err := applyUpdate(fs.Arg(0), ops); err != nil {
				log.Fatalf("apply-update: %v", err)
			}
			return
		case "restart": // restart the installed service
			if err := restart(); err != nil {
				log.Fatalf("restart: %v", err)
			}
			return
		}
	}
	if ok, err := serviceRun(); ok { // started by the service manager
		if err != nil {
			log.Fatalf("service: %v", err)
		}
		return
	}
	if err := run(); err != nil {
		log.Printf("hy2scaled: %v", err)
		os.Exit(1)
	}
	log.Printf("hy2scaled: stopped")
}

// Role reports whether args (os.Args) ask for the daemon rather than the
// app: one of its commands, or "daemon" (args[1], after -report NAME).
// The service manager's start is recognised by the caller.
func Role(args []string) bool {
	if len(args) > 3 && args[1] == "-report" {
		args = append(args[:1:1], args[3:]...)
	}
	if len(args) < 2 {
		return false
	}
	switch args[1] {
	case "daemon", "install", "allow", "uninstall", "restart", "attach":
		return true
	}
	return false
}

// run is the daemon in the foreground.
func run() error { return runContext(context.Background(), nil, nil) }

// runContext is the daemon until ctx ends (the Windows service's stop) or
// a signal; ready (optional) is called once it serves. Its deferred
// cleanups run before it returns. wrap (optional) adds to the control
// socket's handler.
func runContext(parent context.Context, ready func(), wrap func(http.Handler) http.Handler) error {
	cfgPath := flag.String("config", "hy2scale.yaml", "configuration file")
	every := flag.Duration("status", 30*time.Second, "status file interval")
	statusFile := flag.String("status-file", "", "write the status as JSON to this file at each interval")
	sock := flag.String("socket", ipc.DefaultPath(), "control socket (empty: none)")
	opsFile := flag.String("operators", "", "accounts allowed on the control socket (default: \"operators\" beside the configuration)")
	flag.Parse()
	if *opsFile == "" {
		*opsFile = operatorsPath(*cfgPath)
	}

	logs := daemon.NewLogBuf()
	log.SetOutput(io.MultiWriter(logs, stderr))
	if err := daemon.KeepCrash(filepath.Dir(*cfgPath)); err != nil {
		log.Printf("hy2scaled: a crash will not be kept: %v", err)
	}
	f, err := daemon.Load(*cfgPath)
	if err != nil {
		return fmt.Errorf("config: %w", err)
	}
	plat, err := newPlatform()
	if err != nil {
		return fmt.Errorf("platform: %w", err)
	}
	if cleaner, ok := plat.(interface{ CleanupStaleCaptureGuard() error }); ok {
		if err := cleaner.CleanupStaleCaptureGuard(); err != nil {
			return fmt.Errorf("clean up stale capture guard: %w", err)
		}
	}
	c, err := client.New(&f.Config, client.Options{Platform: plat, DefaultName: product.Name, TunName: f.Tun.Name, MTU: f.Tun.MTU, OnLoss: f.Tun.OnLoss, Connect: f.Connect,
		PortmapDescription: engine.PortmapDescription(filepath.Dir(*cfgPath))})
	if err != nil {
		return fmt.Errorf("client: %w", err)
	}
	ctx, stop := signal.NotifyContext(parent, os.Interrupt, syscall.SIGTERM)
	defer stop()
	k := daemon.New(c, *cfgPath, f, logs, daemon.WithProduct(product.Name, product.Version), selfupdate.Extension(*cfgPath))
	defer k.Close()
	go k.Sample(ctx)
	if *every > 0 || *statusFile != "" {
		if *every <= 0 {
			*every = 30 * time.Second
		}
		go func() {
			t := time.NewTicker(*every)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					if *statusFile != "" {
						b, _ := json.Marshal(k.Status())
						os.WriteFile(*statusFile, b, 0o644)
					}
				}
			}
		}()
	}
	if *sock != "" {
		ops, err := loadOperators(*opsFile)
		if err != nil {
			return fmt.Errorf("operators: %w", err)
		}
		handler := k.Handler()
		if wrap != nil {
			handler = wrap(handler)
		}
		srv := &ipc.Server{Path: *sock, Handler: handler, Logf: log.Printf, Allow: ops}
		if err := srv.Listen(); err != nil {
			return fmt.Errorf("control socket: %w", err)
		}
		go srv.Serve()
		defer srv.Close()
	}
	if ready != nil {
		ready()
	}
	log.Printf("hy2scaled %s: %d gateway(s), %d capture prefix(es), capture on: %v", product.Version, len(f.Gateways), len(c.Capture().Prefixes), f.Connect)
	return c.Run(ctx)
}
