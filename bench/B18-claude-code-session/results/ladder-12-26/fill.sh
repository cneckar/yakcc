#!/bin/bash
# After FX2DONE: the new build's sessions for tasks its preflight refused before the 23:40 fix
# (candidates ran, the lookup was undecided). Same harness, 3 seeds, concurrency 1.
# As run 12-26 23:51 (after #2707). It did not set YAKCC_MODEL_CACHE, so the servers read the
# per-user cache (~/.yakcc/models, #2555), which held the same model; every preflight ran candidates.
S=${OUT:?directory for rows}; : ${NEW:?new checkout}
until grep -q FX2DONE $S/fx2/run.log; do sleep 60; done
export B18_HARNESS=2; unset B18_HOOKS YAKCC_ARM
cd $NEW/bench/B18-claude-code-session
for t in $(jq -r .task $S/fx2/rows.old.jsonl | sort -u); do
  grep -q "\"task\":\"$t\"" $S/fx2/rows.new.jsonl && continue
  echo "=== fill new $t $(date -u +%H:%M)"
  node harness/run.mjs --arms yakcc --seeds 3 --tasks $t --concurrency 1 --max-dollars 4 --out $S/fx2/rows.new.jsonl 2>&1 | grep -E "preflight| s[0-9] yakcc:|stopped|Error" | sed "s/^/new /"
done
echo FILLDONE
