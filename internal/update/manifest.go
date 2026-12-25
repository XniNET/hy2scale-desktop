// Package update finds, downloads and checks newer releases of the client.
//
// Each release publishes a small signed manifest (its version and every
// package's size and SHA-256) on the repository's branch Ref, one file per
// channel. Manifests and packages are fetched through the GitHub addresses
// of the public-services list, GitHub itself and mirrors. Mirrors are third
// parties: only a manifest signed by the release key is believed, only a
// package that matches it is kept, and only a newer version is offered.
package update

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"strings"
)

const (
	// Repo publishes the releases and, on the branch Ref, the manifests
	// (<channel>.json).
	Repo = "XniNET/hy2scale-desktop"
	Ref  = "updates"

	// product is the manifest's name: another product's never fits.
	product = "hy2scale-desktop"
	// domain prefixes the signed message, so that no other signature of
	// the key can stand in for a manifest's.
	domain = "hy2scale-desktop/update/v1\n"

	maxManifest = 64 << 10
	maxPackage  = 512 << 20
)

// keys: the release signing keys by id (a new key gets a new id; old ones
// stay so that installed clients keep updating).
var keys = map[string]string{
	"hy2scale-desktop-1": "sKUPZ1oA42nqAI581yRbIXUGSDbjabYjnuN0k7/ex5w=",
}

// ExtraKey is one more trusted key "id:base64" and ExtraFeed the only
// address to fetch from (a template with {path}), for test builds
// (-ldflags -X). Release builds set neither; ExtraKey cannot replace a
// release key's id.
var ExtraKey, ExtraFeed string

var errInvalid = errors.New("invalid update manifest")

// File is one package of a release.
type File struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// Manifest is a release: its version and packages by platform
// ("windows-amd64", "darwin-arm64").
type Manifest struct {
	Name      string          `json:"name"`
	Version   string          `json:"version"`
	Tag       string          `json:"tag"`
	Published string          `json:"published"`
	Files     map[string]File `json:"files"`
}

// envelope is a manifest file: the manifest's exact bytes and their
// signature, together (two files could come from different caches).
type envelope struct {
	Key      string `json:"key"`
	Manifest string `json:"manifest"` // base64
	Sig      string `json:"sig"`      // base64 Ed25519 of domain + manifest
}

var (
	fileName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	tagName  = regexp.MustCompile(`^v[0-9][0-9A-Za-z.-]{0,63}$`)
)

func trusted(id string) ed25519.PublicKey {
	b64, ok := keys[id]
	if !ok {
		if extra, value, found := strings.Cut(ExtraKey, ":"); found && extra == id {
			b64 = value
		}
	}
	k, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(k) != ed25519.PublicKeySize {
		return nil
	}
	return ed25519.PublicKey(k)
}

// Open checks a manifest file's signature and contents.
func Open(b []byte) (*Manifest, error) {
	var e envelope
	if err := json.Unmarshal(b, &e); err != nil {
		return nil, errInvalid
	}
	k := trusted(e.Key)
	text, err1 := base64.StdEncoding.DecodeString(e.Manifest)
	sig, err2 := base64.StdEncoding.DecodeString(e.Sig)
	if k == nil || err1 != nil || err2 != nil || !ed25519.Verify(k, append([]byte(domain), text...), sig) {
		return nil, errInvalid
	}
	var m Manifest
	if err := json.Unmarshal(text, &m); err != nil {
		return nil, errInvalid
	}
	if _, _, ok := splitVersion(m.Version); !ok || m.Name != product || m.Tag != "v"+m.Version || !tagName.MatchString(m.Tag) {
		return nil, errInvalid
	}
	for _, f := range m.Files {
		sum, err := hex.DecodeString(f.SHA256)
		if err != nil || len(sum) != sha256.Size || f.Size <= 0 || f.Size > maxPackage || !fileName.MatchString(f.Name) {
			return nil, errInvalid
		}
	}
	return &m, nil
}

// matches reports whether the file at path is f.
func (f File) matches(path string) error {
	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(in, f.Size+1))
	if err != nil {
		return err
	}
	if n != f.Size || !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), f.SHA256) {
		return errors.New("the file is not the published one")
	}
	return nil
}

// rawURL is where a file of the branch Ref is fetched through a raw address
// of the public-services list (core/publist's templates, this repository).
func rawURL(address, path string) string {
	official := "https://raw.githubusercontent.com/" + Repo + "/" + Ref + "/" + path
	switch {
	case address == "origin":
		return official
	case strings.Contains(address, "{url}"):
		return strings.Replace(address, "{url}", official, 1)
	case strings.Contains(address, "{path}"):
		return strings.NewReplacer("{repo}", Repo, "{ref}", Ref, "{path}", path).Replace(address)
	}
	return ""
}

// packageURL is where a release's package is fetched through a release
// address.
func packageURL(address, tag, name string) string {
	path := Repo + "/releases/download/" + tag + "/" + name
	switch {
	case address == "origin":
		return "https://github.com/" + path
	case strings.Contains(address, "{url}"):
		return strings.Replace(address, "{url}", "https://github.com/"+path, 1)
	case strings.Contains(address, "{path}"):
		return strings.Replace(address, "{path}", path, 1)
	}
	return ""
}
