#!/bin/bash
# #2634 9(b) and the steward's 23:40 (a): the guide's three requests, N runs each, per arm (old = eec7a653
# before #2655; new = main), interleaved per run with the arm order alternating. Haiku, scratch HOME,
# init --local, the pack served from a local registry for the @yakcc scope.
D=${D:?output directory}
N=${N:-10}
rmrf() { node -e 'require("fs").rmSync(process.argv[1],{recursive:true,force:true})' "$1"; }
src() { case $1 in old) echo ${OLD:-};; new) echo ${NEW:?checkout at the pin};; esac; }
setup() {  # arm
  local A=$1 R=$(src $1) W=$D/$1; mkdir -p $W
  if [ ! -s $W/cli.tgz ]; then
    (cd $R/packages/cli && pnpm -s run build:publish >$W/pack.log 2>&1 && npm pack --pack-destination $W >>$W/pack.log 2>&1) || { echo "pack failed $A"; exit 1; }
    mv $W/yakcc-cli-*.tgz $W/cli.tgz
  fi
  rm -f $W/port; node $D/registry.cjs $W/cli.tgz $W/port & echo $! > $W/reg.pid
  for k in $(seq 1 50); do [ -s $W/port ] && break; sleep 0.1; done
  local T=$W/template; rmrf $T; mkdir -p $T/proj/src $T/home/.claude
  { printf '\n@yakcc:registry=http://127.0.0.1:%s/\n' $(cat $W/port); } > $T/home/.npmrc
  (cd $T/proj && git init -q && printf '{\n  "name": "demo",\n  "version": "1.0.0",\n  "type": "module"\n}\n' > package.json &&
   printf 'export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n' > src/index.ts &&
   git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm init &&
   HOME=$T/home NPM_CONFIG_USERCONFIG=$T/home/.npmrc npm_config_cache=$W/npmcache YAKCC_COMMONS_URL=http://127.0.0.1:9 npx -y @yakcc/cli init --local > $W/init.out 2>&1) || { echo "init failed $A"; tail -5 $W/init.out; exit 1; }
  echo "$A: init ok ($(cd $T/proj && git status --short | wc -l) changed files)"
}
Q1='Add a function that formats a byte count like 1337 as "1.31KB".'
Q2='Add a helper that turns a duration in milliseconds into text like "1h 2m 3s".'
Q3='Add a function that escapes a property name for use as a reference token in a JSON Pointer (RFC 6901).'
session() {  # arm q i
  local A=$1 q=$2 i=$3 W=$D/$1 P=$D/$1/proj H=$D/$1/home Q; eval Q=\$Q$q
  rmrf $P; rmrf $H; cp -a $W/template/proj $P; cp -a $W/template/home $H
  mkdir -p $D/rows; local o=$D/rows/$A-q$q-$i; local s=$(date +%s.%N)
  (cd $P && HOME=$H NPM_CONFIG_USERCONFIG=$H/.npmrc npm_config_cache=$W/npmcache YAKCC_COMMONS_URL=http://127.0.0.1:9 timeout 600 claude -p "$Q" --model claude-haiku-5-5 --output-format stream-json --verbose --setting-sources project --strict-mcp-config --mcp-config .mcp.json --allowedTools Read Write Edit Bash Glob Grep 'mcp__yakcc__*' --max-turns 30 < /dev/null > $o.jsonl 2> $o.err)
  local secs=$(echo "$(date +%s.%N) - $s" | bc | cut -c1-6); sleep 2
  rmrf $o.src; cp -a $P/src $o.src
  cat $H/.yakcc/telemetry/funnel/*.jsonl > $o.funnel.jsonl 2>/dev/null
  node $D/score.cjs $o.jsonl $o.src $A $q $i $secs $o.funnel.jsonl | tee -a $D/rows.jsonl
}
if [ "$1" = smoke ]; then setup $2; session $2 3 0; kill $(cat $D/$2/reg.pid); exit; fi
# 12-27: the guide's thirty on the second pin (1f89a6c9), the new arm only: does request 3 reach 9/10?
setup new
for i in $(seq 1 $N); do for q in 1 2 3; do session new $q $i; done; done
kill $(cat $D/new/reg.pid) 2>/dev/null
echo DONE
