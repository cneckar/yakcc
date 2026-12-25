#!/usr/bin/env bash
# Held-out set 3 (#2347; steward 05:45 UTC 12-25, ruling 5): three arms on harness 2, B18's sessions
# (Haiku) over the pinned pack's fresh-install registry. Run ONCE, after the glue arm is built (the set is
# frozen before it), make-registry has run and harness/check-tasks.mjs passes (README).
#   bash bench/B27-held-out-3/run.sh <arm: plain|default|glue> [seeds 30] [cap 60]
# A yakcc arm other than default must be a key of ARMS in the built contracts package: an unknown name
# resolves to default without a word, which is how set 2's near-module rows came to run as default.
# One arm per call; the cap stops the runner, and a stopped run is reported as stopped, not as a result.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
arm="${1:?arm: plain|default|glue}"; seeds="${2:-30}"; cap="${3:-60}"
node --input-type=module -e "
  const m = await import('$here/tasks.mjs');
  if (m.frozen === null || m.tasks.length === 0) { console.error('set 3 is not written: no freeze named (tasks.mjs)'); process.exit(1); }
"
[ -s "$here/.cache/registry.sqlite" ] || { echo "no registry: run harness/make-registry (README)"; exit 1; }
export B18_HARNESS=2
unset B18_HOOKS
case "$arm" in
  plain) arms=plain; unset YAKCC_ARM ;;
  default) arms=yakcc; unset YAKCC_ARM ;;
  glue) arms=yakcc; export YAKCC_ARM="$arm" ;;
  *) echo "unknown arm $arm"; exit 1 ;;
esac
if [ -n "${YAKCC_ARM:-}" ]; then
  node --input-type=module -e "
    const { ARMS } = await import('$repo/packages/contracts/dist/arms.js');
    if (!Object.hasOwn(ARMS, process.env.YAKCC_ARM)) {
      console.error('arm ' + process.env.YAKCC_ARM + ' is not in ARMS (packages/contracts): it would run as default');
      process.exit(1);
    }
  "
fi
cd "$here/../B18-claude-code-session"
B18_REGISTRY="$here/.cache/registry.sqlite" \
B18_MODULE_INDEX="$here/.cache/module-index.cache.json" \
B18_TASKS="$here/tasks.mjs" \
  node harness/run.mjs --arms "$arms" --seeds "$seeds" --max-dollars "$cap" \
    --out "$here/results/held-out-3.$arm.jsonl"
