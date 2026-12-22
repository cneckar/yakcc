#!/usr/bin/env bash
# B25: B18's sessions (plain and yakcc, Haiku) on the held-out tasks, over the starter pack's
# fresh-install registry. Run once, on the frozen stack, after make-registry.mjs (README).
#   bash bench/B25-held-out-lift/run.sh <run-name> [seeds, default 30] [dollar cap, default 120]
# The cap stops the runner, as B18's does; a stopped run is reported as stopped, not as a result.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name="${1:?run name}"; seeds="${2:-30}"; cap="${3:-120}"
cd "$here/../B18-claude-code-session"
B18_REGISTRY="$here/.cache/registry.sqlite" \
B18_MODULE_INDEX="$here/.cache/module-index.cache.json" \
B18_TASKS="$here/tasks.mjs" \
  node harness/run.mjs --arms plain,yakcc --seeds "$seeds" --max-dollars "$cap" \
    --out "$here/results/claude-haiku-5-5.$name.jsonl"
