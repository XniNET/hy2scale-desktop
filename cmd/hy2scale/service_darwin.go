//go:build darwin

package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

const (
	daemonPlist = "/Library/LaunchDaemons/" + appID + "d.plist"
	// an old build's service: installing this one's replaces it
	oldDaemonPlist = "/Library/LaunchDaemons/" + oldAppID + "d.plist"
	daemonConf     = "/Library/Application Support/hy2scale/hy2scale.yaml"
)

func serviceInstalled() (bool, string) {
	for _, plist := range []string{daemonPlist, oldDaemonPlist} {
		if _, err := os.Stat(plist); err == nil {
			return true, plist
		}
	}
	return false, daemonPlist
}

// shellQuote quotes s for /bin/sh.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// appleQuote quotes s as an AppleScript string.
func appleQuote(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(s) + `"`
}

// startService: a launchd system daemon starts only as root.
func startService() error { return errors.New("needs an administrator") }

// installedDaemon is the daemon's root-owned copy.
func installedDaemon() string { return "/Library/Application Support/hy2scale/hy2scaled" }

// currentAccount is this process's user ID: the account the daemon is
// asked to accept.
func currentAccount() (string, error) { return strconv.Itoa(os.Getuid()), nil }

// refused: the daemon accepted the connection and closed it (it checks
// the peer's user ID).
func refused(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.ECONNRESET)
}

// runElevated runs bin with args as root: macOS asks for an
// administrator's password (no signed helper is needed for this).
// runElevatedOn: osascript gives the command's output only at the end,
// so there are no steps to pass on.
func runElevatedOn(_ func(string), bin string, args ...string) error {
	return runElevated(bin, args...)
}

func runElevated(bin string, args ...string) error {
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

// ownerWindow: the Windows UAC prompt's owner; unused on macOS.
var ownerWindow func() uintptr
