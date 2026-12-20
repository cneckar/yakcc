#!/usr/bin/env bash
# Pre-PR branch-hygiene check.
#
# Detects the stale-rebase damage class that has repeatedly burned PR review
# time: a branch authored before sibling work landed, "rebased" onto current
# main with conflicts resolved by --ours for files outside the WI's scope,
# silently deletes other sisters' landed work.
#
# Run before opening any PR. See AGENTS.md "Before you open a PR".

set -euo pipefail

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "error: not in a git repository" >&2
  exit 1
fi

echo "Fetching origin/main..."
git fetch origin main >/dev/null 2>&1 || {
  echo "error: failed to fetch origin/main" >&2
  exit 1
}

echo
echo "Diff vs origin/main:"
git diff --stat origin/main..HEAD | tail -1
echo

deleted_files=$(git diff --diff-filter=D --name-only origin/main..HEAD || true)
if [ -n "$deleted_files" ]; then
  echo "WARNING — this branch DELETES the following files vs origin/main:"
  echo
  echo "$deleted_files" | sed 's/^/  /'
  echo
  # Deletions are accepted for one pull request at a time: its description has a line
  # "Intentional deletions: <why>" (pr-ci passes the description in PR_BODY; locally,
  # set PR_BODY yourself). Nothing committed can accept them for every later PR (#1664).
  reason=$(printf '%s\n' "${PR_BODY:-}" | tr -d '\r' | grep -i -m1 '^[[:space:]]*intentional deletions:' || true)
  if [ -n "$reason" ] && [ -n "$(printf '%s' "$reason" | sed 's/^[^:]*://' | tr -d '[:space:]')" ]; then
    echo "OK — the pull request's description accepts these deletions:"
    echo "  $(printf '%s' "$reason" | sed 's/^[[:space:]]*//')"
    echo "The reviewer should still confirm they are what the change is about."
    echo
  else
    echo "If any of these files are outside your change, your branch is in"
    echo "stale-rebase damage: cherry-pick your commits onto a fresh branch."
    echo
    echo "If the deletions are intentional, add a line to the pull request's"
    echo "description:"
    echo
    echo "  Intentional deletions: <why these files go>"
    echo
    echo "and push again (the check reads the description at the time of the run)."
    echo
    exit 1
  fi
fi

echo "OK — the deletion check passed."
echo
echo "Reminder: also confirm the diff stat matches your scope manifest's"
echo "expected size. A clean diff stat is necessary but not sufficient;"
echo "additions in files outside your scope are also a stale-rebase signal."

# The hand-written native runtime is frozen: its ceiling only falls (runtime-inventory.test.ts).
ceiling_of() {
  git show "$1:packages/duc/src/runtime-inventory.test.ts" 2>/dev/null |
    sed -n 's/^const CEILING = \([0-9_]*\);.*/\1/p' | tr -d '_' | head -1
}
main_ceiling=$(ceiling_of origin/main)
head_ceiling=$(ceiling_of HEAD)
if [ -n "$main_ceiling" ] && [ -n "$head_ceiling" ] && [ "$head_ceiling" -gt "$main_ceiling" ]; then
  echo "error: the native runtime's ceiling rose from $main_ceiling to $head_ceiling." >&2
  echo "       Nothing is added to packages/duc/runtime: shave it, or do it in the lowering." >&2
  exit 1
fi
