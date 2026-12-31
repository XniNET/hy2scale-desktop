//go:build darwin

package daemoncmd

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"github.com/xninet/hy2scale-desktop/internal/platform/darwin"
	"github.com/xninet/hy2scale-desktop/internal/selfupdate"
)

// The daemon is a launchd LaunchDaemon (root). The user interface runs
// `hy2scaled install` once with administrator rights (osascript); updates
// replace the binary and restart the job.
const (
	label      = "io.xninet.hy2scaled"
	installDir = "/Library/Application Support/hy2scale"
	plistPath  = "/Library/LaunchDaemons/" + label + ".plist"
	// the job of builds before 1.0.0: this one replaces it
	oldLabel     = "io.github.xninet.hy2scaled"
	oldPlistPath = "/Library/LaunchDaemons/" + oldLabel + ".plist"
)

var plistTmpl = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>%s</string>
	<key>ProgramArguments</key>
	<array>
		<string>%s</string>
		<string>-config</string><string>%s</string>
	</array>
	<key>GroupName</key><string>%s</string>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><true/>
	<key>StandardErrorPath</key><string>/var/log/hy2scaled.log</string>
	<key>StandardOutPath</key><string>/var/log/hy2scaled.log</string>
</dict>
</plist>
`

// checkOperator: a macOS user ID.
func checkOperator(id string) error {
	if _, err := strconv.ParseUint(id, 10, 32); err != nil {
		return fmt.Errorf("operator %q is not a user ID", id)
	}
	return nil
}

// writeOperators adds ids to the operators file (root, 0644).
func writeOperators(ids []string) error {
	path := filepath.Join(installDir, operatorsName)
	have, err := loadOperators(path)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, formatOperators(addOperators(have, ids...)), 0o644); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

// allow adds an operator and restarts the daemon to apply it.
func allow(id string) error {
	if os.Geteuid() != 0 {
		return fmt.Errorf("allow needs root")
	}
	if err := writeOperators([]string{id}); err != nil {
		return err
	}
	return restart()
}

// install copies this executable into installDir, writes the LaunchDaemon
// and starts it. cfg is copied too when given and none is installed yet;
// operators are added to the operators file.
func install(cfg string, operators []string, _ bool) error {
	if os.Geteuid() != 0 {
		return fmt.Errorf("install needs root")
	}
	if err := darwin.EnsureCaptureGuardGroup(); err != nil {
		return err
	}
	if err := os.MkdirAll(installDir, 0o755); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	bin := filepath.Join(installDir, "hy2scaled")
	if err := copyFile(self, bin, 0o755); err != nil {
		return err
	}
	conf := filepath.Join(installDir, "hy2scale.yaml")
	if _, err := os.Stat(conf); os.IsNotExist(err) && cfg != "" {
		if err := copyFile(cfg, conf, 0o600); err != nil {
			return err
		}
	}
	if err := writeOperators(operators); err != nil {
		return fmt.Errorf("operators: %w", err)
	}
	if err := os.WriteFile(plistPath, []byte(fmt.Sprintf(plistTmpl, label, bin, conf, darwin.CaptureGuardGroup)), 0o644); err != nil {
		return err
	}
	if err := unloadServices(); err != nil {
		return err
	}
	if out, err := exec.Command("launchctl", "bootstrap", "system", plistPath).CombinedOutput(); err != nil {
		return fmt.Errorf("launchctl bootstrap: %v: %s", err, out)
	}
	return nil
}

// unloadServices stops this job and an old build's, whose file goes too: two
// would start at the next boot.
func unloadServices() error {
	for _, name := range []string{label, oldLabel} {
		if err := unloadService(name); err != nil {
			return err
		}
	}
	if err := os.Remove(oldPlistPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func unloadService(name string) error {
	job := "system/" + name
	if exec.Command("launchctl", "print", job).Run() != nil {
		return nil
	}
	if out, err := exec.Command("launchctl", "bootout", job).CombinedOutput(); err != nil {
		return fmt.Errorf("launchctl bootout: %v: %s", err, out)
	}
	deadline := time.Now().Add(30 * time.Second)
	for exec.Command("launchctl", "print", job).Run() == nil {
		if time.Now().After(deadline) {
			return fmt.Errorf("launchctl bootout: timed out waiting for %s to unload", job)
		}
		time.Sleep(100 * time.Millisecond)
	}
	return nil
}

// uninstall stops the job and removes it (the configuration stays).
func uninstall(uninstallOptions) error {
	if os.Geteuid() != 0 {
		return fmt.Errorf("uninstall needs root")
	}
	if err := unloadServices(); err != nil {
		return err
	}
	if err := darwin.CleanupStaleCaptureGuard(); err != nil {
		return err
	}
	os.Remove(plistPath)
	os.RemoveAll(filepath.Join(installDir, selfupdate.DirName))
	return os.Remove(filepath.Join(installDir, "hy2scaled"))
}

// serviceRun: launchd starts the daemon as an ordinary process and stops
// it with SIGTERM, which run already handles.
func serviceRun() (bool, error) { return false, nil }

func copyFile(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// restart restarts the installed daemon.
func restart() error {
	if os.Geteuid() != 0 {
		return fmt.Errorf("restart needs root")
	}
	if out, err := exec.Command("launchctl", "kickstart", "-k", "system/"+label).CombinedOutput(); err != nil {
		return fmt.Errorf("launchctl kickstart: %v: %s", err, out)
	}
	return nil
}
