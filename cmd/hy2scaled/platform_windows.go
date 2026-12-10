package main

import (
	"github.com/xninets/hy2scale-desktop/internal/platform"
	"github.com/xninets/hy2scale-desktop/internal/platform/windows"
)

func newPlatform() (platform.Platform, error) { return windows.New() }
