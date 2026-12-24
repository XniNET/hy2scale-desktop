package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

// The main window opens at the size it was left at (a maximised window
// keeps the size it had before). The size is kept per account, beside the
// app's other settings of this account.

const (
	defaultWidth, defaultHeight = 900, 600
	minWidth, minHeight         = 720, 520
	maxSide                     = 10000
	popWidth, popHeight         = 340, 480 // the tray's popover
)

type winSize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

func winSizePath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "hy2scale", "window.json")
}

// loadWinSize is the size to open at: the kept one when sane, else the default.
func loadWinSize(path string) winSize {
	def := winSize{defaultWidth, defaultHeight}
	if path == "" {
		return def
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return def
	}
	var s winSize
	if json.Unmarshal(data, &s) != nil || s.Width < minWidth || s.Height < minHeight || s.Width > maxSide || s.Height > maxSide {
		return def
	}
	return s
}

// within is s when it fits an area of w by h, else the default size (cut to
// the area).
func (s winSize) within(w, h int) winSize {
	if w <= 0 || h <= 0 || s.Width <= w && s.Height <= h {
		return s
	}
	return winSize{min(defaultWidth, w), min(defaultHeight, h)}
}

// opening is what to ask Wails for to get a window of size s: on macOS it
// makes one a pixel smaller each way, and the window would shrink with every
// start.
func (s winSize) opening() winSize {
	if runtime.GOOS == "darwin" {
		return winSize{s.Width + 1, s.Height + 1}
	}
	return s
}

// sizeKeeper writes the size a moment after the last change.
type sizeKeeper struct {
	path  string
	mu    sync.Mutex
	timer *time.Timer
	last  winSize
}

func (k *sizeKeeper) changed(s winSize) {
	if k.path == "" || s.Width < minWidth || s.Height < minHeight {
		return
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	k.last = s
	if k.timer != nil {
		k.timer.Stop()
	}
	k.timer = time.AfterFunc(500*time.Millisecond, k.save)
}

func (k *sizeKeeper) save() {
	k.mu.Lock()
	s := k.last
	k.mu.Unlock()
	data, _ := json.Marshal(s)
	if os.MkdirAll(filepath.Dir(k.path), 0o700) == nil {
		_ = os.WriteFile(k.path, data, 0o600)
	}
}
