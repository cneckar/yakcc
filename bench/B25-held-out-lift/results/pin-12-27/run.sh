#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
# Steward 13:15 UTC 12-27 (#1667): set 1's four direct tasks on the pin, 30 seeds, the install path with
# the seed's texts; bar: the four together at 0.85 or more. A check on the shipped stack: set 1 is long
# read and nothing is tuned on it. One build, its pinned pack's fresh-install registry (B25
# make-registry), one session at a time.
#   SET1_OUT=<dir> SEEDS=30 bash run.sh <checkout built at the pin> [model cache]
set -u
S=${SET1_OUT:?directory for the registry and rows}
D=${1:?checkout at the pin}; SEEDS=${SEEDS:-30}
TASKS=${TASKS:-"fnv64-hex set-cookie-parse duration-parts uuid-v6-to-v1"}
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
C=${2:-$D/node_modules/.pnpm/@xenova+transformers@2.17.2/node_modules/@xenova/transformers/.cache}
[ -d $C/Xenova ] || { echo "no embedding model cache in $C"; exit 1; }
if [ ! -s $S/reg/registry.sqlite ]; then
  url=$(grep -o 'https://github.com/cneckar/yakcc/releases/download/[^"]*' $D/packages/cli/src/seed-asset.ts | head -1)
  mkdir -p $S/reg; echo "=== seed $url $(date -u +%H:%M)"
  curl -sSfL -o $S/reg/seed.br "$url" || { echo "seed download failed"; exit 1; }
  (cd $D && node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file $S/reg/seed.br --out $S/reg 2>&1 | tail -3)
fi
for t in $TASKS; do
  cd $D/bench/B18-claude-code-session
  YAKCC_MODEL_CACHE=$C B18_REGISTRY=$S/reg/registry.sqlite B18_MODULE_INDEX=$S/reg/module-index.cache.json \
  B18_TASKS=$D/bench/B25-held-out-lift/tasks.mjs \
    node harness/run.mjs --arms yakcc --seeds $SEEDS --tasks $t --concurrency 1 --max-dollars 10 \
      --out $S/rows.jsonl 2>&1 | grep -E "preflight| s[0-9]+ yakcc:|stopped|Error"
done
cd $D && YAKCC_REGISTRY_PATH=$S/reg/registry.sqlite node bench/B25-held-out-lift/harness/job.mjs $S/rows.jsonl > $S/job.json
node bench/B18-claude-code-session/results/ladder-12-27/extract.cjs $S/rows.jsonl pin > $S/yakcc-calls.jsonl
node $(dirname $0)/score.mjs $S/job.json $S/rows.jsonl > $S/score.json; cat $S/score.json
echo SET1DONE
