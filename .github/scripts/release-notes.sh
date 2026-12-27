#!/usr/bin/env bash
# release-notes.sh PREV_REF TAG_REF VERSION OUTDIR
#
# What changed in PREV_REF..TAG_REF (from its first commit when PREV_REF is
# empty), written by the newest "luna" model the OpenAI-compatible API at
# RELEASE_AI_BASE_URL lists (key: RELEASE_AI_KEY):
#   OUTDIR/highlights.md          Markdown points for the release page
#   OUTDIR/releases.generated.json  {"VERSION": [{kind, text: {en, zh, ko}}]}
#                                 for the app's welcome page
#
# Never fails the release: when the API is not configured or anything goes
# wrong, highlights.md is empty, the JSON is {} and the script exits 0.
set -u

OUT="$4"
mkdir -p "$OUT"
: > "$OUT/highlights.md"
echo '{}' > "$OUT/releases.generated.json"
warn() { echo "::warning::release notes: $*"; exit 0; }

[ -n "${RELEASE_AI_KEY:-}" ] && [ -n "${RELEASE_AI_BASE_URL:-}" ] || { echo "release notes: not configured"; exit 0; }
BASE="${RELEASE_AI_BASE_URL%/}"
# The API's address stays private (the log of a public repository is
# public): nothing here prints it, curl runs without its own messages, and
# what is derived from the secrets (which the runner masks as they are) is
# masked as well: the address without its last slash and its host.
HOST="$(printf '%s' "$BASE" | sed -E 's#^[A-Za-z]+://##; s#[/:?].*$##')"
mask() { printf '::%s-%s::%s\n' add mask "$1"; } # the runner's add-mask command
mask "$BASE"
[ -z "$HOST" ] || mask "$HOST"

RANGE="$2"
[ -n "$1" ] && RANGE="$1..$2"
LOG="$(git log "$RANGE" --no-merges --format='- %s%n%b' | grep -v '^[[:space:]]*$' | head -c 60000)"
[ -n "$LOG" ] || { echo "release notes: no commits"; exit 0; }

# on failure only curl's exit code and the HTTP status are told
MODELS="$(curl -s --max-time 30 -w '\n%{http_code}' -H "Authorization: Bearer ${RELEASE_AI_KEY}" "${BASE}/models")"
RC=$?
CODE="$(printf '%s' "$MODELS" | tail -n1)"
MODELS="$(printf '%s' "$MODELS" | sed '$d')"
[ "$RC" -eq 0 ] && [ "$CODE" = 200 ] || warn "could not list the models (curl exit ${RC}, HTTP ${CODE:-none})"
IDS="$(printf '%s' "$MODELS" | jq -r '.data[].id' 2>/dev/null)"
MODEL="$(printf '%s\n' "$IDS" | grep -i 'luna$' | sort -V | tail -n1)"
[ -n "$MODEL" ] || MODEL="$(printf '%s\n' "$IDS" | grep -i 'luna' | sort -V | tail -n1)"
[ -n "$MODEL" ] || warn "no luna model listed"

SYSTEM='You write the release notes of hy2scale desktop, the Windows and macOS client of hy2scale (a Hysteria 2 mesh relay network): it signs in to hy2scale nodes and sends traffic through them by mode and rules.
The input is the commit messages of the release.
Answer with one JSON object only: {"notes": [{"kind": "new" or "fix", "en": "...", "zh": "...", "ko": "..."}]}
- 3 to 8 notes for the people who use the app: new features, changes in behaviour, notable fixes. "new" for a feature or a change in how something works, "fix" for a problem fixed.
- Use only what the commit messages state. Do not infer causes, settings, environments or scenarios they do not describe; keep their meaning exact. When a message is unclear, leave it out.
- When more changes qualify than fit, keep new features first, then the fixes most users would notice.
- One change per note, one short sentence of at most 20 words, the same sentence in English (en), Simplified Chinese (zh) and Korean (ko).
- Leave out releases, version numbers, documentation, tests, CI, and refactoring with no visible effect. Changes to the release workflow or to the release notes and how they are written (summaries, mentions, masking, dry runs) are never notes, even when they are the only changes. A change in what users download (a new package format, a new file name) is a note. So is a change in how the app itself finds, downloads or installs its updates.
- Add nothing a commit message does not say: no plans, no comparisons, no reasons of your own. When no change qualifies, answer {"notes": []}.
- Plain, factual wording: no marketing, no emojis, no commit hashes, no file, function or type names. Do not single out a region or country.'

BODY="$(jq -n --arg m "$MODEL" --arg s "$SYSTEM" --arg u "$LOG" \
  '{model: $m, messages: [{role: "system", content: $s}, {role: "user", content: $u}]}')"
RESP="$(curl -s --max-time 300 -w '\n%{http_code}' -H "Authorization: Bearer ${RELEASE_AI_KEY}" \
  -H 'Content-Type: application/json' -d "$BODY" "${BASE}/chat/completions")"
RC=$?
CODE="$(printf '%s' "$RESP" | tail -n1)"
RESP="$(printf '%s' "$RESP" | sed '$d')"
[ "$RC" -eq 0 ] && [ "$CODE" = 200 ] || warn "the request to ${MODEL} failed (curl exit ${RC}, HTTP ${CODE:-none})"

# the JSON object of the answer (a fenced block is unwrapped)
CONTENT="$(printf '%s\n' "$RESP" | jq -r '.choices[0].message.content // empty' 2>/dev/null \
  | sed -e '/^```/d')"
NOTES="$(printf '%s' "$CONTENT" | jq -c '[.notes[]
  | select((.kind == "new" or .kind == "fix") and (.en|type) == "string" and (.zh|type) == "string" and (.ko|type) == "string"
           and (.en|length) > 0 and (.zh|length) > 0 and (.ko|length) > 0)
  | {kind, text: {en, zh, ko}}][:10]' 2>/dev/null)" || warn "${MODEL} gave no usable notes"
[ -n "$NOTES" ] && [ "$NOTES" != "[]" ] || warn "${MODEL} gave no usable notes"

jq -n --arg v "$3" --argjson n "$NOTES" '{($v): $n}' > "$OUT/releases.generated.json"
printf '%s' "$NOTES" | jq -r '.[] | "- " + (if .kind == "fix" then "Fixed: " else "" end) + .text.en' > "$OUT/highlights.md"
echo "release notes: $(jq length <<< "$NOTES") notes from ${MODEL}"
