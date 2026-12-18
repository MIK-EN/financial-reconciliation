#!/usr/bin/env bash
# Soft checks of AGENTS.md rules for a pull request. Prints ::warning:: lines
# and always exits 0: it must never turn a PR red.
#
# Modes (data on stdin, so they can be tested without git):
#   size      git numstat lines "added<TAB>deleted<TAB>path"
#   files     lines "line_count<TAB>path"
#   messages  commit messages as text
#   run BASE  collect data from git for BASE...HEAD and run all modes
set -euo pipefail

MAX_PR_LINES=600
MAX_SOURCE_LINES=300
MAX_TEST_LINES=400
# Files that already exceed the limit (debt listed in AGENTS.md).
DEBT_RE='(^|/)(styles\.css|App\.tsx|Cabinet\.tsx|Landing\.tsx)$|(^|/)reader-[^/]*\.spec\.ts$'
SOURCE_RE='\.(py|ts|tsx|js|jsx|css|sh)$'
TEST_RE='(^tests/|(^|/)e2e/|\.(spec|test)\.[a-z]+$)'
IGNORED_SIZE_RE='(^|/)(uv\.lock|package-lock\.json)$|^docs/screenshots/'
FORBIDDEN_RE='co-authored-by|codex|openai|claude'

check_size() {
  local total=0 added deleted path
  while IFS=$'\t' read -r added deleted path; do
    [[ "$added" =~ ^[0-9]+$ && "$deleted" =~ ^[0-9]+$ ]] || continue
    if [[ "$path" =~ $IGNORED_SIZE_RE ]]; then continue; fi
    total=$((total + added + deleted))
  done
  if ((total > MAX_PR_LINES)); then
    echo "::warning title=PR size::PR changes $total lines (limit $MAX_PR_LINES, lock files and screenshots excluded). Split it or explain in the description."
  fi
}

check_files() {
  local lines path limit
  while IFS=$'\t' read -r lines path; do
    [[ "$lines" =~ ^[0-9]+$ ]] || continue
    [[ "$path" =~ $SOURCE_RE ]] || continue
    if [[ "$path" =~ $DEBT_RE ]]; then continue; fi
    limit=$MAX_SOURCE_LINES
    if [[ "$path" =~ $TEST_RE ]]; then limit=$MAX_TEST_LINES; fi
    if ((lines > limit)); then
      echo "::warning title=File size::$path has $lines lines (limit $limit). Move new logic to a separate module."
    fi
  done
}

check_messages() {
  # Paths like ".claude/agents" are not an assistant name.
  if sed 's#\.claude/##g' | grep -iE "$FORBIDDEN_RE" > /dev/null; then
    echo "::warning title=Commit messages::Commit messages contain Co-authored-by or an AI assistant name, which AGENTS.md forbids."
  fi
}

run_all() {
  local base="$1" numstat names log path
  if ! numstat=$(git diff --numstat --no-renames "$base...HEAD") \
    || ! names=$(git -c core.quotePath=false diff --name-only --no-renames --diff-filter=AM "$base...HEAD") \
    || ! log=$(git log --format=%B "$base..HEAD"); then
    echo "::notice::pr-hygiene could not read git history; checks skipped"
    return 0
  fi
  check_size <<<"$numstat"
  while IFS= read -r path; do
    [[ -n "$path" && -f "$path" ]] || continue
    printf '%s\t%s\n' "$(wc -l <"$path" | tr -d ' ')" "$path"
  done <<<"$names" | check_files
  check_messages <<<"$log"
}

main() {
  case "${1:-}" in
    size) check_size ;;
    files) check_files ;;
    messages) check_messages ;;
    run) run_all "${2:?base ref required}" ;;
    *) echo "usage: pr-hygiene.sh size|files|messages|run BASE" >&2 ;;
  esac
}

# Soft check: any internal failure must not fail the PR.
main "$@" || echo "::notice::pr-hygiene finished with an internal error; checks skipped"
exit 0
