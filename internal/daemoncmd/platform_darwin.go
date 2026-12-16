package daemoncmd

import (
	"github.com/xninet/hy2scale-desktop/internal/platform"
	"github.com/xninet/hy2scale-desktop/internal/platform/darwin"
)

func newPlatform() (platform.Platform, error) { return darwin.New() }
