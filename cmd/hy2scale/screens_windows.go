//go:build windows

package main

import (
	"sync/atomic"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
)

// Wails keeps the screens' scale factors and reads them anew only when the
// resolution changes, which Windows announces before the new scale is in
// force; a change of the scale alone it never notices. Sizes are then
// computed with the old factor: the tray's popover opens too small, and the
// main window's size is kept too large and opens beyond the screen's edges.
// A maximised window is resized before the change is announced: its page got
// the old screen's size, a part of the window, until the next change.

const (
	wmSettingChange = 0x001A
	wmDisplayChange = 0x007E
	wmNcCalcSize    = 0x0083
	wmDpiChanged    = 0x02E0
)

var (
	scSendMessage    = wvUser32.NewProc("SendMessageW")
	scFindWindowEx   = wvUser32.NewProc("FindWindowExW")
	scWindowThreadID = wvUser32.NewProc("GetWindowThreadProcessId")
	scIsZoomed       = wvUser32.NewProc("IsZoomed")

	scReading atomic.Bool
	scPopover atomic.Pointer[application.WebviewWindow]
)

// messageHook sees every message of the app's windows.
func messageHook(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	switch msg {
	case wmSettingChange:
		readScreens()
	case wmNcCalcSize:
		// Wails fits a maximised window's page to the screen it has kept
		if zoomed, _, _ := scIsZoomed.Call(hwnd); wParam != 0 && zoomed != 0 {
			readScreens()
		}
	case wmDpiChanged:
		readScreens()
		if pop := scPopover.Load(); pop != nil && lParam != 0 && uintptr(pop.NativeWindow()) == hwnd {
			// hidden, it still counts as of the old scale although it was
			// given the new size: Windows would scale it once more
			var now winRect
			wvGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&now)))
			dpi := int32(wParam & 0xffff)
			next := (*winRect)(unsafe.Add(unsafe.Pointer(nil), lParam))
			*next = winRect{now.R - popWidth*dpi/96, now.B - popHeight*dpi/96, now.R, now.B}
		}
	}
	return 0, false
}

// readScreens makes Wails read the screens again: its hidden window does it
// when told that the display changed.
func readScreens() {
	if !scReading.CompareAndSwap(false, true) {
		return
	}
	defer scReading.Store(false)
	title, _ := windows.UTF16PtrFromString("__wails_hidden_mainthread")
	for h := uintptr(0); ; {
		h, _, _ = scFindWindowEx.Call(0, h, 0, uintptr(unsafe.Pointer(title)))
		if h == 0 {
			return
		}
		var pid uint32
		scWindowThreadID.Call(h, uintptr(unsafe.Pointer(&pid)))
		if pid == windows.GetCurrentProcessId() {
			scSendMessage.Call(h, wmDisplayChange, 0, 0)
			return
		}
	}
}

// attachPopover opens the popover on a click on the tray icon, at its size
// on the screen as it is now.
func attachPopover(tray *application.SystemTray, pop *application.WebviewWindow) {
	scPopover.Store(pop)
	tray.AttachWindow(pop).WindowOffset(6)
	tray.OnClick(func() {
		if !pop.IsVisible() {
			readScreens()
			pop.SetSize(popWidth, popHeight)
		}
		tray.ToggleWindow()
	})
}
