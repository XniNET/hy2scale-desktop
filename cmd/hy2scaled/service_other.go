//go:build !darwin && !windows

package main

import "errors"

var errNoService = errors.New("service installation is for macOS and Windows")

func install(string) error      { return errNoService }
func uninstall() error          { return errNoService }
func serviceRun() (bool, error) { return false, nil }
func restart() error            { return errNoService }
