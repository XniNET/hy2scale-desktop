#!/bin/sh
# Generates the Windows resources of hy2scale.exe (icon and manifest) as
# cmd/hy2scale/rsrc_windows_{amd64,arm64}.syso; run before building the
# Windows app. Uses go-winres outside this module's requirements.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here/cmd/hy2scale"
GOFLAGS=-mod=mod go run github.com/tc-hib/go-winres@v0.3.3 make \
	--in winres/winres.json --out rsrc --arch amd64,arm64
