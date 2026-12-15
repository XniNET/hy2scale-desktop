//go:build !windows && !darwin

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// no native web views here: the page frames sites
func newNativeWeb(*application.WebviewWindow) nativeWeb { return nil }

func runWebHelper([]string) {}
