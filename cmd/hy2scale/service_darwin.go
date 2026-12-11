//go:build darwin

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

const (
	daemonLabel = "io.github.xninets.hy2scaled"
	daemonPlist = "/Library/LaunchDaemons/" + daemonLabel + ".plist"
	daemonConf  = "/Library/Application Support/hy2scale/hy2scale.yaml"
)

func serviceInstalled() (bool, string) {
	_, err := os.Stat(daemonPlist)
	return err == nil, daemonPlist
}

// shellQuote quotes s for /bin/sh.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// appleQuote quotes s as an AppleScript string.
func appleQuote(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}

// runDaemonElevated runs hy2scaled with args as root: macOS asks for an
// administrator's password (no signed helper is needed for this).
func runDaemonElevated(args ...string) error {
	bin, err := daemonPath()
	if err != nil {
		return err
	}
	cmd := shellQuote(bin)
	for _, a := range args {
		cmd += " " + shellQuote(a)
	}
	script := "do shell script " + appleQuote(cmd) + " with administrator privileges"
	out, err := exec.Command("/usr/bin/osascript", "-e", script).CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if strings.Contains(msg, "-128") { // the user cancelled
			return fmt.Errorf("cancelled")
		}
		return fmt.Errorf("%v: %s", err, msg)
	}
	return nil
}

func restartService() error { return runDaemonElevated("restart") }

func revealConfig() error {
	return exec.Command("/usr/bin/open", "-R", daemonConf).Run()
}

func platformLang() string {
	out, err := exec.Command("/usr/bin/defaults", "read", "-g", "AppleLocale").Output()
	if err != nil {
		return "en"
	}
	switch l := strings.ToLower(string(out)); {
	case strings.HasPrefix(l, "zh"):
		return "zh"
	case strings.HasPrefix(l, "ko"):
		return "ko"
	}
	return "en"
}
