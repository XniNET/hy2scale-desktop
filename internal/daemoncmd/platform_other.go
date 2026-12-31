//go:build !darwin && !windows

package daemoncmd

import (
	"fmt"
	"runtime"

	"github.com/FrankoonG/hy2scale/clientkit/platform"
)

// On Linux, run hy2scale itself.
func newPlatform() (platform.Platform, error) {
	return nil, fmt.Errorf("%s is not supported: %w", runtime.GOOS, platform.ErrUnsupported)
}
