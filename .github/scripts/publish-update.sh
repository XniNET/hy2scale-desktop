#!/usr/bin/env bash
# publish-update.sh DIR URL: puts DIR's channel files (update-manifest.sh) on
# the branch updates of the repository URL. A channel that has a newer version
# already keeps it (an old tag released again, a fix for an old version).
set -euo pipefail
DIR="$(cd "$1" && pwd)" URL="$2" BRANCH=updates
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if git ls-remote --exit-code --heads "$URL" "$BRANCH" > /dev/null; then
  git clone -q --depth 1 --branch "$BRANCH" "$URL" "$WORK"
else
  git init -q -b "$BRANCH" "$WORK"
  git -C "$WORK" remote add origin "$URL"
fi

version() { jq -r .manifest "$1" | base64 -d | jq -r .version; }
newer() { # A B: A is newer than B
  python3 - "$1" "$2" <<'EOF'
import sys
def key(v):
    core, _, pre = v.partition('-')
    fields = [(0, int(f), '') if f.isdigit() else (1, 0, f) for f in pre.split('.')] if pre else []
    return [int(n) for n in core.split('.')], not pre, fields
sys.exit(not key(sys.argv[1]) > key(sys.argv[2]))
EOF
}

NEW=
for f in "$DIR"/*.json; do
  name="$(basename "$f")"
  new="$(version "$f")"
  if [ -f "$WORK/$name" ] && old="$(version "$WORK/$name")" && ! newer "$new" "$old"; then
    echo "$name stays at $old"
    continue
  fi
  cp "$f" "$WORK/$name"
  NEW="$new"
  echo "$name: $new"
done
[ -n "$NEW" ] || exit 0
cd "$WORK"
git add -- *.json
git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit -q -m "$NEW"
git push -q origin "HEAD:refs/heads/$BRANCH"
