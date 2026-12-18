#!/usr/bin/env bash
# Устанавливает закреплённые shellcheck и actionlint в ~/.local/bin с проверкой sha256.
# URL и контрольные суммы приходят из окружения (см. job ci-lint в ci.yml).
set -euo pipefail

: "${SHELLCHECK_URL:?}" "${SHELLCHECK_SHA256:?}" "${ACTIONLINT_URL:?}" "${ACTIONLINT_SHA256:?}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
bin="${HOME}/.local/bin"
mkdir -p "$bin"

fetch() { # url sha256 file
  curl --fail --silent --show-error --location --output "$work/$3" "$1"
  echo "$2  $work/$3" | sha256sum --check --status || { echo "sha256 mismatch for $3" >&2; exit 1; }
}

fetch "$SHELLCHECK_URL" "$SHELLCHECK_SHA256" shellcheck.tar.xz
tar -xJf "$work/shellcheck.tar.xz" -C "$work" --strip-components=1 --wildcards '*/shellcheck'
install -m 0755 "$work/shellcheck" "$bin/shellcheck"

fetch "$ACTIONLINT_URL" "$ACTIONLINT_SHA256" actionlint.tar.gz
tar -xzf "$work/actionlint.tar.gz" -C "$work" actionlint
install -m 0755 "$work/actionlint" "$bin/actionlint"

if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$bin" >> "$GITHUB_PATH"
fi
