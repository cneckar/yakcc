// SPDX-License-Identifier: Apache-2.0
// B23 shown arm vs plain (#2284, steward 12-21 12:55), over the tasks in shown/offers.json.
// Bar: median of per-task cost ratios (shown mean $ / plain mean $) at most 0.80, check passing at least as
// often in shown as in plain, and the offered component used in at least two thirds of shown sessions.
// The interval is a bootstrap over tasks (10,000 resamples, seeded) of the median ratio.
//   node shown/score.mjs [--model claude-haiku-5-5]
import { readFileSync } from "node:fs";

const BENCH = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const model = process.argv.includes("--model")
  ? process.argv[process.argv.indexOf("--model") + 1]
  : "claude-haiku-5-5";
const rows = (arm) =>
  readFileSync(`${BENCH}/results/${arm}/${model}.jsonl`, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const offers = JSON.parse(readFileSync(`${BENCH}/shown/offers.json`, "utf8")).offers;
const tasks = Object.keys(offers);

// The same counter as harness/run.mjs's codeLines, read from it so the two cannot drift.
const src = readFileSync(`${BENCH}/harness/run.mjs`, "utf8");
const body = src.slice(
  src.indexOf("export function codeLines"),
  src.indexOf("/** The task's committed check"),
);
const codeLines = new Function(`${body.replace("export ", "")}; return codeLines;`)();

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const plain = rows("plain").filter((r) => offers[r.task]);
const shownArm = process.argv.includes("--arm")
  ? process.argv[process.argv.indexOf("--arm") + 1]
  : "shown";
const shown = rows(shownArm);
const per = tasks.map((t) => {
  const p = plain.filter((r) => r.task === t);
  const s = shown.filter((r) => r.task === t);
  const f = (rs, k) => mean(rs.map(k));
  return {
    task: t,
    n: [p.length, s.length],
    dollars: [f(p, (r) => r.dollars), f(s, (r) => r.dollars)],
    turns: [f(p, (r) => r.turns), f(s, (r) => r.turns)],
    secs: [f(p, (r) => r.ms / 1000), f(s, (r) => r.ms / 1000)],
    srcLines: [f(p, (r) => codeLines(r.patch).src), f(s, (r) => codeLines(r.patch).src)],
    testLines: [f(p, (r) => codeLines(r.patch).test), f(s, (r) => codeLines(r.patch).test)],
    pass: [p.filter((r) => r.pass).length, s.filter((r) => r.pass).length],
    used: s.filter((r) => r.usedOffer).length,
  };
});
for (const x of per) x.ratio = x.dollars[1] / x.dollars[0];

let seed = 2284;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};
const ratios = per.map((x) => x.ratio);
const boots = [];
for (let i = 0; i < 10000; i++)
  boots.push(median(ratios.map(() => ratios[Math.floor(rnd() * ratios.length)])));
boots.sort((a, b) => a - b);

const fmt = (a, d = 3) => `${a[0].toFixed(d)} → ${a[1].toFixed(d)}`;
console.log(
  "| task | $ plain → shown | ratio | turns | seconds | src lines | test lines | pass | used offer |",
);
console.log("|---|---|---:|---|---|---|---|---|---|");
for (const x of per)
  console.log(
    `| ${x.task} | ${fmt(x.dollars)} | ${x.ratio.toFixed(2)} | ${fmt(x.turns, 1)} | ${fmt(x.secs, 0)} | ${fmt(x.srcLines, 0)} | ${fmt(x.testLines, 0)} | ${x.pass[0]}/${x.n[0]} → ${x.pass[1]}/${x.n[1]} | ${x.used}/${x.n[1]} |`,
  );
const passP = per.reduce((s, x) => s + x.pass[0], 0);
const passS = per.reduce((s, x) => s + x.pass[1], 0);
const used = per.reduce((s, x) => s + x.used, 0);
const nS = per.reduce((s, x) => s + x.n[1], 0);
const nP = per.reduce((s, x) => s + x.n[0], 0);
const med = median(ratios);
const sum = (k, i) => per.reduce((s, x) => s + x[k][i] * x.n[i], 0);
console.log(
  JSON.stringify(
    {
      medianRatio: +med.toFixed(3),
      interval95: [+boots[250].toFixed(3), +boots[9749].toFixed(3)],
      sumRatio: +(sum("dollars", 1) / sum("dollars", 0)).toFixed(3),
      pass: { plain: `${passP}/${nP}`, shown: `${passS}/${nS}` },
      usedOffer: `${used}/${nS}`,
      srcLinesTotal: { plain: sum("srcLines", 0), shown: sum("srcLines", 1) },
      bar: {
        cost: med <= 0.8,
        pass: passS / nS >= passP / nP,
        used: used / nS >= 2 / 3,
      },
    },
    null,
    1,
  ),
);
