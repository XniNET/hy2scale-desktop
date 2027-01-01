//go:build windows

package windows

import (
	"bytes"
	"encoding/xml"
	"errors"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/FrankoonG/hy2scale/clientkit/platform"
)

// Apps from the Store are installed as packages: a folder below WindowsApps
// whose manifest gives each program the name and the picture Windows shows
// for it. The program file itself often has neither (WhatsApp.Root.exe).

const (
	maxManifest  = 4 << 20
	maxLogo      = 1 << 20
	maxPackages  = 512
	resourceName = "ms-resource:"
)

type appxManifest struct {
	Properties struct {
		DisplayName string
		Logo        string
	}
	Applications struct {
		Application []appxProgram
	}
}

type appxProgram struct {
	Executable     string `xml:",attr"`
	VisualElements struct {
		DisplayName     string `xml:",attr"`
		Square44x44Logo string `xml:",attr"`
	}
}

// packaged is what the manifest says of a program file.
type packaged struct {
	name string // as Windows shows it; "" when the program is no app of its own
	logo string // the picture's file, without the qualifiers of its variants
}

var packagedPrograms struct {
	sync.Mutex
	m map[string]packaged
}

var procSHLoadIndirectString = windows.NewLazySystemDLL("shlwapi.dll").NewProc("SHLoadIndirectString")

