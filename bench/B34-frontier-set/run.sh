#!/usr/bin/env bash
# Item 1's set (#2876; the steward's rule and fixes, 01:26 UTC 01-01): B18's sessions on harness 2 over the
# pinned pack's fresh-install registry. Nothing runs until after the tag; each step then runs ONCE, in order,
# after make-registry has run and harness/check-tasks.mjs passes (README):
#   screen   plain Haiku, every task, seeds 0-14; then screen.mjs writes results/hard.json once
#   hy <name>  Haiku, default arm (named for its build, e.g. main-<sha>), the hard tasks, seeds 15-29
#   h        Haiku, plain, the hard tasks, seeds 15-29
#   f        Fable 5.2, plain, the frontier tasks (at most 8, candidate order), seeds 15-24, capped at $100
#   bash bench/B34-frontier-set/run.sh <screen | hy <name> | h | f>
# It refuses a tasks.mjs that is not the frozen one, a step that has already run, and a scoring step before
# the hard set is frozen.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
step="${1:?step: screen | hy <name> | h | f}"
frozen_sha=7915d5c966caf4205af0d575f6abc3713d709492cae28eda8e2af8640853ac27
[ "$(sha256sum "$here/tasks.mjs" | cut -d" " -f1)" = "$frozen_sha" ] || { echo "tasks.mjs is not the frozen set ($frozen_sha)"; exit 1; }
[ -s "$here/.cache/registry.sqlite" ] || { echo "no registry: run make-registry (README)"; exit 1; }
haiku=claude-haiku-5-5; fable=claude-fable-5-2
case "$step" in
  screen) name=screen.plain; arms=plain; model=$haiku; first=0; seeds=15; cap=60 ;;
  hy) arm="${2:?hy needs a name for its build, e.g. main-<sha>}"
      case "$arm" in *[!a-z0-9-]*) echo "a build name is lowercase letters, digits and hyphens"; exit 1 ;; esac
      name=hy.$arm; arms=yakcc; model=$haiku; first=15; seeds=15; cap=60 ;;
  h) name=h.plain; arms=plain; model=$haiku; first=15; seeds=15; cap=60 ;;
  f) name=f.plain; arms=plain; model=$fable; first=15; seeds=10; cap=100 ;;
  *) echo "step: screen | hy <name> | h | f"; exit 1 ;;
esac
out="$here/results/$name.jsonl"
[ ! -e "$out" ] || { echo "$name has run: each step runs once"; exit 1; }
only=""
if [ "$step" != screen ]; then
  [ -s "$here/results/hard.json" ] || { echo "the hard set is not frozen: run the screen first"; exit 1; }
  key=hard; [ "$step" = f ] && key=frontier
  only="$(node -e 'const h=require(process.argv[1]); console.log(h[process.argv[2]].join(","))' "$here/results/hard.json" "$key")"
  [ -n "$only" ] || { echo "no $key tasks: nothing to run (README, bar 3)"; exit 0; }
fi
node "$here/harness/check-tasks.mjs"
export B18_HARNESS=2
unset B18_HOOKS YAKCC_ARM
mkdir -p "$here/results"
git -C "$here/../.." rev-parse HEAD > "$here/results/$name.commit"
cd "$here/../B18-claude-code-session"
B18_REGISTRY="$here/.cache/registry.sqlite" \
B18_MODULE_INDEX="$here/.cache/module-index.cache.json" \
B18_TASKS="$here/tasks.mjs" \
  node harness/run.mjs --model "$model" --arms "$arms" --first-seed "$first" --seeds "$seeds" \
    --max-dollars "$cap" ${only:+--tasks "$only"} --out "$out"
[ "$step" = screen ] && node "$here/screen.mjs" "$out"
exit 0
