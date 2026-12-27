#!/bin/bash
# Steward 00:45 and 06:45 UTC 12-27, (i): (b) once more, after the held changes are on main (#2701,
# the inliner's boundaries #2730, undoDrift per edit #2733, #2720), on whole-module shaves. Same
# pairing and bar as ladder-12-26: old = eec7a653, new = main at $1, B18's large and medium tasks,
# 3 seeds, yakcc arm, the unseeded fixture shave each build makes, one session at a time, build
# order alternating per task. Bar: spend new/old on fetched tasks below 1 (interval below 1).
#   OUT=... OLD=... NEW=... CLONE=... MODEL_CACHE=... bash run.sh <main sha>   (ran with 956850df)
set -u
S=${OUT:?directory for rows}; SHA=${1:?main sha}; mkdir -p $S/fx3
: ${OLD:?old checkout at eec7a653} ${NEW:?a path for the new worktree} ${CLONE:?a yakcc clone} ${MODEL_CACHE:?a transformers .cache to copy}
rmrf() { node -e 'require("fs").rmSync(process.argv[1],{recursive:true,force:true})' "$1"; }
# Resumable: after a restart, run the same command again; a built worktree at $SHA is kept, and
# run.mjs skips each task, seed and build already in its rows.
if [ -s $NEW/packages/cli/dist/bin.js ] && [ "$(git -C $NEW rev-parse HEAD)" = "$(git -C $CLONE rev-parse $SHA)" ]; then
  echo "=== resume: $NEW already built at $SHA $(date -u +%H:%M)"
else
  [ -d $NEW ] && { git -C $CLONE worktree remove --force $NEW 2>/dev/null || rmrf $NEW; git -C $CLONE worktree prune; }
  cd $CLONE && git fetch -q origin main && git worktree add -q --detach $NEW $SHA || exit 1
  (cd $NEW && pnpm install --frozen-lockfile >$S/fx3/build.log 2>&1 && pnpm -s turbo run build --filter=@yakcc/cli... >>$S/fx3/build.log 2>&1) || { echo "build failed"; exit 1; }
fi
echo "=== built $(git -C $NEW log --oneline -1 | cut -c1-80) $(date -u +%H:%M)"
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
C=node_modules/.pnpm/@xenova+transformers@2.17.2/node_modules/@xenova/transformers/.cache
TASKS="best-compatible-version range-within-range sort-iso-timestamps deep-copy apply-path-updates keep-valid-urls name-based-uuid md5-hex canonical-emails spell-suggest"
dir() { case $1 in old) echo $OLD;; new) echo $NEW;; esac; }
for b in old new; do
  d=$(dir $b); [ -d $d/$C/Xenova ] || cp -r $MODEL_CACHE $d/$C
  [ -d $d/$C/Xenova ] || { echo "no model cache in $d"; exit 1; }
  cd $d/bench/B18-claude-code-session
  # A worker restart can kill the shave mid-way, and the whole corpus takes longer than the time
  # between restarts. So the corpus is shaved one package at a time, as --build-registry does, and
  # each finished package is recorded (.cache/shaved.txt); a package cut off is shaved again (the
  # store is content-addressed, so this only adds what is missing). Then the search index, as
  # --build-registry does, and .cache/registry.done.
  if [ ! -e .cache/registry.done ]; then
    echo "=== registry $b $(date -u +%H:%M)"; mkdir -p .cache; touch .cache/shaved.txt
    [ -x .cache/bin/yakcc ] || { echo "no shim"; exit 1; }
    FX=$d/packages/shave/src/__fixtures__/module-graph
    for p in $(node --input-type=module -e 'import("./harness/corpus.mjs").then(m=>console.log(m.CORPUS.join(" ")))'); do
      grep -qx "$p" .cache/shaved.txt && continue
      t0=$(date +%s); r=$(YAKCC_LOCAL=1 timeout 3600 .cache/bin/yakcc shave $FX/$p --registry .cache/registry.sqlite 2>&1); c=$?
      echo "$p: $(echo "$r" | grep -o 'roots: .*' | head -1) exit $c $(( $(date +%s)-t0 ))s"
      [ $c = 0 ] || { echo "shave $p failed"; exit 1; }
      echo "$p" >> .cache/shaved.txt
    done
    YAKCC_LOCAL=1 YAKCC_REGISTRY_PATH=$PWD/.cache/registry.sqlite .cache/bin/yakcc hook-prompt --build 2>&1 | tail -2
    [ -s .cache/registry.sqlite ] && [ -s .cache/module-index.cache.json ] || { echo "registry $b failed"; exit 1; }
    touch .cache/registry.done
  fi
done
echo "=== start $(date -u +%H:%M)"
k=0
for t in $TASKS; do
  k=$((k+1)); if [ $((k % 2)) = 1 ]; then order="old new"; else order="new old"; fi
  for b in $order; do
    d=$(dir $b); cd $d/bench/B18-claude-code-session
    export YAKCC_MODEL_CACHE=$d/$C
    node harness/run.mjs --arms yakcc --seeds 3 --tasks $t --concurrency 1 --max-dollars 4 --out $S/fx3/rows.$b.jsonl 2>&1 | grep -E "preflight| s[0-9] yakcc:|stopped|Error|cleanup|did not decide" | sed "s/^/$b /"
  done
done
echo "FX3DONE $(date -u +%H:%M)"
