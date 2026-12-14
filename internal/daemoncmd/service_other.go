//go:build !darwin && !windows

package daemoncmd

import "errors"

var errNoService = errors.New("service installation is for macOS and Windows")

func install(string, []string, bool) error { return errNoService }
func allow(string) error                   { return errNoService }
func checkOperator(string) error           { return nil }
func uninstall(uninstallOptions) error     { return errNoService }
func serviceRun() (bool, error)            { return false, nil }
func restart() error                       { return errNoService }
