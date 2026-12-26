#!/usr/bin/env bash
# Held-out set 2 (#2347; steward 23:40 UTC 12-24 on #2346): four arms on harness 2, B18's sessions
# (Haiku) over the pinned pack's fresh-install registry. Run ONCE, after tasks.mjs is written against the
# frozen pin and make-registry has run (README).
#   bash bench/B26-held-out-2/run.sh <arm: plain|default|near-module|show-outputs> [seeds 30] [cap 60]
# One arm per call, so each stays well inside a two-hour job; the cap stops the runner, and a stopped
# run is reported as stopped, not as a result.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
arm="${1:?arm: plain|default|near-module|show-outputs}"; seeds="${2:-30}"; cap="${3:-60}"
node --input-type=module -e "
  const m = await import('$here/tasks.mjs');
  if (m.frozen === null || m.tasks.length === 0) { console.error('set 2 is not written: no freeze named (tasks.mjs)'); process.exit(1); }
"
[ -s "$here/.cache/registry.sqlite" ] || { echo "no registry: run harness/make-registry (README)"; exit 1; }
export B18_HARNESS=2
unset B18_HOOKS
case "$arm" in
  plain) arms=plain; unset YAKCC_ARM ;;
  default) arms=yakcc; unset YAKCC_ARM ;;
  near-module|show-outputs) arms=yakcc; export YAKCC_ARM="$arm" ;;
  *) echo "unknown arm $arm"; exit 1 ;;
esac
cd "$here/../B18-claude-code-session"
B18_REGISTRY="$here/.cache/registry.sqlite" \
B18_MODULE_INDEX="$here/.cache/module-index.cache.json" \
B18_TASKS="$here/tasks.mjs" \
  node harness/run.mjs --arms "$arms" --seeds "$seeds" --max-dollars "$cap" \
    --out "$here/results/held-out-2.$arm.jsonl"
