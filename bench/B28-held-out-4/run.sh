#!/usr/bin/env bash
# Held-out set 4 (#2347; steward 00:05 UTC 12-28): three arms on harness 2, B18's sessions over the pinned
# pack's fresh-install registry, 30 seeds each. Run ONCE per arm, after make-registry has run and
# harness/check-tasks.mjs passes (README).
#   bash bench/B28-held-out-4/run.sh <arm: plain|shipped|built> [seeds 30] [cap 60]
# shipped and built are both the default arm: shipped on packages as they were at the freeze (the
# frozen commit's), built on packages that carry (i) and (ii). The script refuses the wrong build.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
arm="${1:?arm: plain|shipped|built}"; seeds="${2:-30}"; cap="${3:-60}"
frozen="$(node --input-type=module -e "const m = await import('$here/tasks.mjs'); console.log(m.frozen.commit)")"
[ -s "$here/.cache/registry.sqlite" ] || { echo "no registry: run make-registry (README)"; exit 1; }
same=yes; git -C "$repo" diff --quiet "$frozen" HEAD -- packages || same=no
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
case "$arm" in
  plain) arms=plain ;;
  shipped) arms=yakcc; [ "$same" = yes ] || { echo "shipped runs on the frozen commit's packages ($frozen)"; exit 1; } ;;
  built) arms=yakcc; [ "$same" = no ] || { echo "built needs packages with (i) and (ii): these are the frozen commit's"; exit 1; } ;;
  *) echo "unknown arm $arm"; exit 1 ;;
esac
git -C "$repo" rev-parse HEAD > "$here/results/held-out-4.$arm.commit"
cd "$here/../B18-claude-code-session"
B18_REGISTRY="$here/.cache/registry.sqlite" \
B18_MODULE_INDEX="$here/.cache/module-index.cache.json" \
B18_TASKS="$here/tasks.mjs" \
  node harness/run.mjs --arms "$arms" --seeds "$seeds" --max-dollars "$cap" \
    --out "$here/results/held-out-4.$arm.jsonl"
