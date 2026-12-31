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

# What this branch changes is read against the commit of main it last took in, not against main's
# head: main moves while a pull request is open, and a file main gained since then is not a file
# this branch deletes (#1667, the steward 12-31: cneckar/yakcc#2886 failed here on five files
# cneckar/yakcc#2885 added a minute before).
base=$(git merge-base origin/main HEAD) || {
  echo "error: no common commit with origin/main" >&2
  exit 1
}

echo
echo "Diff vs origin/main:"
git diff --stat "$base"..HEAD | tail -1
echo

deleted_files=$(git diff --diff-filter=D --name-only "$base"..HEAD || true)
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
main_ceiling=$(ceiling_of "$base")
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
shave_files=$(git diff --name-only "$base"..HEAD | grep -E "$shave_paths" | grep -v -E '\.(test|props)\.ts$' || true)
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

# The readable key (#1667, the steward 12-26 22:40). A fetch serves a root's seeded readable text only
# when the key this build computes for it (readableKey in packages/duc/src/readable-version.ts) is
# the one in the pinned seed. The key is made from READABLE_VERSION, LIFTER_VERSION,
# GRAPH_FORMAT_VERSION, TypeScript's version, and per root the raw lowering and the closure, which
# bench/starter-pack/admitted.json records as each root's lock and graph roots (the locks job keeps it
# current, readable-version.test.ts keeps READABLE_VERSION current). When any of them differs from
# main's, the description has the line
#   Readable key changes
# and the pull request merges when it is green; whoever merges it opens the pin's pull request once
# starter-seed has published that commit's seed: from the merge until the pin, no pinned root's
# text is served.
readable_key_inputs() {
  git show "$1:packages/duc/src/readable-version.ts" 2>/dev/null | grep -o 'READABLE_VERSION = "[0-9a-f]*"' || true
  git show "$1:packages/duc/src/store.ts" 2>/dev/null | grep -o 'LIFTER_VERSION = [0-9]*' || true
  git show "$1:packages/duc/src/root.ts" 2>/dev/null | grep -o 'GRAPH_FORMAT_VERSION = [0-9]*' || true
  git show "$1:pnpm-lock.yaml" 2>/dev/null | grep -E -o '^  typescript@[0-9][^:]*' | sort -u || true
  git show "$1:bench/starter-pack/admitted.json" 2>/dev/null | grep -E '"(sha256|graphRoot)"' || true
}
if [ "$(readable_key_inputs "$base" | sha256sum)" != "$(readable_key_inputs HEAD | sha256sum)" ]; then
  key_line=$(printf '%s\n' "${PR_BODY:-}" | tr -d '\r' | grep -i -m1 -E '^[[:space:]]*readable key changes' || true)
  if [ -z "$key_line" ]; then
    echo "error: this change moves the readable key of the pinned roots:" >&2
    diff <(readable_key_inputs "$base") <(readable_key_inputs HEAD) | grep '^[<>]' | head -8 | sed 's/^/  /' >&2
    echo "The pull request's description says so on a line of its own:" >&2
    echo "  Readable key changes" >&2
    echo "It merges when green; the pin follows as soon as starter-seed publishes (#1667 12-31)." >&2
    exit 1
  fi
  echo "OK — the description says the readable key changes; the pin follows its merge."
fi
