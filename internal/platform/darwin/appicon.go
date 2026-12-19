//go:build darwin

package darwin

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

var _ platform.AppIconer = (*darwinPlatform)(nil)

const (
	maxPlistBytes = 4 << 20
	maxICNSBytes  = 32 << 20
)

// AppIcon returns the icon of the application bundle holding path. A
// helper inside a bundle (Chrome's helper apps) without an icon of its own
// takes the icon of an enclosing bundle. Programs outside a bundle and
// bundles with only an asset catalog (Assets.car) have none.
func (*darwinPlatform) AppIcon(path string) ([]byte, error) { return ProgramIcon(path) }

// ProgramIcon is AppIcon without a platform (the app's own process: the
// icon of an app just chosen for a rule).
func ProgramIcon(path string) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("appicon: path is not absolute")
	}
	// path itself may be the bundle (an app chosen for a rule)
	for dir := filepath.Clean(path); dir != "/" && dir != "."; dir = filepath.Dir(dir) {
		if !strings.HasSuffix(dir, ".app") {
			continue
		}
		if icon, err := bundleIcon(dir); err == nil && icon != nil {
			return icon, nil
		}
	}
	return nil, nil
}

func bundleIcon(bundle string) ([]byte, error) {
	name, err := plistString(filepath.Join(bundle, "Contents", "Info.plist"), "CFBundleIconFile")
	if err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	if name == "" || strings.Contains(name, "/") || strings.HasPrefix(name, ".") {
		return nil, nil
	}
	if filepath.Ext(name) != ".icns" {
		name += ".icns"
	}
	data, err := readLimited(filepath.Join(bundle, "Contents", "Resources", name), maxICNSBytes)
	if err != nil {
		return nil, err
	}
	icon, err := platform.PNGFromICNS(data, platform.AppIconSize)
	if errors.Is(err, platform.ErrNoICNSImage) {
		return nil, nil
	}
	return icon, err
}

// plistString returns a string value of a property list's top-level
// dictionary ("" when the key is missing or not a string). XML lists are
// parsed here; binary ones are read by plutil.
func plistString(path, key string) (string, error) {
	data, err := readLimited(path, maxPlistBytes)
	if err != nil {
		return "", err
	}
	if !bytes.HasPrefix(data, []byte("bplist")) {
		if m, err := xmlPlistStrings(data); err == nil {
			s, _ := m[key].(string)
			return s, nil
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// JSON conversion fails on lists holding data or date values; extracting
	// the key alone does not, but "raw" output needs macOS 12.
	out, err := exec.CommandContext(ctx, "/usr/bin/plutil", "-convert", "json", "-o", "-", path).Output()
	if err == nil {
		var m map[string]any
		if err := json.Unmarshal(out, &m); err != nil {
			return "", err
		}
		s, _ := m[key].(string)
		return s, nil
	}
	out, err = exec.CommandContext(ctx, "/usr/bin/plutil", "-extract", key, "raw", "-expect", "string", "-o", "-", path).Output()
	if err != nil {
		// a missing key also fails
		return "", nil
	}
	return strings.TrimRight(string(out), "\n"), nil
}

// xmlPlistStrings returns the string values of the top-level dictionary of
// an XML property list.
func xmlPlistStrings(data []byte) (map[string]any, error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false
	m := map[string]any{}
	depth, dict := 0, 0
	var key string
	var haveKey, inDict bool
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			depth++
			if t.Name.Local == "dict" && !inDict {
				inDict, dict = true, depth
				continue
			}
			if !inDict || depth != dict+1 {
				continue
			}
			var text string
			if t.Name.Local == "key" || t.Name.Local == "string" {
				if err := dec.DecodeElement(&text, &t); err != nil {
					return nil, err
				}
				depth--
			}
			switch {
			case t.Name.Local == "key":
				key, haveKey = strings.TrimSpace(text), true
			case haveKey && t.Name.Local == "string":
				m[key] = text
				haveKey = false
			default:
				haveKey = false
			}
		case xml.EndElement:
			if inDict && depth == dict {
				return m, nil
			}
			depth--
		}
	}
	if !inDict {
		return nil, errors.New("plist: no dictionary")
	}
	return m, nil
}

func readLimited(path string, limit int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("appicon: file too large")
	}
	return data, nil
}
