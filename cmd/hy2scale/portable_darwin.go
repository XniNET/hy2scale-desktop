//go:build darwin

package main

import (
	"context"
	"errors"
)

// macOS has no portable run: the app installs the service.
func (s *shell) startPortable(context.Context) error {
	return errors.New("portable run is Windows only")
}

func (s *shell) stopPortable(context.Context) error { return nil }
