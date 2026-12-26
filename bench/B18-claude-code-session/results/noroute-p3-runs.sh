#!/bin/bash
# Steward 12-24 16:40 (#2346) item 2: no-route on B18 and B16 against a same-day control, one build
# (/tmp/yk-rng at main after #2588). Bars (12-22): job rate on small tasks up, interval above 0; total
# spend over plain wholly below 1; pass no worse. One step per call (each well under 2 h):
#   frnr.sh build | b18 <a|b|c> <ctl|no-route> | b16prep | b16 <ctl|no-route>
S=/tmp/claude-0/-home-user/3a5a76a8-1859-5a72-9006-2b8f5102a046/scratchpad
export B18_HARNESS=2
export YAKCC_MODEL_CACHE=/tmp/yk-rng/node_modules/.pnpm/@xenova+transformers@2.17.2/node_modules/@xenova/transformers/.cache
unset B18_HOOKS
TASKS=range-within-range,ranges-overlap,lowest-allowed-version,coerce-version,above-range,normalize-range,below-range,lowest-satisfying,bulgarian-egn-valid,czech-birth-number-valid-brief
arm() { case $1 in ctl) unset YAKCC_ARM ;; *) export YAKCC_ARM=$1 ;; esac; }
case $1 in
build)
  cd /tmp/yk-rng && git fetch -q origin main && git checkout -q --detach origin/main && pnpm -s install --frozen-lockfile >/dev/null 2>&1 && pnpm -s turbo run build >/dev/null 2>&1 || { echo "build failed"; exit 1; }
  grep -q '"no-route": { noRoute: true }' packages/contracts/src/arms.ts || { echo "no no-route arm"; exit 1; }
  echo "=== built $(git rev-parse --short HEAD) $(date -u +%H:%M)"
  [ -s bench/B18-claude-code-session/.cache/registry.sqlite ] || (cd bench/B18-claude-code-session && YAKCC_LOCAL=1 node harness/run.mjs --build-registry 2>&1 | tail -3)
  echo NRBUILT ;;
b18)
  cd /tmp/yk-rng/bench/B18-claude-code-session && arm $3
  out=results/claude-haiku-5-5.nr$2$3.jsonl
  [ -s "$out" ] || node -e 'const fs=require("fs");const r=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").filter(l=>JSON.parse(l).arm==="plain");if(r.length!==39)throw new Error("plain rows "+r.length);fs.writeFileSync(process.argv[2],r.join("\n")+"\n")' results/claude-haiku-5-5.bridgeh2$2.jsonl "$out"
  echo "=== B18 $out arm=${YAKCC_ARM:-default} build $(cd /tmp/yk-rng && git rev-parse --short HEAD) $(date -u +%H:%M)"
  node harness/run.mjs --arms yakcc --seeds 3 --concurrency 4 --max-dollars 8 --out "$out" 2>&1 | tail -4
  echo "exit $? $(date -u +%H:%M)"; echo "NRB18DONE $2 $3" ;;
b16prep)
  cd /tmp/yk-rng/bench/B16-frontier-parity && node harness/session-arm.mjs --prepare 2>&1 | tail -6; echo NRB16PREP ;;
b16)
  cd /tmp/yk-rng/bench/B16-frontier-parity && arm $2
  run=phase16-$( [ $2 = ctl ] && echo ctl || echo noroute )
  echo "=== B16 $run arm=${YAKCC_ARM:-default} build $(cd /tmp/yk-rng && git rev-parse --short HEAD) $(date -u +%H:%M)"
  node harness/session-arm.mjs --run $run --seeds 15 --tasks $TASKS 2>&1 | tail -6
  echo "exit $? $(date -u +%H:%M)"; echo "NRB16DONE $2" ;;
*) echo "usage"; exit 2 ;;
esac
