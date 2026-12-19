#!/bin/sh
# Builds the macOS disk image: hy2scale.app on the left, a link to
# /Applications on the right, an arrow between them in the background.
# Runs on macOS with create-dmg (github.com/create-dmg/create-dmg), which has
# Finder lay the window out itself: a layout written without Finder (as
# dmgbuild does) loses its background on newer Finders (macOS 26).
#   packaging/darwin/dmg/dmg.sh PATH/hy2scale.app OUT.dmg
set -eu
app=$1; out=$2
here=$(cd "$(dirname "$0")" && pwd)
createdmg=${CREATE_DMG:-create-dmg}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src"
cp -R "$app" "$work/src/"
# Seal the whole bundle with an ad-hoc signature: the Go linker signs only
# each executable, and on Apple silicon a downloaded bundle without a seal
# is reported as damaged. Sealed, it is an app of an unidentified
# developer, which Privacy & Security lets the user open. (A Developer ID
# signature and notarization would remove the prompt.)
bundle="$work/src/$(basename "$app")"
codesign --force --deep --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
# one picture for both densities (the @2x one on Retina screens)
tiffutil -cathidpicheck "$here/background.png" "$here/background@2x.png" -out "$work/background.tiff" >/dev/null
rm -f "$out"
"$createdmg" \
	--volname "${VOLNAME:-hy2scale}" \
	--background "$work/background.tiff" \
	--window-pos 200 140 \
	--window-size 660 400 \
	--icon-size 112 \
	--text-size 13 \
	--icon "$(basename "$app")" 165 190 \
	--hide-extension "$(basename "$app")" \
	--app-drop-link 495 190 \
	--hdiutil-retries 10 \
	--no-internet-enable \
	"$out" "$work/src"
