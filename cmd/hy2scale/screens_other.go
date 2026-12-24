//go:build darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// messageHook is Windows' only (screens_windows.go).
var messageHook func(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool)

func attachPopover(tray *application.SystemTray, pop *application.WebviewWindow) {
	tray.AttachWindow(pop).WindowOffset(6)
}
