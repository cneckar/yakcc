#!/bin/bash
# Steward 17:45 UTC 12-26 (#1667): set 3's four direct-call tasks, ten seeds, old build against new,
# paired; bar: job rate not lower. A regression check of the fetch change on the pinned pack; nothing
# is tuned on set 3. Each build over its own pinned pack's fresh-install registry (B25 make-registry),
# one session at a time, the build order alternating per task.
#   S3_OUT=<dir> bash run.sh <new checkout, built at the pin> <old checkout>
set -u
S=${S3_OUT:?directory for registries and rows}
OLD=${2:?old checkout}; NEW=${1:?new checkout}
TASKS="pretty-duration split-set-cookie cookie-parse semver-strict"
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
C=node_modules/.pnpm/@xenova+transformers@2.17.2/node_modules/@xenova/transformers/.cache
dir() { case $1 in old) echo $OLD;; new) echo $NEW;; esac; }
for b in old new; do
  d=$(dir $b)
  [ -d $d/$C/Xenova ] || { echo "no embedding model cache in $d/$C"; exit 1; }
  if [ ! -s $S/$b/registry.sqlite ]; then
    url=$(grep -o 'https://github.com/cneckar/yakcc/releases/download/[^"]*' $d/packages/cli/src/seed-asset.ts | head -1)
    mkdir -p $S/$b; echo "=== seed $b $url $(date -u +%H:%M)"
    curl -sSfL -o $S/$b/seed.br "$url" || { echo "seed download failed"; exit 1; }
    (cd $d && node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file $S/$b/seed.br --out $S/$b 2>&1 | tail -3)
  fi
done
k=0
for t in $TASKS; do
  k=$((k+1)); if [ $((k % 2)) = 1 ]; then order="old new"; else order="new old"; fi
  for b in $order; do
    # A resumed run skips arms that finished: SKIP="task:build ..."; run.mjs also skips finished seeds.
    if [ -n "${SKIP:-}" ] && echo " $SKIP " | grep -q " $t:$b "; then echo "skip $t $b"; continue; fi
    d=$(dir $b)
    cd $d/bench/B18-claude-code-session
    YAKCC_MODEL_CACHE=$d/$C B18_REGISTRY=$S/$b/registry.sqlite B18_MODULE_INDEX=$S/$b/module-index.cache.json \
    B18_TASKS=$d/bench/B27-held-out-3/tasks.mjs \
      node harness/run.mjs --arms yakcc --seeds 10 --tasks $t --concurrency 1 --max-dollars 6 \
        --out $S/rows.$b.jsonl 2>&1 | grep -E "preflight| s[0-9]+ yakcc:|stopped|Error" | sed "s/^/$b /"
  done
done
echo S3DONE
