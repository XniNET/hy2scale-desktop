#!/bin/sh
# Packages built binaries into the distributable layout.
#   packaging/package.sh darwin BIN_DIR OUT_DIR VERSION   → OUT_DIR/hy2scale.app
#   packaging/package.sh windows BIN_DIR OUT_DIR VERSION  → OUT_DIR/hy2scale/ (exe, daemon, wintun.dll)
# BIN_DIR holds hy2scale and hy2scaled (with .exe on Windows) for one
# architecture; on Windows also wintun.dll (from wintun.net, signed by
# WireGuard LLC) for the same architecture.
set -eu
os=$1; bin=$2; out=$3; ver=$4
here=$(cd "$(dirname "$0")/.." && pwd)
case $os in
darwin)
	app=$out/hy2scale.app
	rm -rf "$app"
	mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
	cp "$bin/hy2scale" "$bin/hy2scaled" "$app/Contents/MacOS/"
	chmod 755 "$app/Contents/MacOS/hy2scale" "$app/Contents/MacOS/hy2scaled"
	cp "$here/cmd/hy2scale/icons/appicon.icns" "$app/Contents/Resources/appicon.icns"
	sed "s/@VERSION@/$ver/g" "$here/packaging/darwin/Info.plist" > "$app/Contents/Info.plist"
	;;
windows)
	dir=$out/hy2scale
	rm -rf "$dir"
	mkdir -p "$dir"
	cp "$bin/hy2scale.exe" "$bin/hy2scaled.exe" "$bin/wintun.dll" "$dir/"
	;;
*)
	echo "unknown os $os" >&2
	exit 2
	;;
esac
