//go:build windows

package daemoncmd

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc/mgr"
)

// attach runs the daemon for the portable app: as administrator, in the
// foreground, with the service's data (configuration and operators in
// ProgramData) and for as long as the app (process parent) runs. When
// the app exits, crashed or not, the daemon puts the system back and
// exits. It refuses to run beside an installed service.
func attach(parent uint32, operators []string) error {
	// started without the rights (no UAC elevation took place): say so,
	// rather than fail on the first protected folder
	if !elevated() {
		return errors.New("administrator rights are required")
	}
	if manager, err := mgr.Connect(); err == nil {
		service, openErr := manager.OpenService(serviceName)
		manager.Disconnect()
		if openErr == nil {
			service.Close()
			return errors.New("the service is installed")
		}
	}
	app, err := windows.OpenProcess(windows.SYNCHRONIZE, false, parent)
	if err != nil {
		return fmt.Errorf("app process %d: %w", parent, err)
	}
	defer windows.CloseHandle(app)
	paths, err := windowsServicePaths()
	if err != nil {
		return err
	}
	if err := makeServiceDir(paths.dataDir); err != nil {
		return err
	}
	if err := checkServicePath(paths.config, serviceFileACL, false); errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		if err := publishServiceFile(paths.config, bytes.NewReader(firstConfig()), false); err != nil {
			return fmt.Errorf("first configuration: %w", err)
		}
	} else if err != nil {
		return err
	}
	if err := writeOperators(paths, operators); err != nil {
		return fmt.Errorf("operators: %w", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		windows.WaitForSingleObject(app, windows.INFINITE)
		cancel()
	}()
	os.Args = []string{os.Args[0], "-config", paths.config}
	// once it serves, the caller's pipe is done with (it reported nothing)
	served := func() {
		if pipe, ok := reported.(io.Closer); ok {
			pipe.Close()
		}
		reported = nil
	}
	return runContext(ctx, served, func(h http.Handler) http.Handler {
		// POST /v1/detach stops it (the app is turning into an install)
		mux := http.NewServeMux()
		mux.HandleFunc("POST /v1/detach", func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
			cancel()
		})
		mux.Handle("/", h)
		return mux
	})
}

// firstConfig is the configuration a first run starts with: this device's
// name, no gateways, the system's resolvers (as the app's first install).
func firstConfig() []byte {
	host, _ := os.Hostname()
	host = strings.TrimSuffix(host, ".local")
	if host == "" {
		host = "desktop"
	}
	return fmt.Appendf(nil, "name: %q\ngateways: []\ntun:\n  name: hy2scale\n  mtu: 1400\nconnect: false\n", host)
}
