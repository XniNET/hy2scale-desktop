package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

// webviewDataPath is where the Windows WebView2 keeps the window's own
// data (local storage: theme, language, the welcome page done). A fixed
// folder: the default, %APPDATA%\<file name of the exe>, changes with the
// file name, so a renamed or versioned download would start afresh. The
// data an earlier build kept at the default place is moved over once.
func webviewDataPath(local, roaming, exe string) string {
	if local == "" {
		return "" // the WebView2 default
	}
	dir := filepath.Join(local, "hy2scale", "webview")
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) && roaming != "" && exe != "" {
		old := filepath.Join(roaming, filepath.Base(exe))
		if info, err := os.Stat(old); err == nil && info.IsDir() {
			if os.MkdirAll(filepath.Dir(dir), 0o700) == nil {
				_ = os.Rename(old, dir)
			}
		}
	}
	return dir
}

// windowsWebviewData is webviewDataPath for this process (Windows only).
func windowsWebviewData() string {
	if runtime.GOOS != "windows" {
		return ""
	}
	exe, _ := os.Executable()
	return webviewDataPath(os.Getenv("LOCALAPPDATA"), os.Getenv("APPDATA"), exe)
}
