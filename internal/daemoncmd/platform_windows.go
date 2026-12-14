package daemoncmd

import (
	"bytes"
	"fmt"
	"path/filepath"

	"github.com/xninets/hy2scale-desktop/internal/platform"
	"github.com/xninets/hy2scale-desktop/internal/platform/windows"
	"github.com/xninets/hy2scale-desktop/internal/wintundll"
)

func newPlatform() (platform.Platform, error) {
	if err := preloadWintun(); err != nil {
		return nil, err
	}
	return windows.New()
}

// preloadWintun puts the DLL the single-file app carries into the
// service's data folder (only administrators may change it) and loads it.
func preloadWintun() error {
	if !wintundll.Embedded() {
		return nil
	}
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	dir := filepath.Join(paths.dataDir, "lib")
	if err := makeServiceDir(paths.dataDir); err != nil {
		return err
	}
	if err := makeServiceDir(dir); err != nil {
		return err
	}
	err = wintundll.Preload(dir, func(path string, data []byte) error {
		return publishServiceFile(path, bytes.NewReader(data), true)
	})
	if err != nil {
		return fmt.Errorf("wintun: %w", err)
	}
	return nil
}
