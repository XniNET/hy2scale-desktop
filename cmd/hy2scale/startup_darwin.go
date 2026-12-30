//go:build darwin

package main

import (
	"log"
	"time"
)

func logToFile()                         {}
func onAppError(err error)               { log.Printf("app: %v", err) }
func awaitWebview(string, time.Duration) {}
func raiseWindow(uintptr)                {}
func installedVersion() string           { return "" }
