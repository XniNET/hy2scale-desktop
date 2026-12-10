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
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/xninets/hy2scale-desktop/internal/client"
	"github.com/xninets/hy2scale-desktop/internal/engine"
	"go.yaml.in/yaml/v3"
)

// File is the configuration file.
type File struct {
	engine.Config `yaml:",inline"`
	Tun           struct {
		Name string `yaml:"name"`
		MTU  int    `yaml:"mtu"`
	} `yaml:"tun"`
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
	cfgPath := flag.String("config", "hy2scale.yaml", "configuration file")
	every := flag.Duration("status", 30*time.Second, "status log interval (0 = never)")
	statusFile := flag.String("status-file", "", "write the status as JSON to this file at each interval")
	flag.Parse()

	f, err := load(*cfgPath)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	plat, err := newPlatform()
	if err != nil {
		log.Fatalf("platform: %v", err)
	}
	c, err := client.New(&f.Config, client.Options{Platform: plat, TunName: f.Tun.Name, MTU: f.Tun.MTU})
	if err != nil {
		log.Fatalf("client: %v", err)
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
	log.Printf("hy2scaled: %d gateway(s), %d capture prefix(es)", len(f.Gateways), len(c.Capture().Prefixes))
	if err := c.Run(ctx); err != nil {
		log.Fatalf("run: %v", err)
	}
	log.Printf("hy2scaled: stopped")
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
