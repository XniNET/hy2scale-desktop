//go:build darwin

package darwin

import (
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
)

const (
	CaptureGuardGroup = "_hy2scale"
	guardGroupPath    = "/Groups/" + CaptureGuardGroup
	guardGroupName    = "hy2scale capture guard"
)

// EnsureCaptureGuardGroup provisions a dedicated primary group for launchd.
// It never adopts or changes a foreign group with the same short name.
func EnsureCaptureGuardGroup() error {
	out, err := exec.Command("/usr/bin/dscl", ".", "-list", "/Groups").Output()
	if err != nil {
		return fmt.Errorf("capture guard: list local groups: %w", err)
	}
	if !slices.Contains(strings.Fields(string(out)), CaptureGuardGroup) {
		gid, err := freeSystemGID()
		if err != nil {
			return err
		}
		out, err := exec.Command("/usr/sbin/dseditgroup", "-o", "create", "-n", "/Local/Default", "-r", guardGroupName,
			"-i", strconv.Itoa(gid), CaptureGuardGroup).CombinedOutput()
		if err != nil {
			return fmt.Errorf("capture guard: create group: %w: %s", err, strings.TrimSpace(string(out)))
		}
	}
	_, err = captureGroupID()
	return err
}

// freeSystemGID: the highest unused group ID below the users' range
// (macOS gives users 501 and up; system groups sit below 500).
func freeSystemGID() (int, error) {
	out, err := exec.Command("/usr/bin/dscl", ".", "-list", "/Groups", "PrimaryGroupID").Output()
	if err != nil {
		return 0, fmt.Errorf("capture guard: list group IDs: %w", err)
	}
	used := map[int]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		if f := strings.Fields(line); len(f) == 2 {
			if id, err := strconv.Atoi(f[1]); err == nil {
				used[id] = true
			}
		}
	}
	for id := 499; id >= 300; id-- {
		if !used[id] {
			return id, nil
		}
	}
	return 0, fmt.Errorf("capture guard: no free system group ID")
}

func captureGroupID() (uint32, error) {
	out, err := exec.Command("/usr/bin/dscl", ".", "-read", guardGroupPath).Output()
	if err != nil {
		return 0, fmt.Errorf("capture guard: cannot read %s: %w", CaptureGuardGroup, err)
	}
	attrs := make(map[string]string)
	var lastKey string
	for _, line := range strings.Split(string(out), "\n") {
		if lastKey != "" && (strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")) {
			attrs[lastKey] = strings.TrimSpace(attrs[lastKey] + " " + strings.TrimSpace(line))
			continue
		}
		lastKey = ""
		if key, value, ok := strings.Cut(line, ":"); ok {
			if _, duplicate := attrs[key]; duplicate {
				return 0, fmt.Errorf("capture guard: duplicate group attribute %s", key)
			}
			attrs[key] = strings.TrimSpace(value)
			lastKey = key
		}
	}
	gid, err := strconv.ParseUint(attrs["PrimaryGroupID"], 10, 31)
	if err != nil || gid == 0 || attrs["RealName"] != guardGroupName ||
		attrs["GroupMembership"] != "" || attrs["GroupMembers"] != "" || attrs["NestedGroups"] != "" {
		return 0, fmt.Errorf("capture guard: %s is not a dedicated empty group", CaptureGuardGroup)
	}
	return uint32(gid), nil
}
