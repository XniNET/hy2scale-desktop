//go:build darwin

package daemoncmd

import (
	"github.com/xninet/hy2scale-desktop/internal/selfupdate"
	"github.com/xninet/hy2scale-desktop/internal/product"
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"

	"github.com/xninet/hy2scale-desktop/internal/update"
)

// replaceApp puts the app $1 in the place of $2; a failure leaves the old
// one there.
const replaceApp = `set -e
dir=$(dirname "$2")
new="$dir/.hy2scale-new.app" old="$dir/.hy2scale-old.app"
rm -rf "$new" "$old"
/usr/bin/ditto "$1" "$new" || { rm -rf "$new"; exit 1; }
mv "$2" "$old"
mv "$new" "$2" || { mv "$old" "$2"; exit 1; }
rm -rf "$old"`

// applyUpdate installs the update the daemon downloaded: the app at bundle
// and the service. The package is checked again, signature included, as it
// is about to run as root.
func applyUpdate(bundle string, operators []string) error {
	if os.Geteuid() != 0 {
		return errors.New("apply-update needs root")
	}
	uid, err := ownApp(bundle)
	if err != nil {
		return err
	}
	_, image, err := update.Ready(filepath.Join(installDir, selfupdate.DirName), product.Version)
	if err != nil {
		return err
	}
	mount, err := os.MkdirTemp("", "hy2scale-update-")
	if err != nil {
		return err
	}
	defer os.Remove(mount)
	if err := os.Chmod(mount, 0o755); err != nil { // read as the app's owner too
		return err
	}
	if out, err := exec.Command("/usr/bin/hdiutil", "attach", image, "-nobrowse", "-readonly", "-noautoopen", "-owners", "off",
		"-mountpoint", mount).CombinedOutput(); err != nil {
		return fmt.Errorf("open the disk image: %v: %s", err, bytes.TrimSpace(out))
	}
	defer exec.Command("/usr/bin/hdiutil", "detach", mount, "-force").Run()
	app := filepath.Join(mount, "hy2scale.app")
	// as the app's owner: a folder of theirs could lead root elsewhere
	replace := exec.Command("/bin/sh", "-c", replaceApp, "sh", app, bundle)
	if uid != 0 {
		if replace.SysProcAttr, err = as(uid); err != nil {
			return err
		}
	}
	if out, err := replace.CombinedOutput(); err != nil {
		return fmt.Errorf("replace the app: %v: %s", err, bytes.TrimSpace(out))
	}
	// the service, by the new version's own installer (from the image: the
	// app's folder is the user's)
	args := []string{"install"}
	for _, id := range operators {
		args = append(args, "-operator", id)
	}
	if out, err := exec.Command(filepath.Join(app, "Contents", "MacOS", "hy2scaled"), args...).CombinedOutput(); err != nil {
		return fmt.Errorf("install the service: %v: %s", err, bytes.TrimSpace(out))
	}
	return nil
}

// ownApp checks that bundle is this app and returns its owner.
func ownApp(bundle string) (uid uint32, err error) {
	if !filepath.IsAbs(bundle) || filepath.Clean(bundle) != bundle || filepath.Ext(bundle) != ".app" {
		return 0, fmt.Errorf("not an app: %s", bundle)
	}
	info, err := os.Lstat(bundle)
	if err != nil {
		return 0, err
	}
	plist, err := os.ReadFile(filepath.Join(bundle, "Contents", "Info.plist"))
	if err != nil {
		return 0, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || !bytes.Contains(plist, []byte("<string>io.xninet.hy2scale</string>")) {
		return 0, fmt.Errorf("not this app: %s", bundle)
	}
	return stat.Uid, nil
}

// as runs a command as the account uid, with its groups (an administrator's
// may write to /Applications).
func as(uid uint32) (*syscall.SysProcAttr, error) {
	u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10))
	if err != nil {
		return nil, err
	}
	gid, err := strconv.ParseUint(u.Gid, 10, 32)
	if err != nil {
		return nil, err
	}
	c := &syscall.Credential{Uid: uid, Gid: uint32(gid)}
	ids, err := u.GroupIds()
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		// setgroups takes 16 on macOS
		if g, err := strconv.ParseUint(id, 10, 32); err == nil && (len(c.Groups) < 15 || g == 80) {
			c.Groups = append(c.Groups, uint32(g))
		}
	}
	return &syscall.SysProcAttr{Credential: c}, nil
}
