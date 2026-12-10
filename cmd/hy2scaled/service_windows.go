//go:build windows

package main

import "errors"

// TODO: a Windows service (golang.org/x/sys/windows/svc) once vendored.
var errNoService = errors.New("the Windows service is not implemented yet")

func install(string) error      { return errNoService }
func uninstall() error          { return errNoService }
func serviceRun() (bool, error) { return false, nil }
