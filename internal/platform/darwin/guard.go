//go:build darwin

package darwin

import (
	"bytes"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/FrankoonG/hy2scale/clientkit/platform"
	"golang.org/x/sys/unix"
)

const (
	captureAnchor = "com.apple/io.xninet.hy2scaled.capture"
	guardDir      = "/var/run/io.xninet.hy2scaled.capture"
	// what builds before 1.0.0 used; cleared like this one's own
	oldAnchor   = "com.apple/io.github.xninet.hy2scaled.capture"
	oldGuardDir = "/var/run/io.github.xninet.hy2scaled.capture"
	guardTable  = "hy2scale_capture"
)

type captureGuard struct {
	lock      *os.File
	tun       *ownedTun
	installed bool
	prefixes  []netip.Prefix
	gid       uint32
	reply     string                   // replyUplink.key of the loaded rules (reply.go)
	pings     map[netip.Addr]time.Time // let out for echo requests, until when (ping_pass.go)
}

var pfToken = regexp.MustCompile(`(?m)^Token\s*:\s*([0-9]+)\s*$`)
var guardTunName = regexp.MustCompile(`^utun[0-9]+$`)

func pf(input string, args ...string) (string, error) {
	cmd := exec.Command("/sbin/pfctl", args...)
	cmd.Env = []string{"LC_ALL=C"}
	cmd.Stdin = strings.NewReader(input)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("pfctl %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	if len(args) == 1 && args[0] == "-E" {
		return string(stdout) + stderr.String(), nil
	}
	return strings.TrimSpace(string(stdout)), nil
}

// Accept only the stock policy. Existing states can bypass new rules,
// and foreign quick rules can bypass the anchor. Never flush either globally.
func checkGuardAttach() error {
	type check struct{ anchor, view, want string }
	checks := []check{
		{"", "rules", "scrub-anchor \"com.apple/*\" all fragment reassemble\nanchor \"com.apple/*\" all"},
		{"", "nat", "nat-anchor \"com.apple/*\" all\nrdr-anchor \"com.apple/*\" all"},
		{"", "dummynet", `dummynet-anchor "com.apple/*" all`},
		{"", "Anchors", "com.apple"},
		{"com.apple", "Anchors", "com.apple/200.AirDrop\ncom.apple/250.ApplicationFirewall"},
		{"com.apple", "rules", "anchor \"200.AirDrop/*\" all\nanchor \"250.ApplicationFirewall/*\" all"},
		{captureAnchor, "rules", ""},
		{captureAnchor, "nat", ""},
		{captureAnchor, "dummynet", ""},
		{captureAnchor, "Anchors", ""},
		{captureAnchor, "Tables", ""},
		{oldAnchor, "rules", ""},
	}
	for _, anchor := range []string{"com.apple", "com.apple/200.AirDrop", "com.apple/250.ApplicationFirewall"} {
		checks = append(checks, check{anchor, "nat", ""}, check{anchor, "dummynet", ""})
		if anchor != "com.apple" {
			checks = append(checks, check{anchor, "Anchors", ""}, check{anchor, "rules", ""})
		}
	}
	for _, entry := range checks {
		args := []string{"-s", entry.view}
		if entry.anchor != "" {
			args = append([]string{"-a", entry.anchor}, args...)
		}
		out, err := pf("", args...)
		if err != nil {
			return err
		}
		if entry.anchor == "com.apple" && entry.view == "Anchors" {
			lines := strings.Split(out, "\n")
			out = strings.Join(slices.DeleteFunc(lines, func(line string) bool {
				line = strings.TrimSpace(line)
				return line == captureAnchor || line == oldAnchor || !strings.Contains(entry.want, line) && emptyAnchor(line)
			}), "\n")
		}
		if strings.Join(strings.Fields(out), " ") != strings.Join(strings.Fields(entry.want), " ") {
			return fmt.Errorf("capture guard: unsupported PF layout (%s); set protection to Allow in Settings", strings.Join(args, " "))
		}
	}
	interfaces, err := pf("", "-v", "-s", "Interfaces")
	if err != nil {
		return err
	}
	if strings.Contains(interfaces, "(") {
		return errors.New("capture guard: PF interface flags are set; set protection to Allow in Settings")
	}
	// Existing states would let their connections bypass the new rules.
	// With the stock policy no rule keeps or needs them (an older guard
	// left them: one that took only its current set's states), so they
	// go rather than keep capture off until they expire.
	killGuardStates()
	if states, err := pf("", "-s", "states"); err != nil {
		return err
	} else if strings.TrimSpace(states) != "" {
		return errors.New("capture guard: unsupported PF layout (-s states); set protection to Allow in Settings")
	}
	return nil
}

