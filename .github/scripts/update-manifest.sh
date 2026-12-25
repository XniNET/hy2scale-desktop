#!/usr/bin/env bash
# update-manifest.sh VERSION DIR OUT: the signed manifest of a release, which
# installed clients read to update themselves (internal/update). DIR holds the
# release's packages. OUT gets pre.json and, for a release that is no
# pre-release, stable.json.
#
# UPDATE_SIGNING_KEY (PEM, Ed25519) signs; it must be the key KEY_ID, which the
# clients carry.
set -euo pipefail
VERSION="$1" DIR="$2" OUT="$3"
KEY_ID="${UPDATE_KEY_ID:-hy2scale-desktop-1}"
PUBLIC_KEY="${UPDATE_PUBLIC_KEY:-sKUPZ1oA42nqAI581yRbIXUGSDbjabYjnuN0k7/ex5w=}"

if [ -z "${UPDATE_SIGNING_KEY:-}" ]; then
  echo "::error::UPDATE_SIGNING_KEY is not set"
  exit 1
fi
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
printf '%s\n' "$UPDATE_SIGNING_KEY" > "$TMP/key"
if [ "$(openssl pkey -in "$TMP/key" -pubout -outform DER | tail -c 32 | base64 -w0)" != "$PUBLIC_KEY" ]; then
  echo "::error::UPDATE_SIGNING_KEY is not the key $KEY_ID"
  exit 1
fi

FILES='{}'
add() { # PLATFORM NAME
  local f="$DIR/$2"
  FILES="$(jq -c --arg p "$1" --arg n "$2" --argjson s "$(stat -c %s "$f")" --arg h "$(sha256sum "$f" | cut -d' ' -f1)" \
    '.[$p]={name:$n,size:$s,sha256:$h}' <<< "$FILES")"
}
add windows-amd64 "hy2scale-$VERSION-windows-amd64-portable.exe"
add darwin-amd64 "hy2scale-$VERSION-macos-amd64.dmg"
add darwin-arm64 "hy2scale-$VERSION-macos-arm64.dmg"

jq -cnj --arg v "$VERSION" --arg d "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson f "$FILES" \
  '{name:"hy2scale-desktop",version:$v,tag:("v"+$v),published:$d,files:$f}' > "$TMP/manifest"
{ printf 'hy2scale-desktop/update/v1\n'; cat "$TMP/manifest"; } > "$TMP/message"
openssl pkeyutl -sign -inkey "$TMP/key" -rawin -in "$TMP/message" -out "$TMP/sig"

mkdir -p "$OUT"
umask 022
jq -cn --arg k "$KEY_ID" --arg m "$(base64 -w0 "$TMP/manifest")" --arg s "$(base64 -w0 "$TMP/sig")" \
  '{key:$k,manifest:$m,sig:$s}' > "$OUT/pre.json"
case "$VERSION" in
  *-*) ;;
  *) cp "$OUT/pre.json" "$OUT/stable.json" ;;
esac
cat "$TMP/manifest"
echo
