//go:build darwin

package main

import (
	"context"
	"errors"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// macOS: the system activates the running copy itself; another copy only
// brings this window forward.
func (s *shell) secondInstance(application.SecondInstanceData) { s.showWindow() }

func (s *shell) keepInstalled() error { return errors.New("Windows only") }

func (s *shell) awaitOldDaemon(context.Context) {}
