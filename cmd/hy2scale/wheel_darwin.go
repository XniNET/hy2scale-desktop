//go:build darwin

package main

import (
	"fmt"
	"time"

	"github.com/ebitengine/purego/objc"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// watchWheel tells the page whether a scroll comes from a mouse wheel or a
// trackpad. WebKit gives both to the page as pixel steps that look alike,
// and on the node canvas a wheel zooms where a trackpad moves the map.
func watchWheel() {
	const scrollWheelMask = 1 << 22 // NSEventMaskScrollWheel
	var told time.Time
	var was bool
	application.InvokeSync(func() {
		block := objc.NewBlock(func(_ objc.Block, event objc.ID) objc.ID {
			mouse := !objc.Send[bool](event, wsel("hasPreciseScrollingDeltas"))
			// again after a pause, as the page may have been loaded anew
			if mouse == was && time.Since(told) < time.Second {
				return event
			}
			if web := mainWebView(event.Send(wsel("window"))); web != 0 {
				was, told = mouse, time.Now()
				js := fmt.Sprintf("window.__hyMouseWheel=%v", mouse)
				web.Send(wsel("evaluateJavaScript:completionHandler:"), nsStr(js), objc.ID(0))
			}
			return event
		})
		wcls("NSEvent").Send(wsel("addLocalMonitorForEventsMatchingMask:handler:"), uint(scrollWheelMask), block)
		block.Release() // the monitor has its own copy
	})
}

// mainWebView is the app's own web view in win: the first one, below those
// showing a node's pages.
func mainWebView(win objc.ID) objc.ID {
	if win == 0 {
		return 0
	}
	web := wcls("WKWebView")
	var find func(view objc.ID) objc.ID
	find = func(view objc.ID) objc.ID {
		if view == 0 || objc.Send[bool](view, wsel("isKindOfClass:"), web) {
			return view
		}
		subs := view.Send(wsel("subviews"))
		for i := range objc.Send[uint](subs, wsel("count")) {
			if found := find(subs.Send(wsel("objectAtIndex:"), i)); found != 0 {
				return found
			}
		}
		return 0
	}
	return find(win.Send(wsel("contentView")))
}
