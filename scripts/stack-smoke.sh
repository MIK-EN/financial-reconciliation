#!/usr/bin/env bash
#
# Build and start the production compose stack with throwaway values, then
# probe it through the proxy. Used by CI (job "stack"); runnable locally.
# Needs docker, curl and python3. Touches only its own compose project.
#
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Exported variables beat --env-file in compose: never let the caller's shell
# redirect the smoke to its own images or port.
unset BACKEND_IMAGE PROXY_IMAGE HTTP_PORT POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD EXPECTED_ORIGIN
unset REDIS_PASSWORD EMAIL_AUTH_ENABLED SMTP_HOST SMTP_PORT SMTP_TLS SMTP_USER SMTP_PASSWORD
unset MAIL_FROM MAIL_DAILY_CAP PUBLIC_BASE_URL AUTH_PEPPER OUTBOX_KEY

PROJECT="efd-smoke-$$"
WORKDIR=$(mktemp -d)
ENV_FILE="$WORKDIR/smoke.env"
umask 077

# A free loopback port, so the smoke never collides with another stack.
HTTP_PORT=$(python3 -c 'import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])')

# Throwaway values for a stack that lives for a few minutes; not secrets.
{
  echo "POSTGRES_DB=smoke"
  echo "POSTGRES_USER=smoke"
  echo "POSTGRES_PASSWORD=$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
  echo "REDIS_PASSWORD=$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
  echo "EXPECTED_ORIGIN=http://127.0.0.1:$HTTP_PORT"
  echo "HTTP_PORT=$HTTP_PORT"
  echo "BACKEND_IMAGE=efd-smoke-backend:$$"
  echo "PROXY_IMAGE=efd-smoke-proxy:$$"
} >"$ENV_FILE"

dc() {
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f deploy/compose.production.yaml "$@"
}

cleanup() {
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "efd-smoke-backend:$$" "efd-smoke-proxy:$$" >/dev/null 2>&1 || true
  rm -rf "$WORKDIR"
}

on_exit() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    echo "stack-smoke: FAILED (exit $status); compose state follows" >&2
    dc ps -a >&2 || true
    dc logs --no-color --tail 200 >&2 || true
  fi
  cleanup
  exit "$status"
}
trap on_exit EXIT

fail() {
  echo "stack-smoke: $*" >&2
  exit 1
}

BASE="http://127.0.0.1:$HTTP_PORT"

# fetch PATH -> prints "<status>" on the first line, body after it.
fetch() {
  curl -sS --max-time 10 -o "$WORKDIR/body" -w '%{http_code}' "$BASE$1"
}

expect_status() {
  local path=$1 want=$2 got
  got=$(fetch "$path") || fail "$path: request failed"
  [ "$got" = "$want" ] || fail "$path: expected $want, got $got"
}

echo "stack-smoke: building images"
dc build
dc up -d postgres --wait
dc run --rm migrate
dc run --rm import-content
dc up -d --wait

expect_status /nginx-health 200

dc exec -T backend python - <<'PY' || fail "backend cannot reach redis"
from english_for_developers.redis_client import redis_client
from english_for_developers.settings import Settings

assert redis_client(Settings.from_env().redis_url).ping()
PY

# Same checks as the post-deploy smoke: "/" and /api/v1/health.
SMOKE_ATTEMPTS=1 bash scripts/smoke.sh "$BASE" || fail "post-deploy smoke checks failed"

expect_status / 200
asset=$(grep -oE '/assets/[A-Za-z0-9._-]+\.js' "$WORKDIR/body" | head -n 1 || true)
[ -n "$asset" ] || fail "/: no /assets/*.js reference in index.html"

expect_status "$asset" 200

# The CSP blocks fonts inlined as data: URLs, so the build must not inline any.
expect_status / 200
style=$(grep -oE '/assets/[A-Za-z0-9._-]+\.css' "$WORKDIR/body" | head -n 1 || true)
[ -n "$style" ] || fail "/: no /assets/*.css reference in index.html"
expect_status "$style" 200
if grep -q 'data:font' "$WORKDIR/body"; then fail "$style: a font is inlined, the CSP blocks it"; fi

# An import through nginx, the API, Redis and the worker. A loopback address is
# refused by the worker itself, so the check needs no network.
echo "stack-smoke: import by link"
job=$(curl -sS --max-time 10 -H 'Content-Type: application/json' \
  -d '{"url":"http://127.0.0.1/"}' "$BASE/api/v1/reader/imports" |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["id"])') || fail "import: not accepted"
outcome=""
for _ in $(seq 30); do
  outcome=$(curl -sS --max-time 10 "$BASE/api/v1/reader/imports/$job")
  [[ $outcome == *'"failed"'* ]] && break
  sleep 1
done
[[ $outcome == *'"invalid_url"'* ]] || fail "import: the worker did not answer: $outcome"

# Flag off, no SMTP: an email account made before a rollback still signs in and
# resets its password, cleanup reports, and the limits answer 429.
echo "stack-smoke: email auth with the flag off"
dc exec -T backend python - <scripts/ci/seed_email_account.py
python3 scripts/ci/email_rollback_smoke.py "$BASE" || fail "email rollback checks failed"
report=$(dc run --rm cleanup) || fail "cleanup failed"
grep -q 'letters=0 events=0' <<<"$report" || fail "cleanup: new counters are missing"
echo "stack-smoke: OK"
