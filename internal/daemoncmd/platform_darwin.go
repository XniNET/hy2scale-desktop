package daemoncmd

import (
	"github.com/FrankoonG/hy2scale/clientkit/platform"
	"github.com/xninet/hy2scale-desktop/internal/platform/darwin"
)

func newPlatform() (platform.Platform, error) { return darwin.New() }
