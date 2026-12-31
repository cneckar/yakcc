// #2876 item 1: a cheap model with yakcc against a frontier model without it, on a held-out set.
// The protocol is the one accepted on #2876 (lane:reuse 04:55, the steward 05:23 UTC 12-31), fixed
// here before any session ran:
//   arms: H+y (Haiku, default arm), H (Haiku, plain), F (frontier model, plain), the set's B18 rows;
//   seeds split by a fixed rule: the first half (seeds 0-14, the post's "1 to 15") names the hard
//   subset, the tasks where H passes fewer than 13 of 15; every arm is scored on the second half
//   (seeds 15-29) for that subset, so the tasks are not picked on the sessions that score them;
//   the whole set, all seeds, is reported beside it;
//   bars: 1a/1b lower bound of (H+y - F) pass rate >= -0.05 (hard subset / whole set); 1c cost per
//   correct answer F over H+y >= 5x with lower bound >= 3x (hard subset); 1d H+y - H > 0 (hard subset);
//   intervals: paired bootstrap over tasks, 4000 resamples, seeded; fewer than 3 hard tasks: 1a, 1c and
//   1d read "too few to read".
//   node bench/B32-frontier-cost/score.mjs <H+y.jsonl> <H.jsonl> <F.jsonl> [--json out.json]
import { readFileSync, writeFileSync } from "node:fs";

export const HALF = 15;
export const HARD_BELOW = 13;
export const RESAMPLES = 4000;
export const MIN_HARD = 3;

export function readRows(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

/** Rows by task, then by seed; a seed recorded twice keeps its last row (a resumed run). */
export function byTask(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.task)) m.set(r.task, new Map());
    m.get(r.task).set(r.seed, r);
  }
  return m;
}

export function hardTasks(h, tasks) {
  return tasks.filter((t) => {
    const s = h.get(t);
    let n = 0;
    let pass = 0;
    for (let seed = 0; seed < HALF; seed++) {
      const r = s?.get(seed);
      if (!r) continue;
      n++;
      if (r.pass) pass++;
    }
    return n === HALF && pass < HARD_BELOW;
  });
}

/** Per task: [passes, sessions, dollars] over the given seeds. */
function cell(arm, task, seeds) {
  let p = 0;
  let n = 0;
  let d = 0;
  for (const seed of seeds) {
    const r = arm.get(task)?.get(seed);
    if (!r) continue;
    n++;
    if (r.pass) p++;
    d += r.dollars ?? 0;
  }
  return [p, n, d];
}

function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
}

function stats(cells) {
  // cells: per task { y:[p,n,d], h:[...], f:[...] }
  const sum = (k, i) => cells.reduce((a, c) => a + c[k][i], 0);
  const rate = (k) => sum(k, 0) / Math.max(1, sum(k, 1));
  const perPass = (k) => sum(k, 2) / Math.max(1e-12, sum(k, 0));
  return {
    yRate: rate("y"),
    hRate: rate("h"),
    fRate: rate("f"),
    yMinusF: rate("y") - rate("f"),
    yMinusH: rate("y") - rate("h"),
    costRatio: sum("y", 0) === 0 ? Number.POSITIVE_INFINITY : perPass("f") / perPass("y"),
    yPerPass: perPass("y"),
    fPerPass: perPass("f"),
  };
}

export function measure(cells, seed = 2876) {
  const point = stats(cells);
  const r = rng(seed);
  const keys = ["yMinusF", "yMinusH", "costRatio"];
  const draws = Object.fromEntries(keys.map((k) => [k, []]));
  for (let i = 0; i < RESAMPLES && cells.length; i++) {
    const s = cells.map(() => cells[Math.floor(r() * cells.length)]);
    const st = stats(s);
    for (const k of keys) draws[k].push(st[k]);
  }
  const ci = {};
  for (const k of keys) {
    const a = draws[k].sort((x, y) => x - y);
    ci[k] = a.length
      ? [a[Math.floor(0.025 * a.length)], a[Math.ceil(0.975 * a.length) - 1]]
      : [null, null];
  }
  return { ...point, ci, tasks: cells.length };
}

export function score(yRows, hRows, fRows) {
  const y = byTask(yRows);
  const h = byTask(hRows);
  const f = byTask(fRows);
  const tasks = [...y.keys()].filter((t) => h.has(t) && f.has(t)).sort();
  const hard = hardTasks(h, tasks);
  const second = Array.from({ length: HALF }, (_, i) => HALF + i);
  const all = Array.from({ length: 2 * HALF }, (_, i) => i);
  const cells = (ts, seeds) =>
    ts.map((t) => ({ task: t, y: cell(y, t, seeds), h: cell(h, t, seeds), f: cell(f, t, seeds) }));
  const hardM = measure(cells(hard, second));
  const wholeM = measure(cells(tasks, all));
  const few = hard.length < MIN_HARD;
  const verdict = (ok) => (ok ? "met" : "not met");
  const bars = {
    "1a": few ? "too few to read" : verdict(hardM.ci.yMinusF[0] >= -0.05),
    "1b": verdict(wholeM.ci.yMinusF[0] >= -0.05),
    "1c": few ? "too few to read" : verdict(hardM.costRatio >= 5 && hardM.ci.costRatio[0] >= 3),
    "1d": few ? "too few to read" : verdict(hardM.yMinusH > 0),
  };
  return { tasks, hard, hardSubset: hardM, wholeSet: wholeM, bars };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [yP, hP, fP] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!fP) {
    console.error("usage: score.mjs <H+y.jsonl> <H.jsonl> <F.jsonl> [--json out.json]");
    process.exit(2);
  }
  const out = score(readRows(yP), readRows(hP), readRows(fP));
  const j = process.argv.indexOf("--json");
  if (j > 0) writeFileSync(process.argv[j + 1], `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 2));
}