// emptyAnchor: nothing is in the anchor. What another program has emptied
// keeps its name until the system starts again.
func emptyAnchor(anchor string) bool {
	for _, view := range []string{"rules", "nat", "dummynet", "Anchors"} {
		if out, err := pf("", "-a", anchor, "-s", view); err != nil || strings.TrimSpace(out) != "" {
			return false
		}
	}
	return true
}

func lockGuard(dir string) (*os.File, error) {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	var info unix.Stat_t
	if err := unix.Lstat(dir, &info); err != nil {
		return nil, err
	}
	if info.Uid != 0 || info.Mode&(unix.S_IFMT|0o777) != unix.S_IFDIR|0o700 {
		return nil, errors.New("capture guard: unsafe runtime directory")
	}
	fd, err := unix.Open(filepath.Join(dir, "lock"), unix.O_CREAT|unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		unix.Close(fd)
		return nil, fmt.Errorf("capture guard: lock: %w", err)
	}
	return os.NewFile(uintptr(fd), "capture guard lock"), nil
}

// CleanupStaleCaptureGuard clears this daemon's journaled PF footprint after an
// unclean exit. Do not call it while an instance owns a capture guard.
func CleanupStaleCaptureGuard() error {
	return errors.Join(cleanupStaleGuard(oldGuardDir, oldAnchor), cleanupStaleGuard(guardDir, captureAnchor))
}

