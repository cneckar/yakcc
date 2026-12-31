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
// The steward, #1667 06:26 UTC 12-31, adds a second subset named before any session: fit tasks whose
// module is at least 40 emitted code lines (the pack's readable.json `lines` for the task's root), scored
// on all 30 seeds. 1a, 1c and 1d are read on each subset that has at least 3 tasks; both are reported.
// The steward, #1667 07:26 UTC 12-31 (option C, $60): the frontier arm runs on the two subsets only, 10
// seeds a task (seeds 15-24: `run.mjs --first-seed 15 --seeds 10`). Each arm is scored on the seeds it
// has in the subset's range; bar 1b reads "dropped for the frontier arm" when F lacks any of the set's tasks.
//   node bench/B32-frontier-cost/score.mjs <H+y.jsonl> <H.jsonl> <F.jsonl> \
//     [--tasks <set>/tasks.mjs --readable bench/starter-pack/readable.json] [--json out.json]
import { readFileSync, writeFileSync } from "node:fs";

export const HALF = 15;
export const HARD_BELOW = 13;
export const RESAMPLES = 4000;
export const MIN_HARD = 3;
export const SIZE_LINES = 40;

/** A task's root as readable.json names it: the package's version taken out of the id. */
export function rootOf(libId) {
  return libId.replace(/^((?:@[^/]+\/)?[^@/]+)@[^/]+/, "$1");
}

/** Fit tasks whose module is at least SIZE_LINES emitted code lines; a root readable.json lacks is left out. */
export function sizeTasks(taskDefs, readableRows) {
  const lines = new Map(readableRows.map((r) => [r.root, r.lines]));
  return taskDefs
    .filter(
      (t) => t.class === "fit" && t.lib?.id && (lines.get(rootOf(t.lib.id)) ?? 0) >= SIZE_LINES,
    )
    .map((t) => t.id)
    .sort();
}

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
  const rate = (k) => (sum(k, 1) ? sum(k, 0) / sum(k, 1) : null);
  const perPass = (k) => sum(k, 2) / Math.max(1e-12, sum(k, 0));
  const hasF = sum("f", 1) > 0;
  return {
    yRate: rate("y"),
    hRate: rate("h"),
    fRate: rate("f"),
    yMinusF: hasF ? rate("y") - rate("f") : null,
    yMinusH: rate("y") - rate("h"),
    costRatio: !hasF
      ? null
      : sum("y", 0) === 0
        ? Number.POSITIVE_INFINITY
        : perPass("f") / perPass("y"),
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
    const a = draws[k].filter((x) => x !== null).sort((x, y) => x - y);
    ci[k] = a.length
      ? [a[Math.floor(0.025 * a.length)], a[Math.ceil(0.975 * a.length) - 1]]
      : [null, null];
  }
  return { ...point, ci, tasks: cells.length };
}

export function score(yRows, hRows, fRows, { size } = {}) {
  const y = byTask(yRows);
  const h = byTask(hRows);
  const f = byTask(fRows);
  const tasks = [...y.keys()].filter((t) => h.has(t)).sort();
  const fCoversSet = tasks.every((t) => f.has(t));
  const hard = hardTasks(h, tasks);
  const second = Array.from({ length: HALF }, (_, i) => HALF + i);
  const all = Array.from({ length: 2 * HALF }, (_, i) => i);
  const cells = (ts, seeds) =>
    ts.map((t) => ({ task: t, y: cell(y, t, seeds), h: cell(h, t, seeds), f: cell(f, t, seeds) }));
  const hardM = measure(cells(hard, second));
  const wholeM = measure(cells(tasks, all));
  const verdict = (ok) => (ok ? "met" : "not met");
  const subsetBars = (m, n) =>
    n < MIN_HARD
      ? { "1a": "too few to read", "1c": "too few to read", "1d": "too few to read" }
      : m.yMinusF === null
        ? { "1a": "no frontier rows", "1c": "no frontier rows", "1d": verdict(m.yMinusH > 0) }
        : {
            "1a": verdict(m.ci.yMinusF[0] >= -0.05),
            "1c": verdict(m.costRatio >= 5 && m.ci.costRatio[0] >= 3),
            "1d": verdict(m.yMinusH > 0),
          };
  const bars = {
    "1b": fCoversSet
      ? verdict(wholeM.ci.yMinusF[0] >= -0.05)
      : "dropped for the frontier arm (the steward, 07:26 UTC 12-31)",
    failsAlone: subsetBars(hardM, hard.length),
  };
  if (!fCoversSet)
    Object.assign(wholeM, { fRate: null, yMinusF: null, costRatio: null, fPerPass: null });
  const out = { tasks, hard, hardSubset: hardM, wholeSet: wholeM, bars };
  if (size) {
    const big = size.filter((t) => tasks.includes(t));
    const sizeM = measure(cells(big, all));
    Object.assign(out, { size40: big, size40Subset: sizeM });
    bars.size40 = subsetBars(sizeM, big.length);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const [yP, hP, fP] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!fP) {
    console.error("usage: score.mjs <H+y.jsonl> <H.jsonl> <F.jsonl> [--json out.json]");
    process.exit(2);
  }
  const opt = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  let size;
  if (opt("--tasks")) {
    const { tasks } = await import(new URL(opt("--tasks"), `file://${process.cwd()}/`).href);
    const rows = JSON.parse(
      readFileSync(opt("--readable") ?? "bench/starter-pack/readable.json", "utf8"),
    ).rows;
    size = sizeTasks(tasks, rows);
  }
  const out = score(readRows(yP), readRows(hP), readRows(fP), { size });
  const j = process.argv.indexOf("--json");
  if (j > 0) writeFileSync(process.argv[j + 1], `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 2));
}