// packageRoot splits file, a program of a package, into the package's folder
// and the path below it.
func packageRoot(file string) (root, below string, ok bool) {
	parts := strings.Split(file, `\`)
	for i := 1; i+2 < len(parts); i++ {
		// Name_Version_Architecture_Resource_Publisher
		if strings.EqualFold(parts[i], "WindowsApps") && strings.Count(parts[i+1], "_") == 4 {
			return strings.Join(parts[:i+2], `\`), strings.Join(parts[i+2:], `\`), true
		}
	}
	return "", "", false
}

// installedProgram is file, or the same program of the version installed now
// when file's package was updated since a rule named it: its folder's name
// has the version.
func installedProgram(file string) string {
	root, below, ok := packageRoot(file)
	if !ok {
		return file
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		return file
	}
	apps, old := filepath.Split(root)
	entries, err := os.ReadDir(apps)
	if err != nil {
		return file
	}
	was := strings.Split(old, "_")
	found, newest := file, time.Time{}
	for _, e := range entries {
		is := strings.Split(e.Name(), "_")
		if len(is) != 5 || !strings.EqualFold(is[0], was[0]) || !strings.EqualFold(is[4], was[4]) {
			continue
		}
		program := filepath.Join(apps, e.Name(), below)
		if st, err := os.Stat(program); err == nil && !st.IsDir() && (found == file || st.ModTime().After(newest)) {
			found, newest = program, st.ModTime()
		}
	}
	return found
}

// packagedProgram reads what file's package says of it, once per file: the
// folder's name has the version, so what it says does not change.
func packagedProgram(file string) (packaged, bool) {
	root, below, ok := packageRoot(file)
	if !ok {
		return packaged{}, false
	}
	key := strings.ToLower(file)
	packagedPrograms.Lock()
	defer packagedPrograms.Unlock()
	if p, seen := packagedPrograms.m[key]; seen {
		return p, true
	}
	p, err := readPackaged(root, below)
	if err != nil {
		return packaged{}, false
	}
	if packagedPrograms.m == nil || len(packagedPrograms.m) >= maxPackages {
		packagedPrograms.m = make(map[string]packaged)
	}
	packagedPrograms.m[key] = p
	return p, true
}

func readPackaged(root, below string) (packaged, error) {
	data, err := readLimited(filepath.Join(root, "AppxManifest.xml"), maxManifest)
	if err != nil {
		return packaged{}, err
	}
	var m appxManifest
	if err := xml.Unmarshal(data, &m); err != nil {
		return packaged{}, err
	}
	p := packaged{logo: m.Properties.Logo}
	for _, app := range m.Applications.Application {
		if !strings.EqualFold(strings.ReplaceAll(app.Executable, "/", `\`), below) {
			continue
		}
		p.name = packageText(root, app.VisualElements.DisplayName)
		if p.name == "" {
			p.name = packageText(root, m.Properties.DisplayName)
		}
		if app.VisualElements.Square44x44Logo != "" {
			p.logo = app.VisualElements.Square44x44Logo
		}
		break
	}
	// the manifest may name files of its own package only
	if p.logo = strings.ReplaceAll(p.logo, "/", `\`); p.logo != "" {
		if !filepath.IsLocal(p.logo) {
			p.logo = ""
		} else {
			p.logo = filepath.Join(root, p.logo)
		}
	}
	return p, nil
}

// packageText is a name of a manifest: as written, or the package's text it
// refers to.
func packageText(root, s string) string {
	s = strings.TrimSpace(s)
	if len(s) < len(resourceName) || !strings.EqualFold(s[:len(resourceName)], resourceName) {
		return s
	}
	ref := s[len(resourceName):]
	fullName := filepath.Base(root)
	identity, _, _ := strings.Cut(fullName, "_")
	// ms-resource://Package/Resources/Name, ms-resource:/Resources/Name, or
	// ms-resource:Name, which is one of the Resources
	var refs []string
	switch {
	case strings.HasPrefix(ref, "//"):
		refs = []string{ref}
	case strings.HasPrefix(ref, "/"):
		refs = []string{"//" + identity + ref}
	default:
		refs = []string{"//" + identity + "/Resources/" + ref, "//" + identity + "/" + ref}
	}
	// by the package's name where it is registered for this account, else
	// from its resource file
	for _, from := range []string{fullName, filepath.Join(root, "resources.pri")} {
		for _, r := range refs {
			source, err := windows.UTF16PtrFromString("@{" + from + "?" + resourceName + r + "}")
			if err != nil {
				return ""
			}
			var out [512]uint16
			hr, _, _ := procSHLoadIndirectString.Call(uintptr(unsafe.Pointer(source)), uintptr(unsafe.Pointer(&out[0])), uintptr(len(out)), 0)
			if text := strings.TrimSpace(windows.UTF16ToString(out[:])); hr == 0 && text != "" && !strings.HasPrefix(text, "@{") {
				return text
			}
		}
	}
	return ""
}

// packageLogo is the picture of file's package as PNG; nil when it has none.
func packageLogo(p packaged) []byte {
	if p.logo == "" {
		return nil
	}
	dir, base := filepath.Split(p.logo)
	ext := filepath.Ext(base)
	base = strings.ToLower(strings.TrimSuffix(base, ext))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	best, bestRank := "", -1
	for _, e := range entries {
		name := strings.ToLower(e.Name())
		if e.IsDir() || filepath.Ext(name) != ".png" {
			continue
		}
		stem := strings.TrimSuffix(name, ".png")
		qualifiers := ""
		if stem != base {
			if !strings.HasPrefix(stem, base+".") {
				continue
			}
			qualifiers = stem[len(base)+1:]
		}
		if rank := logoRank(qualifiers); rank > bestRank {
			best, bestRank = e.Name(), rank
		}
	}
	if best == "" {
		return nil
	}
	data, err := readLimited(filepath.Join(dir, best), maxLogo)
	if err != nil {
		return nil
	}
	if c, err := png.DecodeConfig(bytes.NewReader(data)); err != nil || c.Width > maxIconSide || c.Height > maxIconSide {
		return nil
	}
	return data
}

// logoRank orders the variants of a picture (-1: not one to show): the
// smallest that is large enough, else the largest; of a size, the one
// without a plate behind it.
func logoRank(qualifiers string) int {
	const base = 44 // the picture's size at scale 100
	size, rank := base, 0
	for _, q := range strings.FieldsFunc(qualifiers, func(r rune) bool { return r == '_' || r == '.' }) {
		kind, value, _ := strings.Cut(q, "-")
		n, err := strconv.Atoi(value)
		switch {
		case kind == "targetsize" && err == nil:
			size, rank = n, rank+2
		case kind == "scale" && err == nil:
			size = base * n / 100
		case kind == "altform" && value == "unplated":
			rank++
		default: // high contrast, light themes, languages
			return -1
		}
	}
	if size <= 0 || size > maxIconSide {
		return -1
	}
	if size >= platform.AppIconSize {
		return (2*maxIconSide-size)*4 + rank
	}
	return size*4 + rank
}

func readLimited(file string, limit int64) ([]byte, error) {
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, os.ErrInvalid
	}
	return data, nil
}

// AppTitle is the name an app is shown by: the one its package gives it,
// else its file's name.
func AppTitle(file string) string {
	if p, ok := packagedProgram(file); ok && p.name != "" {
		return p.name
	}
	return programName(file)
}
