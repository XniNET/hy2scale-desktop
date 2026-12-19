package engine

import (
	"errors"
	"path"
	"strings"

	"github.com/FrankoonG/hy2scale/core/policy"
)

// FieldApp is the condition field of the program that opened a connection
// on this device (a host field: core knows nothing of it). Its values:
//
//   - a name ("chrome", "Safari"): the program's file name or app bundle,
//     with or without ".exe" / ".app", in any case;
//   - a path (with / or \): the program's full path; one ending in a
//     separator is a folder and matches every program under it;
//   - either with * for any run of characters.
//
// A connection has the values the host's process lookup gives
// (Options.HostValues): the program's file name, its path and, on macOS,
// the app bundle it runs from.
const FieldApp = "app"

func init() {
	if err := policy.RegisterField(policy.HostField{Name: FieldApp, Check: checkApp, Match: MatchApp}); err != nil {
		panic(err)
	}
}

// pathValue: an app value naming a path (it has a separator).
func pathValue(v string) bool { return strings.ContainsAny(v, `/\`) }

// foldApp: the comparable form of an app value or a program's name or
// path (lower case, forward slashes).
func foldApp(s string) string { return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(s), `\`, "/")) }

func checkApp(v string) error {
	if strings.TrimSpace(v) == "" {
		return errors.New("empty app")
	}
	if _, err := path.Match(foldApp(v), ""); err != nil {
		return errors.New("invalid pattern")
	}
	return nil
}

// trimApp drops the executable or bundle extension of a name.
func trimApp(s string) string {
	for _, ext := range []string{".exe", ".app"} {
		if strings.HasSuffix(s, ext) && len(s) > len(ext) {
			return s[:len(s)-len(ext)]
		}
	}
	return s
}

// globMatch: pattern (with *) matches s; a '*' may span separators.
func globMatch(pattern, s string) bool {
	if !strings.Contains(pattern, "*") {
		return pattern == s
	}
	parts := strings.Split(pattern, "*")
	if !strings.HasPrefix(s, parts[0]) {
		return false
	}
	s = s[len(parts[0]):]
	for i, part := range parts[1:] {
		if i == len(parts)-2 {
			return strings.HasSuffix(s, part)
		}
		at := strings.Index(s, part)
		if at < 0 {
			return false
		}
		s = s[at+len(part):]
	}
	return true
}

// MatchApp reports whether rule value v matches got, one of a connection's
// app values (a name, or a path when it has a separator).
func MatchApp(v, got string) bool {
	v, got = foldApp(v), foldApp(got)
	if v == "" || got == "" {
		return false
	}
	if pathValue(v) {
		if !strings.Contains(got, "/") {
			return false
		}
		if strings.HasSuffix(v, "/") {
			return strings.HasPrefix(got, v) || globMatch(v+"*", got)
		}
		return globMatch(v, got)
	}
	if strings.Contains(got, "/") {
		return false
	}
	return globMatch(v, got) || globMatch(trimApp(v), trimApp(got))
}

// AppValues are a program's values of the app field: its file name, its
// path and, for a program inside a macOS app bundle, the bundle's name.
func AppValues(name, file string) []string {
	var out []string
	add := func(s string) {
		if s != "" && !containsFold(out, s) {
			out = append(out, s)
		}
	}
	add(name)
	if file != "" {
		norm := strings.ReplaceAll(file, `\`, "/")
		add(path.Base(norm))
		add(file)
		for _, seg := range strings.Split(norm, "/") {
			if strings.HasSuffix(strings.ToLower(seg), ".app") {
				add(seg)
				break
			}
		}
	}
	return out
}

func containsFold(list []string, s string) bool {
	for _, x := range list {
		if strings.EqualFold(x, s) {
			return true
		}
	}
	return false
}
