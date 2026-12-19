//go:build windows || darwin

package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// The system's own Save As and Open dialogs, for what the page saves or
// reads (logs, rules, canvases): the web view's download bar and file
// picker are a browser's, and its file picker took the web view down.

// maxOpen bounds a file the page asks to read (rules, a canvas).
const maxOpen = 8 << 20

type fileFilter struct {
	Name    string `json:"name"`
	Pattern string `json:"pattern"` // "*.yaml;*.yml"
}

// saveFile asks where to save, then writes content there. The result
// says where, or that the user cancelled.
func (s *shell) saveFile(args json.RawMessage) (any, error) {
	var a struct {
		Name    string       `json:"name"`
		Content string       `json:"content"`
		Filters []fileFilter `json:"filters"`
	}
	if err := json.Unmarshal(args, &a); err != nil {
		return nil, err
	}
	d := s.app.Dialog.SaveFile().SetFilename(filepath.Base(a.Name)).CanCreateDirectories(true)
	if s.win != nil {
		d.AttachToWindow(s.win)
	}
	for _, f := range a.Filters {
		d.AddFilter(f.Name, f.Pattern)
	}
	path, err := d.PromptForSingleSelection()
	if err != nil {
		return nil, err
	}
	if path == "" {
		return map[string]any{"cancelled": true}, nil
	}
	if filepath.Ext(path) == "" {
		path += filepath.Ext(a.Name) // the type chosen, when none was typed
	}
	if err := os.WriteFile(path, []byte(a.Content), 0o644); err != nil {
		return nil, err
	}
	return map[string]any{"path": path}, nil
}

// pickApp asks for a program (an .exe on Windows, an app bundle on macOS)
// for a rule by app, and gives its path; nothing is read.
func (s *shell) pickApp(args json.RawMessage) (any, error) {
	var a struct {
		Title string `json:"title"`
	}
	_ = json.Unmarshal(args, &a)
	d := s.app.Dialog.OpenFile().CanChooseFiles(true).SetTitle(a.Title)
	if s.win != nil {
		d.AttachToWindow(s.win)
	}
	for _, f := range appFilters() {
		d.AddFilter(f.Name, f.Pattern)
	}
	if dir := appsDir(); dir != "" {
		d.SetDirectory(dir)
	}
	path, err := d.PromptForSingleSelection()
	if err != nil {
		return nil, err
	}
	if path == "" {
		return map[string]any{"cancelled": true}, nil
	}
	path = filepath.Clean(path)
	out := map[string]any{"path": path}
	// its icon now: the daemon serves icons only of programs it has seen
	// or a saved rule names, and this one may be neither yet
	if icon, err := programIcon(path); err == nil && len(icon) > 0 {
		out["icon"] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(icon)
	}
	return out, nil
}

// openFile asks for a file and reads it (text, at most maxOpen bytes).
func (s *shell) openFile(args json.RawMessage) (any, error) {
	var a struct {
		Filters []fileFilter `json:"filters"`
	}
	if err := json.Unmarshal(args, &a); err != nil {
		return nil, err
	}
	d := s.app.Dialog.OpenFile().CanChooseFiles(true)
	if s.win != nil {
		d.AttachToWindow(s.win)
	}
	for _, f := range a.Filters {
		d.AddFilter(f.Name, f.Pattern)
	}
	path, err := d.PromptForSingleSelection()
	if err != nil {
		return nil, err
	}
	if path == "" {
		return map[string]any{"cancelled": true}, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxOpen+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxOpen {
		return nil, fmt.Errorf("%s is larger than %d MB", filepath.Base(path), maxOpen>>20)
	}
	if strings.ContainsRune(string(b), 0) {
		return nil, errors.New("not a text file")
	}
	return map[string]any{"name": filepath.Base(path), "content": string(b)}, nil
}
