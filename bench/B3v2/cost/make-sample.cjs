#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// #2232: the cost experiment's sample, fixed before any of its sessions run.
//   node cost/make-sample.cjs > cost/sample.json
// Pool: every picked task step 3 classed "none", airi left out (its checks are killed for memory in
// the run's container). Order: a seeded shuffle, so sessions run in this order and any prefix is a
// random sample if the run stops early. `meaningfulCheck`: the task's check fails on its unchanged
// parent (preflight), so its pass rate means something; the pass-rate bar is read on those only.
const fs = require("node:fs");
const path = require("node:path");
const dir = path.resolve(__dirname, "..");
const rd = (f) => fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const SEED = 20261221;
const cls = new Map(rd("step3/classes.jsonl").map((c) => [`${c.repo}#${c.number}`, c.class]));
const pre = new Map(rd("step5/preflight.jsonl").map((p) => [p.task, p]));
const pool = [...pre.keys()].filter((t) => cls.get(t) === "none" && !t.startsWith("moeru-ai/airi#"));
let s = SEED >>> 0;
const rnd = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
for (let i = pool.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [pool[i], pool[j]] = [pool[j], pool[i]];
}
const meaningful = pool.filter((t) => pre.get(t).unchangedPasses === false);
process.stdout.write(
  `${JSON.stringify({ seed: SEED, k: 3, tasks: pool, meaningfulCheck: meaningful }, null, 1)}\n`,
);
