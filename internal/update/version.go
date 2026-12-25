package update

import (
	"strconv"
	"strings"
)

// Newer reports whether version a is newer than b: major.minor.patch, then
// a release above any of its pre-releases (0.1.0 > 0.1.0-test.1), and
// pre-releases field by field (numbers as numbers). Text that is not a
// version is never newer.
func Newer(a, b string) bool { return compareVersions(a, b) > 0 }

// IsPre reports whether v is a pre-release ("1.0.0-rc.3").
func IsPre(v string) bool {
	_, pre, ok := splitVersion(v)
	return ok && pre != ""
}

func compareVersions(a, b string) int {
	ac, ap, aok := splitVersion(a)
	bc, bp, bok := splitVersion(b)
	if !aok || !bok {
		return 0
	}
	for i := range ac {
		if ac[i] != bc[i] {
			if ac[i] > bc[i] {
				return 1
			}
			return -1
		}
	}
	switch {
	case ap == "" && bp == "":
		return 0
	case ap == "":
		return 1
	case bp == "":
		return -1
	}
	af, bf := strings.Split(ap, "."), strings.Split(bp, ".")
	for i := 0; i < len(af) && i < len(bf); i++ {
		an, aerr := strconv.Atoi(af[i])
		bn, berr := strconv.Atoi(bf[i])
		switch {
		case aerr == nil && berr == nil && an != bn:
			if an > bn {
				return 1
			}
			return -1
		case (aerr == nil) != (berr == nil):
			if aerr == nil { // numbers sort before words
				return -1
			}
			return 1
		case aerr != nil && af[i] != bf[i]:
			if af[i] > bf[i] {
				return 1
			}
			return -1
		}
	}
	switch {
	case len(af) > len(bf):
		return 1
	case len(af) < len(bf):
		return -1
	}
	return 0
}

func splitVersion(v string) (core [3]int, pre string, ok bool) {
	v = strings.TrimPrefix(v, "v")
	main, pre, _ := strings.Cut(v, "-")
	parts := strings.Split(main, ".")
	if len(parts) != 3 {
		return core, "", false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return core, "", false
		}
		core[i] = n
	}
	return core, pre, true
}
