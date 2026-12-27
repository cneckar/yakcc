#!/bin/bash
# Steward 17:45 UTC 12-26: (b) again once the ladder (#2690) is on main, same pairing, same bar.
# old = eec7a653; new = 533c782e (main with the ladder). B18's large and medium tasks, 3 seeds, yakcc
# arm, B18's own fixture shave as each build shaves it (no precomputed texts), one session at a time,
# build order alternating per task. Bar: spend on fetched tasks lower than control (interval below 1);
# fetches not lower. Starts after set 3's check (memory) and the build.
# OUT=<dir> OLD=<checkout> NEW=<checkout> bash run.sh   (rows go to $OUT/fx2/)
S=${OUT:?directory for rows}; : ${OLD:?old checkout} ${NEW:?new checkout}; mkdir -p $S/fx2
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
C=node_modules/.pnpm/@xenova+transformers@2.17.2/node_modules/@xenova/transformers/.cache
TASKS="best-compatible-version range-within-range sort-iso-timestamps deep-copy apply-path-updates keep-valid-urls name-based-uuid md5-hex canonical-emails spell-suggest"
dir() { case $1 in old) echo $OLD;; new) echo $NEW;; esac; }
for b in old new; do
  d=$(dir $b)
  [ -d $d/$C/Xenova ] || { echo "no model cache in $d"; exit 1; }
  cd $d/bench/B18-claude-code-session
  [ -s .cache/registry.sqlite ] || { echo "=== registry $b $(date -u +%H:%M)"; YAKCC_LOCAL=1 node harness/run.mjs --build-registry 2>&1 | tail -3; }
done
echo "=== start $(date -u +%H:%M)"
k=0
for t in $TASKS; do
  k=$((k+1)); if [ $((k % 2)) = 1 ]; then order="old new"; else order="new old"; fi
  for b in $order; do
    d=$(dir $b); cd $d/bench/B18-claude-code-session
    export YAKCC_MODEL_CACHE=$d/$C
    node harness/run.mjs --arms yakcc --seeds 3 --tasks $t --concurrency 1 --max-dollars 4 --out $S/fx2/rows.$b.jsonl 2>&1 | grep -E "preflight| s[0-9] yakcc:|stopped|Error|cleanup" | sed "s/^/$b /"
  done
done
echo FX2DONE $(date -u +%H:%M)
