#!/usr/bin/env bash
# Prints "code=true" or "code=false" for a CI run.
# false only for a pull request whose changed files are all documentation:
# docs/, Tasks/, .claude/ and root-level *.md except README.md (README.md is
# copied into the backend image, *.md elsewhere, e.g. content/, can be data).
# Any doubt or error means "code=true" (full run).
# Usage: scope.sh EVENT_NAME BASE_SHA
set -euo pipefail

is_docs() {
  case "$1" in
    README.md) return 1 ;;
    docs/* | Tasks/* | .claude/*) return 0 ;;
    */*) return 1 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

detect() {
  local event="${1:-}" base="${2:-}" path found=0
  [[ "$event" == "pull_request" && -n "$base" ]] || { echo true; return; }
  # --no-renames: a rename is reported as delete + add, so the old path counts too.
  # -z: raw paths, no quoting of non-ASCII names. A git failure fails the substitution.
  local list
  list=$(git diff --name-only --no-renames -z "$base...HEAD" | tr '\0' '\n') || { echo true; return; }
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    found=1
    is_docs "$path" || { echo true; return; }
  done <<<"$list"
  ((found)) && echo false || echo true
}

result=$(detect "$@" 2>/dev/null) || result=true
[[ "$result" == "false" ]] || result=true
echo "code=$result"
