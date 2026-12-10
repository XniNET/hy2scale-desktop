// hy2scaled is the client's privileged daemon: it runs the TUN, the
// network stack and the engine. For now it runs in the foreground with a
// YAML configuration file; installation as a service (launchd on macOS,
// a Windows service) and the control channel for the user interface come
// later.
//
//	hy2scaled -config hy2scale.yaml
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/client"
	"github.com/xninets/hy2scale-desktop/internal/engine"
	"github.com/xninets/hy2scale-desktop/internal/ipc"
	"go.yaml.in/yaml/v3"
)

// File is the configuration file.
type File struct {
	engine.Config `yaml:",inline"`
	Tun           struct {
		Name string `yaml:"name" json:"name"`
		MTU  int    `yaml:"mtu" json:"mtu"`
	} `yaml:"tun" json:"tun"`
}

func load(path string) (*File, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var f File
	if err := yaml.Unmarshal(b, &f); err != nil {
		return nil, err
	}
	if f.Instance == "" {
		var id [8]byte
		rand.Read(id[:])
		f.Instance = hex.EncodeToString(id[:])
		log.Printf("config has no instance: using %s for this run (set it to keep it stable)", f.Instance)
	}
	return &f, nil
}

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "install": // hy2scaled install [config.yaml]
			cfg := ""
			if len(os.Args) > 2 {
				cfg = os.Args[2]
			}
			if err := install(cfg); err != nil {
				log.Fatalf("install: %v", err)
			}
			return
		case "uninstall":
			if err := uninstall(); err != nil {
				log.Fatalf("uninstall: %v", err)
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

// run is the daemon; its deferred cleanups run before main exits.
func run() error {
	cfgPath := flag.String("config", "hy2scale.yaml", "configuration file")
	every := flag.Duration("status", 30*time.Second, "status log interval (0 = never)")
	statusFile := flag.String("status-file", "", "write the status as JSON to this file at each interval")
	sock := flag.String("socket", ipc.DefaultPath(), "control socket (empty: none)")
	flag.Parse()

	f, err := load(*cfgPath)
	if err != nil {
		return fmt.Errorf("config: %w", err)
	}
	plat, err := newPlatform()
	if err != nil {
		return fmt.Errorf("platform: %w", err)
	}
	c, err := client.New(&f.Config, client.Options{Platform: plat, TunName: f.Tun.Name, MTU: f.Tun.MTU})
	if err != nil {
		return fmt.Errorf("client: %w", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *every > 0 {
		go func() {
			t := time.NewTicker(*every)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					st := status(c)
					b, _ := json.Marshal(st)
					log.Printf("status %s", b)
					if *statusFile != "" {
						os.WriteFile(*statusFile, b, 0o644)
					}
				}
			}
		}()
	}
	if *sock != "" {
		srv := &ipc.Server{Path: *sock, Backend: &control{c: c, path: *cfgPath, file: f}, Logf: log.Printf}
		if err := srv.Listen(); err != nil {
			return fmt.Errorf("control socket: %w", err)
		}
		go srv.Serve()
		defer srv.Close()
	}
	log.Printf("hy2scaled: %d gateway(s), %d capture prefix(es)", len(f.Gateways), len(c.Capture().Prefixes))
	return c.Run(ctx)
}

// Status is what the daemon reports.
type Status struct {
	Gateways []engine.GatewayStatus `json:"gateways"`
	Capture  struct {
		Prefixes int  `json:"prefixes"`
		Full4    bool `json:"full4,omitempty"`
		Full6    bool `json:"full6,omitempty"`
	} `json:"capture"`
	Reconcile client.Stats `json:"reconcile"`
}

func status(c *client.Client) Status {
	var s Status
	s.Gateways = c.Engine().Gateways()
	set := c.Capture()
	s.Capture.Prefixes, s.Capture.Full4, s.Capture.Full6 = len(set.Prefixes), set.Full4, set.Full6
	s.Reconcile = c.Stats()
	return s
}
