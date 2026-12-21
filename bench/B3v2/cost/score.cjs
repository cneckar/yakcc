#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// #2232, the steward's order of 12-21 05:45: measure the none class's cost properly.
// Fixed before any session of the experiment runs (this file, sample.json and its seed are
// committed first).
//
//   node cost/score.cjs <rows.jsonl> [--sample cost/sample.json] [--k 3]
//
// For each sampled task: the median of its sessions' dollars, per arm (k sessions per arm; a task
// short of k on either arm is listed and left out, never padded).
// Headline: Σ median yakcc ÷ Σ median plain (the statistic revision 9's bar was written on).
// Beside it: the geometric mean over tasks of (median yakcc ÷ median plain). Each with a
// 95% percentile bootstrap interval over tasks (10,000 resamples, seeded). Bar (revision 9):
// ≤ 1.05 passes; the interval is the result.
const fs = require("node:fs");
const path = require("node:path");

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const rowsFile = argv[0];
const sample = JSON.parse(
  fs.readFileSync(arg("sample", path.join(__dirname, "sample.json")), "utf8"),
);
const K = Number(arg("k", 3));
const B = 10000;

const rows = fs
  .readFileSync(rowsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((r) => typeof r.dollars === "number" && r.dollars > 0);

const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

const per = [];
const short = [];
for (const task of sample.tasks) {
  const arm = (a) =>
    rows
      .filter((r) => r.task === task && r.arm === a)
      .slice(0, K)
      .map((r) => r.dollars);
  const p = arm("plain");
  const y = arm("yakcc");
  if (p.length < K || y.length < K) {
    short.push({ task, plain: p.length, yakcc: y.length });
    continue;
  }
  per.push({ task, plain: med(p), yakcc: med(y) });
}

// mulberry32, seeded from sample.json's seed: the interval is reproducible.
let s = sample.seed >>> 0;
const rnd = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const geo = (xs) => Math.exp(xs.reduce((a, r) => a + Math.log(r.yakcc / r.plain), 0) / xs.length);
const sums = (xs) => xs.reduce((a, r) => a + r.yakcc, 0) / xs.reduce((a, r) => a + r.plain, 0);
const boot = (f) => {
  const st = [];
  for (let b = 0; b < B; b++) {
    const xs = [];
    for (let i = 0; i < per.length; i++) xs.push(per[Math.floor(rnd() * per.length)]);
    st.push(f(xs));
  }
  st.sort((a, b) => a - b);
  return [st[Math.floor(B * 0.025)], st[Math.floor(B * 0.975)]];
};

if (per.length === 0) {
  console.log(`no task has ${K} sessions on both arms`, short);
  process.exit(1);
}
const g = geo(per);
const gi = boot(geo);
const r = sums(per);
const ri = boot(sums);
const f = (x) => x.toFixed(3);
console.log(`tasks scored: ${per.length} of ${sample.tasks.length} (k=${K} per arm)`);
if (short.length) console.log(`left out, short of k: ${JSON.stringify(short)}`);
const verdict = (p, i) => `bar ≤ 1.05: point ${p <= 1.05 ? "meets" : "misses"}; interval ${i[1] <= 1.05 ? "wholly at or under" : i[0] > 1.05 ? "wholly over" : "spans"} 1.05`;
console.log(`HEADLINE Σ median yakcc ÷ Σ median plain: ${f(r)} [${f(ri[0])}, ${f(ri[1])}]  (${verdict(r, ri)})`);
console.log(`beside it, geometric mean of per-task median ratios: ${f(g)} [${f(gi[0])}, ${f(gi[1])}]  (${verdict(g, gi)})`);
// Pass rate, the other half of revision 9's no-harm bar (within ±0.05 of plain), over the tasks
// whose check fails on the unchanged parent only, every session counted.
const scored = new Set(per.map((x) => x.task));
const mc = (sample.meaningfulCheck ?? []).filter((t) => scored.has(t));
const rate = (a) => {
  const rs = rows.filter((x) => x.arm === a && mc.includes(x.task) && x.check);
  return [rs.filter((x) => x.check.pass === true).length, rs.length];
};
const [pp, pn] = rate("plain");
const [yp, yn] = rate("yakcc");
if (pn && yn)
  console.log(
    `pass rate on ${mc.length} tasks with a meaningful check: plain ${pp}/${pn} (${f(pp / pn)}), yakcc ${yp}/${yn} (${f(yp / yn)}), difference ${f(yp / yn - pp / pn)} (bar ±0.05)`,
  );