func cleanupStaleGuard(dir, anchor string) error {
	if _, err := os.Lstat(dir); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	lock, err := lockGuard(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	return cleanupLockedGuard(dir, anchor)
}

func (p *darwinPlatform) CleanupStaleCaptureGuard() error { return CleanupStaleCaptureGuard() }

func cleanupLockedGuard(dir, anchor string) error {
	path := filepath.Join(dir, "reference")
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	fields := strings.Fields(string(data))
	if len(fields) != 2 {
		return errors.New("capture guard: invalid PF reference journal")
	}
	token, err := strconv.ParseUint(fields[1], 10, 64)
	if err != nil || token == 0 {
		return errors.New("capture guard: invalid PF reference token")
	}
	boot, err := unix.Sysctl("kern.bootsessionuuid")
	if err != nil {
		return err
	}
	if fields[0] == boot {
		if _, err := pf("", "-a", anchor, "-f", "-"); err != nil {
			return err
		}
		// after the rules, which would make new ones; before the table
		killGuardStates()
		if _, err := pf("", "-a", anchor, "-t", guardTable, "-T", "kill"); err != nil {
			return err
		}
		// the on-link table (reply.go) and the pinged addresses
		// (ping_pass.go); a guard of an older version has none
		_, _ = pf("", "-a", anchor, "-t", replyTable, "-T", "kill")
		_, _ = pf("", "-a", anchor, "-t", pingTable, "-T", "kill")
		refs, err := pf("", "-s", "References")
		if err != nil {
			return err
		}
		if slices.Contains(strings.Fields(refs), fields[1]) {
			if _, err := pf("", "-X", fields[1]); err != nil {
				return errors.New("capture guard: could not release its PF reference")
			}
		}
	}
	return os.Remove(path)
}

// killGuardStates drops the states the anchor's reply rules kept. Left
// behind, they outlive the anchor and make the next attach refuse (it
// accepts no states) until they expire, which for TCP takes hours. Their
// sources are not only what the captured set holds now: a state made
// while it was wider (rules that capture everything) or by the on-link
// rule stays when the set shrinks. So every state goes: with the stock
// policy no other rule keeps state, and with the anchor's rules gone no
// rule blocks, so the connections pass on without them.
func killGuardStates() {
	if states, err := pf("", "-s", "states"); err != nil || strings.TrimSpace(states) == "" {
		return
	}
	_, _ = pf("", "-k", "0.0.0.0/0")
	_, _ = pf("", "-k", "::/0")
}

func installGuard(tun string, gid uint32, prefixes []netip.Prefix, up replyUplink) error {
	if err := checkGuardAttach(); err != nil {
		return err
	}
	boot, err := unix.Sysctl("kern.bootsessionuuid")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(guardDir, "reference-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	out, err := pf("", "-E")
	if err != nil {
		return err
	}
	match := pfToken.FindStringSubmatch(out)
	if match == nil {
		return errors.New("capture guard: PF did not return its reference token")
	}
	_, err = fmt.Fprintln(temp, boot, match[1])
	if err == nil {
		err = temp.Sync()
	}
	if err == nil {
		err = os.Rename(temp.Name(), filepath.Join(guardDir, "reference"))
	}
	if err != nil {
		if _, releaseErr := pf("", "-X", match[1]); releaseErr != nil {
			return errors.Join(err, errors.New("capture guard: could not release its unjournaled PF reference"))
		}
		return err
	}
	return loadGuardRules(tun, gid, prefixes, up, nil)
}

// loadGuardRules loads the anchor: the captured set, its on-link part,
// the replies kept on the uplink (reply.go), the service's pings
// (ping_pass.go), then the guard itself.
func loadGuardRules(tun string, gid uint32, prefixes []netip.Prefix, up replyUplink, pings map[netip.Addr]time.Time) error {
	var rules strings.Builder
	fmt.Fprintf(&rules, "table <%s> persist { %s }\n", guardTable, strings.Join(prefixText(prefixes), ", "))
	fmt.Fprintf(&rules, "table <%s> persist { %s }\n", replyTable, strings.Join(prefixText(onLink(prefixes, up.Nets)), ", "))
	rules.WriteString(replyRules(up))
	fmt.Fprintf(&rules, "pass out quick on { lo0, %s } to <%s> no state\n", tun, guardTable)
	fmt.Fprintf(&rules, "pass out quick proto { tcp, udp } to <%s> group = %d no state\n", guardTable, gid)
	rules.WriteString(pingRules(pings))
	fmt.Fprintf(&rules, "block drop out quick to <%s>\n", guardTable)
	_, err := pf(rules.String(), "-a", captureAnchor, "-f", "-")
	return err
}

func prefixText(prefixes []netip.Prefix) []string {
	text := make([]string, 0, len(prefixes))
	for _, prefix := range prefixes {
		text = append(text, prefix.String())
	}
	return text
}

var _ interface {
	SyncCaptureGuard(platform.Tun, []netip.Prefix) error
	RemoveCaptureGuard(platform.Tun) error
} = (*darwinPlatform)(nil)

func (p *darwinPlatform) SyncCaptureGuard(t platform.Tun, prefixes []netip.Prefix) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	tun, ok := t.(*ownedTun)
	if !ok || tun == nil || tun.p != p || tun.closed || !guardTunName.MatchString(tun.name) {
		return errors.New("capture guard: need an open owned utun")
	}
	var wanted []netip.Prefix
	for _, prefix := range prefixes {
		if !prefix.IsValid() || prefix.Addr().Is4In6() {
			return fmt.Errorf("capture guard: invalid prefix %s", prefix)
		}
		wanted = append(wanted, prefix.Masked())
	}
	sortPrefixes(wanted)
	wanted = slices.Compact(wanted)
	if p.guard != nil {
		if p.guard.tun != tun {
			return errors.New("capture guard: already owns another utun")
		}
		if !p.guard.installed {
			return errors.New("capture guard: remove failed installation before retrying")
		}
		up := p.currentReplyUplink()
		if up.key() != p.guard.reply {
			// another uplink, gateway or network: the reply rules change
			if err := loadGuardRules(tun.name, p.guard.gid, wanted, up, p.guard.pings); err != nil {
				return err
			}
			p.guard.prefixes, p.guard.reply = wanted, up.key()
			return nil
		}
		if slices.Equal(p.guard.prefixes, wanted) {
			return nil
		}
		if _, err := pf(strings.Join(prefixText(wanted), "\n")+"\n", "-a", captureAnchor, "-t", guardTable, "-T", "replace", "-f", "-"); err != nil {
			return err
		}
		if _, err := pf(strings.Join(prefixText(onLink(wanted, up.Nets)), "\n")+"\n", "-a", captureAnchor, "-t", replyTable, "-T", "replace", "-f", "-"); err != nil {
			return err
		}
		p.guard.prefixes = wanted
		return nil
	}
	if os.Geteuid() != 0 {
		return errors.New("capture guard: needs root")
	}
	gid, err := captureGroupID()
	if err != nil {
		return err
	}
	if uint32(os.Getgid()) != gid || uint32(os.Getegid()) != gid {
		return fmt.Errorf("capture guard: needs primary group %s", CaptureGuardGroup)
	}
	lock, err := lockGuard(guardDir)
	if err != nil {
		return err
	}
	p.guard = &captureGuard{lock: lock, tun: tun}
	if err := cleanupLockedGuard(guardDir, captureAnchor); err != nil {
		return err
	}
	up := p.currentReplyUplink()
	if err := installGuard(tun.name, gid, wanted, up); err != nil {
		return err
	}
	p.guard.installed = true
	p.guard.prefixes, p.guard.gid, p.guard.reply = wanted, gid, up.key()
	return nil
}

func (p *darwinPlatform) RemoveCaptureGuard(t platform.Tun) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if tun, ok := t.(*ownedTun); p.guard == nil || !ok || p.guard.tun != tun {
		return nil
	}
	if err := cleanupLockedGuard(guardDir, captureAnchor); err != nil {
		p.guard.installed = false
		return err
	}
	err := p.guard.lock.Close()
	p.guard = nil
	return err
}
