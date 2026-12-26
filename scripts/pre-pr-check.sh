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

# A change to what the shave produces is claimed in the pull request's description (the steward,
# #1667 12-26 06:40; DEC-VERIFY-CI-GATE-001 rule 2): when the diff touches the lift, the shave,
# canonical form or a contract's content, the description has a line
#   Shave output changes: <which kind: contract, parent, graph>
# or
#   Shave output does not change
# The nightly's rule 2 counts the roots that keep their source text under a new identity, and each
# is claimed by a pull request with the first line.
shave_paths='^packages/shave/src/|^packages/duc/src/(lift|by-meaning|canonical|heap-labels|leaves|base-set|source-names|infer-types)\.ts$|^packages/contracts/src/(spec-yak|canonicalize|canonical-ast|contract-id|merkle)\.ts$'
shave_files=$(git diff --name-only origin/main..HEAD | grep -E "$shave_paths" | grep -v -E '\.(test|props)\.ts$' || true)
if [ -n "$shave_files" ]; then
  claim=$(printf '%s\n' "${PR_BODY:-}" | tr -d '\r' |
    grep -i -m1 -E '^[[:space:]]*shave output (does not change|changes[[:space:]]*[:(–—-][[:space:]]*[^[:space:]])' || true)
  if [ -z "$claim" ]; then
    echo "error: this change touches the lift, the shave, canonical form or a contract's content:" >&2
    echo "$shave_files" | sed 's/^/  /' >&2
    echo "The pull request's description says, on a line of its own, one of:" >&2
    echo "  Shave output changes: <which kind: contract, parent, graph>" >&2
    echo "  Shave output does not change" >&2
    echo "(DEC-VERIFY-CI-GATE-001; the check reads the description at the time of the run.)" >&2
    exit 1
  fi
  echo "OK — the description claims the shave's output: $(printf '%s' "$claim" | sed 's/^[[:space:]]*//')"
fi
