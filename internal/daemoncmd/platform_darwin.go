package daemoncmd

import (
	"github.com/xninets/hy2scale-desktop/internal/platform"
	"github.com/xninets/hy2scale-desktop/internal/platform/darwin"
)

func newPlatform() (platform.Platform, error) { return darwin.New() }
