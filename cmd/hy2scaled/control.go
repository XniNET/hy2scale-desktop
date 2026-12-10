package main

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"

	"github.com/FrankoonG/hy2scale/core/node"
	"github.com/xninets/hy2scale-desktop/internal/client"
	"go.yaml.in/yaml/v3"
)

// control is the daemon's backend for the control channel.
type control struct {
	c    *client.Client
	path string // configuration file, rewritten after a reload

	mu   sync.Mutex
	file *File
}

func (k *control) Status() any { return status(k.c) }

// Tree lists, for every path whose children the client knows, those
// children (only nested-enabled paths have any, by hy2scale's rules).
func (k *control) Tree() any {
	out := map[string][]node.TreePeer{}
	var walk func(path string, depth int)
	walk = func(path string, depth int) {
		if depth > 8 {
			return
		}
		kids := k.c.Engine().Tree().Cached(path)
		if len(kids) == 0 {
			return
		}
		out[path] = kids
		for _, p := range kids {
			walk(path+"/"+p.Name, depth+1)
		}
	}
	for _, g := range k.c.Engine().Gateways() {
		if !g.Connected {
			continue
		}
		name := g.Name
		if g.Actual != "" {
			name = g.Actual
		}
		walk(name, 1)
	}
	return out
}

func (k *control) Config() any {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.file
}

// Reload applies a configuration given as JSON (the File shape) and, when
// it took effect, writes it back to the configuration file.
func (k *control) Reload(body []byte) error {
	var f File
	if err := json.Unmarshal(body, &f); err != nil {
		return fmt.Errorf("config: %w", err)
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if f.Instance == "" {
		f.Instance = k.file.Instance
	}
	if err := k.c.Reload(&f.Config); err != nil {
		return err
	}
	k.file = &f
	b, err := yaml.Marshal(&f)
	if err != nil {
		return err
	}
	tmp := k.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, k.path)
}
