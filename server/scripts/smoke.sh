#!/usr/bin/env bash
# End-to-end smoke test against a running `wrangler dev`:
# registers a device, speaks a clip with macOS `say`, posts it to /api/rewind and prints the card + timings.
# Usage: scripts/smoke.sh ["text to speak"]      env: SERVER_URL (default http://localhost:8787), SAY_VOICE (default Samantha)
set -euo pipefail

SERVER_URL="${SERVER_URL:-http://localhost:8787}"
DEFAULT_TEXT="Okay, so we will do the pricing review on Thursday at three p m. I will send you the updated deck by Wednesday, and can you email Mina the notes from today?"
TEXT="${1:-$DEFAULT_TEXT}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

command -v say >/dev/null && command -v ffmpeg >/dev/null && command -v jq >/dev/null || {
  echo "needs macOS say, ffmpeg and jq" >&2
  exit 1
}

echo "== health"
curl -fsS "$SERVER_URL/health" | jq -c .

echo "== register"
REG="$(curl -fsS -X POST "$SERVER_URL/api/device/register")"
TOKEN="$(jq -r .deviceToken <<<"$REG")"
jq -c '{deviceId, pairCode, botUsername, deepLink}' <<<"$REG"

echo "== state"
curl -fsS "$SERVER_URL/api/state" -H "Authorization: Bearer $TOKEN" | jq -c '{paired, pairCode, google, notion, meeting, inbox, job}'

echo "== synthesize clip (16 kHz s16le mono)"
say -v "${SAY_VOICE:-Samantha}" -o "$TMP/clip.aiff" "$TEXT"
ffmpeg -loglevel error -y -i "$TMP/clip.aiff" -f s16le -acodec pcm_s16le -ar 16000 -ac 1 "$TMP/clip.raw"
echo "$(wc -c <"$TMP/clip.raw" | tr -d ' ') bytes"

echo "== rewind"
NOW="$(date +%Y-%m-%dT%H:%M:%S%z | sed -E 's/([+-][0-9]{2})([0-9]{2})$/\1:\2/')"
TZ_NAME="$(readlink /etc/localtime 2>/dev/null | sed 's|.*/zoneinfo/||' || true)"
OUT="$(curl -fsS -X POST "$SERVER_URL/api/rewind" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/octet-stream" \
  -H "X-Rewind-Now: $NOW" -H "X-Rewind-Tz: ${TZ_NAME:-UTC}" \
  --data-binary "@$TMP/clip.raw")"
jq '{transcript, timings, message, card}' <<<"$OUT"

CARD="$(jq -r '.card.id // empty' <<<"$OUT")"
[ -n "$CARD" ] || { echo "no card returned" >&2; exit 1; }

echo "== edit (text correction)"
curl -fsS -X POST "$SERVER_URL/api/card/$CARD/edit" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "X-Rewind-Now: $NOW" -H "X-Rewind-Tz: ${TZ_NAME:-UTC}" \
  -d '{"text":"make it Friday instead"}' | jq -c '{heard, lines: [.card.items[] | {id, kind, line}]}'

echo "== execute, then undo while queued"
curl -fsS -X POST "$SERVER_URL/api/card/$CARD/execute" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{}' | jq -c .job
curl -fsS -X POST "$SERVER_URL/api/card/$CARD/undo" -H "Authorization: Bearer $TOKEN" | jq -c .job

echo "== execute again and wait for the 10 s commit"
curl -fsS -X POST "$SERVER_URL/api/card/$CARD/execute" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{}' | jq -c .job
sleep 12
curl -fsS "$SERVER_URL/api/state" -H "Authorization: Bearer $TOKEN" | jq -c .job
