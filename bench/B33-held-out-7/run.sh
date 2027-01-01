#!/usr/bin/env bash
# Held-out set 7 (#2347; the steward, #1667 12-30 and 12-31): B18's sessions on harness 2 over the pinned
# pack's fresh-install registry, 30 seeds per task. No session runs on the set until the steward says so;
# each arm then runs ONCE, after make-registry has run and harness/check-tasks.mjs passes (README).
#   bash bench/B33-held-out-7/run.sh <arm: plain | a name for a default-arm build> [seeds 30] [cap 60]
# A default-arm run is named for the build it runs on (for example `main-<sha>`), and its commit is recorded.
# It refuses a tasks.mjs that is not the frozen one (README), and an arm that has already run.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
arm="${1:?arm: plain | a name for a default-arm build}"; seeds="${2:-30}"; cap="${3:-60}"
case "$arm" in *[!a-z0-9-]*) echo "an arm name is lowercase letters, digits and hyphens"; exit 1 ;; esac
frozen_sha=7b44a68ab6eb4f45fac207d2726113cc1b80a8cfe577d8cdc04e2fbd24191745
[ "$(sha256sum "$here/tasks.mjs" | cut -d" " -f1)" = "$frozen_sha" ] || { echo "tasks.mjs is not the frozen set ($frozen_sha)"; exit 1; }
[ -s "$here/.cache/registry.sqlite" ] || { echo "no registry: run make-registry (README)"; exit 1; }
[ ! -e "$here/results/held-out-7.$arm.jsonl" ] || { echo "arm $arm has run: each arm runs once"; exit 1; }
node "$here/harness/check-tasks.mjs"
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
if [ "$arm" = plain ]; then arms=plain; else arms=yakcc; fi
mkdir -p "$here/results"
git -C "$here/../.." rev-parse HEAD > "$here/results/held-out-7.$arm.commit"
cd "$here/../B18-claude-code-session"
B18_REGISTRY="$here/.cache/registry.sqlite" \
B18_MODULE_INDEX="$here/.cache/module-index.cache.json" \
B18_TASKS="$here/tasks.mjs" \
  node harness/run.mjs --arms "$arms" --seeds "$seeds" --max-dollars "$cap" \
    --out "$here/results/held-out-7.$arm.jsonl"
