#!/usr/bin/env bash
#
# Post-deploy smoke: smoke.sh <base-url>
# Checks "/" (200 and the SPA root) and /api/v1/health (200 and status ok),
# retrying the whole check to ride out a restart. Response bodies are never
# printed. Env: SMOKE_ATTEMPTS (default 5), SMOKE_SLEEP seconds (default 10).
#
set -euo pipefail

BASE=${1:-}
if [ -z "$BASE" ]; then
  echo "usage: smoke.sh <base-url>" >&2
  exit 2
fi
BASE=${BASE%/}
ATTEMPTS=${SMOKE_ATTEMPTS:-5}
PAUSE=${SMOKE_SLEEP:-10}

BODY=$(mktemp)
trap 'rm -f "$BODY"' EXIT

# get PATH -> prints the HTTP status; the body lands in $BODY.
get() {
  curl -sS --connect-timeout 5 --max-time 15 -o "$BODY" -w '%{http_code}' "$BASE$1"
}

# check_once -> prints the reason on stdout and returns 1 if something is wrong.
check_once() {
  local code
  code=$(get /) || { echo "/: request failed"; return 1; }
  [ "$code" = 200 ] || { echo "/: expected 200, got $code"; return 1; }
  grep -q 'id="root"' "$BODY" || { echo '/: no id="root" in the page'; return 1; }

  code=$(get /api/v1/health) || { echo "/api/v1/health: request failed"; return 1; }
  [ "$code" = 200 ] || { echo "/api/v1/health: expected 200, got $code"; return 1; }
  grep -q '"status":"ok"' "$BODY" || { echo "/api/v1/health: unexpected body"; return 1; }
}

attempt=1
while true; do
  if reason=$(check_once 2>&1); then
    echo "smoke: OK ($BASE)"
    exit 0
  fi
  echo "smoke: attempt $attempt/$ATTEMPTS failed: $reason" >&2
  if [ "$attempt" -ge "$ATTEMPTS" ]; then
    echo "::error::smoke failed for $BASE: $reason" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep "$PAUSE"
done
