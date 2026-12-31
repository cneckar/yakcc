// SPDX-License-Identifier: Apache-2.0
//
// bench/ship-gate/join.mjs — a gate run in shards (gate.mjs --shard i/n --json), joined into the
// one run's table and verdict, as CI runs it (.github/workflows/ship-gate.yml).
//
// Usage:
//   node bench/ship-gate/join.mjs --shards <n> [--json <out>] [--pull-request] <shard.json>...
//
// A step not run because the pull request changes nothing it reads (gate.mjs --changed) is accepted
// only with --pull-request: on main, on the schedule and at a release every step runs.
//
// It fails as the gate does, on a step whose outcome differs from expected.json, and also when a
// shard is missing or a step was reported by no shard or by two.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fails, report, verdictOf } from "./report.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPECTED = JSON.parse(readFileSync(join(HERE, "expected.json"), "utf8")).steps;
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const n = Number(flag("--shards"));
const jsonOut = flag("--json");
const files = argv.filter(
  (a, i) => !a.startsWith("--") && argv[i - 1] !== "--shards" && argv[i - 1] !== "--json",
);
if (!(n >= 1)) {
  console.error("join.mjs: --shards <n> is required");
  process.exit(2);
}

const problems = [];
const shards = files.flatMap((f) => {
  try {
    return [JSON.parse(readFileSync(f, "utf8"))];
  } catch (e) {
    problems.push(`${f}: ${e.message}`);
    return [];
  }
});
const seen = new Set();
for (const s of shards) {
  if (s.shard?.n !== n)
    problems.push(
      `${s.shard ? `shard ${s.shard.i}/${s.shard.n}` : "a run"}: not one of ${n} shards`,
    );
  else if (seen.has(s.shard.i)) problems.push(`shard ${s.shard.i}/${n}: given twice`);
  else seen.add(s.shard.i);
  if (s.exit === 2) problems.push(`shard ${s.shard?.i}/${n}: could not run`);
}
for (let i = 1; i <= n; i++) if (!seen.has(i)) problems.push(`shard ${i}/${n}: no results`);

// Every step, once, in the steps' order.
const steps = shards[0]?.steps ?? [];
for (const s of shards)
  if (JSON.stringify(s.steps) !== JSON.stringify(steps))
    problems.push(`shard ${s.shard?.i}/${n}: ran another list of steps`);
const byId = new Map();
for (const s of shards)
  for (const r of s.results) {
    if (byId.has(r.id)) problems.push(`${r.id}: reported by two shards`);
    // A step that computes its expectation is held to what its shard computed (gate.mjs).
    const expected = EXPECTED[r.id] === "computed" ? r.expected : EXPECTED[r.id];
    byId.set(r.id, { ...r, expected, verdict: verdictOf(r.outcome, expected) });
  }
for (const id of steps) if (!byId.has(id)) problems.push(`${id}: reported by no shard`);
if (!argv.includes("--pull-request"))
  for (const r of byId.values())
    if (r.outcome === "skipped" && String(r.detail).startsWith("not run on this pull request"))
      problems.push(`${r.id}: not run, and this is not a pull request's run`);
const results = steps.filter((id) => byId.has(id)).map((id) => byId.get(id));

const { text, passing, counted } = report(results);
console.log(text);
for (const p of problems) console.log(`\n**Not a whole run:** ${p}`);
if (jsonOut)
  writeFileSync(
    resolve(jsonOut),
    `${JSON.stringify({ passing, counted, problems, results }, null, 2)}\n`,
  );
process.exit(problems.length > 0 || results.some((r) => fails(r.verdict)) ? 1 : 0);
