//go:build windows

package main

import "github.com/wailsapp/wails/v3/pkg/application"

func autostartEnabled(app *application.App) (bool, error) {
	return app.Autostart.IsEnabled()
}

func setAutostart(app *application.App, enabled bool) error {
	if !enabled {
		return app.Autostart.Disable()
	}
	return app.Autostart.EnableWithOptions(application.AutostartOptions{
		Identifier: "io.github.xninets.hy2scale",
		Arguments:  []string{"--hidden"},
	})
}
