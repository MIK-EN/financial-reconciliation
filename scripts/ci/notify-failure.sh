#!/usr/bin/env bash
#
# Keep one open "ci-failure" issue per failing workflow, via the gh CLI.
# Input (env): WORKFLOW_NAME, CONCLUSION, HEAD_SHA, RUN_URL; gh needs GH_TOKEN
# and GH_REPO. Nothing else (no logs, no secrets) goes into issue text.
#   failure -> comment on the open issue of this workflow, or open a new one
#   success -> close the open issue of this workflow, if any
#   other   -> nothing
#
set -euo pipefail

: "${WORKFLOW_NAME:?}" "${CONCLUSION:?}" "${HEAD_SHA:?}" "${RUN_URL:?}"
LABEL=ci-failure
PREFIX="$WORKFLOW_NAME failed on "
TITLE="$PREFIX$HEAD_SHA"

# Number of the open issue of this workflow (empty if none). A failing gh
# call must fail the script, so the output goes through a variable.
find_open() {
  local listing number title
  listing=$(gh issue list --state open --label "$LABEL" --limit 100 \
    --json number,title --jq '.[] | "\(.number)\t\(.title)"') || return 1
  while IFS=$'\t' read -r number title; do
    case "$title" in
      "$PREFIX"*) echo "$number"; return 0 ;;
    esac
  done <<<"$listing"
}

existing=$(find_open) || { echo "notify-failure: cannot list issues" >&2; exit 1; }

case "$CONCLUSION" in
  failure)
    body="Workflow \`$WORKFLOW_NAME\` finished with conclusion \`$CONCLUSION\`.

- Commit: \`$HEAD_SHA\`
- Run: $RUN_URL"
    if [ -n "$existing" ]; then
      # One comment per run: skip if this run URL is already in the issue.
      seen=$(gh issue view "$existing" --json body,comments \
        --jq '[.body] + [.comments[].body] | join("\n")') || exit 1
      if [[ "$seen" != *"$RUN_URL"* ]]; then
        gh issue comment "$existing" --body "$body"
      fi
    else
      gh label create "$LABEL" --color B60205 --description "Failed CI or deploy run" || true
      gh issue create --title "$TITLE" --label "$LABEL" --body "$body"
    fi
    ;;
  success)
    if [ -n "$existing" ]; then
      gh issue close "$existing" --comment "Fixed: $WORKFLOW_NAME succeeded on $HEAD_SHA ($RUN_URL)."
    fi
    ;;
  *)
    echo "notify-failure: conclusion '$CONCLUSION' ignored"
    ;;
esac
