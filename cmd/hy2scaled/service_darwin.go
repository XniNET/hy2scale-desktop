//go:build darwin

package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
)

// The daemon is a launchd LaunchDaemon (root). The user interface runs
// `hy2scaled install` once with administrator rights (osascript); updates
// replace the binary and restart the job.
const (
	label      = "io.github.xninets.hy2scaled"
	installDir = "/Library/Application Support/hy2scale"
	plistPath  = "/Library/LaunchDaemons/" + label + ".plist"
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
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><true/>
	<key>StandardErrorPath</key><string>/var/log/hy2scaled.log</string>
	<key>StandardOutPath</key><string>/var/log/hy2scaled.log</string>
</dict>
</plist>
`

// install copies this executable into installDir, writes the LaunchDaemon
// and starts it. cfg is copied too when given and none is installed yet.
func install(cfg string) error {
	if os.Geteuid() != 0 {
		return fmt.Errorf("install needs root")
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
	exec.Command("launchctl", "bootout", "system/"+label).Run() // a previous version
	if err := os.WriteFile(plistPath, []byte(fmt.Sprintf(plistTmpl, label, bin, conf)), 0o644); err != nil {
		return err
	}
	if out, err := exec.Command("launchctl", "bootstrap", "system", plistPath).CombinedOutput(); err != nil {
		return fmt.Errorf("launchctl bootstrap: %v: %s", err, out)
	}
	return nil
}

// uninstall stops the job and removes it (the configuration stays).
func uninstall() error {
	if os.Geteuid() != 0 {
		return fmt.Errorf("uninstall needs root")
	}
	exec.Command("launchctl", "bootout", "system/"+label).Run()
	os.Remove(plistPath)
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
