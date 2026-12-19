//go:build darwin

package main

import (
	"github.com/ebitengine/purego/objc"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// setDockShown shows the Dock icon (and the app's menu bar menus) while the
// main window is open; without it the app lives in the menu bar alone.
func setDockShown(show bool) {
	const regular, accessory = 0, 1
	policy := accessory
	if show {
		policy = regular
	}
	application.InvokeSync(func() {
		app := wcls("NSApplication").Send(wsel("sharedApplication"))
		app.Send(wsel("setActivationPolicy:"), policy)
		if show {
			app.Send(wsel("activateIgnoringOtherApps:"), true)
		}
	})
}

// quitForSession: the request to quit comes from logging out, restarting
// or shutting down. Their quit event carries a reason (kAEQuitReason);
// the Dock's Quit and Command-Q carry none.
func quitForSession() bool {
	const keyQuitReason = 0x77687933 // 'why?'
	mgr := wcls("NSAppleEventManager").Send(wsel("sharedAppleEventManager"))
	ev := mgr.Send(wsel("currentAppleEvent"))
	if ev == 0 {
		return false
	}
	return ev.Send(wsel("attributeDescriptorForKeyword:"), uint32(keyQuitReason)) != objc.ID(0)
}
