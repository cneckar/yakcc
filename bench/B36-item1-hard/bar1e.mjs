// SPDX-License-Identifier: Apache-2.0
// Item 1's bar 1e (#2876, the steward, 18:26 UTC 01-01), fixed here before any session runs:
//   "small with yakcc against small plain with the web: pass not lower, and median minutes and dollars per
//   correct answer both lower, each with its interval."
// Read on the hard tasks, seeds 15-29, as B32's 1d is (bench/B32-frontier-cost/score.mjs):
//   - pass: the pooled rate over the hard tasks; "not lower" is the point estimate of H+y - H >= 0, as 1d reads
//     its point estimate;
//   - per correct answer, per task and arm: the task's session minutes (or dollars) summed over its seeds,
//     divided by its passes; a task an arm never passed costs Infinity for that arm;
//   - "median": the median over the hard tasks of that per-task figure, per arm; "lower" is the point
//     estimate of median(H+y) / median(H) < 1;
//   - every interval: paired bootstrap over tasks, 4000 resamples, seeded 2876, 95%, as B32's;
//   - fewer than 3 hard tasks reads "too few to read" (B32's MIN_HARD).
// What a session shipped (dependencies added, packages installed, files downloaded: B18's row fields) and how
// many ran out of time are reported beside the bar, per arm, not part of it.
//   node bench/B36-item1-hard/bar1e.mjs <H+y.jsonl> <H.jsonl> --hard <hard.json> [--json out.json]
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { HALF, MIN_HARD, RESAMPLES, readRows } from "../B32-frontier-cost/score.mjs";

const SEEDS = Array.from({ length: HALF }, (_, i) => HALF + i);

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

function median(xs) {
  const a = [...xs].sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  if (a.length % 2) return a[m];
  // With Infinity on one side of the middle, the median is Infinity, not NaN.
  return a[m - 1] === a[m] ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Per task and arm: passes, sessions, minutes and dollars over seeds 15-29. */
export function cells(yRows, hRows, hard) {
  const cell = (rows, task) => {
    const rs = rows.filter((r) => r.task === task && SEEDS.includes(r.seed));
    return {
      p: rs.filter((r) => r.pass).length,
      n: rs.length,
      min: rs.reduce((s, r) => s + (r.ms ?? 0) / 60000, 0),
      usd: rs.reduce((s, r) => s + (r.dollars ?? 0), 0),
    };
  };
  return hard.map((task) => ({ task, y: cell(yRows, task), h: cell(hRows, task) }));
}

const perCorrect = (c, k) => (c.p ? c[k] / c.p : Number.POSITIVE_INFINITY);

function stats(cs) {
  const sum = (arm, k) => cs.reduce((s, c) => s + c[arm][k], 0);
  const rate = (arm) => (sum(arm, "n") ? sum(arm, "p") / sum(arm, "n") : null);
  const ratio = (k) => {
    const y = median(cs.map((c) => perCorrect(c.y, k)));
    const h = median(cs.map((c) => perCorrect(c.h, k)));
    if (y === null || h === null) return null;
    if (h === Number.POSITIVE_INFINITY) return y === Number.POSITIVE_INFINITY ? 1 : 0;
    return y / h;
  };
  return {
    yRate: rate("y"),
    hRate: rate("h"),
    yMinusH: rate("y") === null || rate("h") === null ? null : rate("y") - rate("h"),
    yMedianMinutes: median(cs.map((c) => perCorrect(c.y, "min"))),
    hMedianMinutes: median(cs.map((c) => perCorrect(c.h, "min"))),
    minutesRatio: ratio("min"),
    yMedianDollars: median(cs.map((c) => perCorrect(c.y, "usd"))),
    hMedianDollars: median(cs.map((c) => perCorrect(c.h, "usd"))),
    dollarsRatio: ratio("usd"),
  };
}

/** Bar 1e on the hard tasks. */
export function bar1e(yRows, hRows, hard, seed = 2876) {
  const cs = cells(yRows, hRows, hard);
  const point = stats(cs);
  const keys = ["yMinusH", "minutesRatio", "dollarsRatio"];
  const draws = Object.fromEntries(keys.map((k) => [k, []]));
  const r = rng(seed);
  for (let i = 0; i < RESAMPLES && cs.length; i++) {
    const st = stats(cs.map(() => cs[Math.floor(r() * cs.length)]));
    for (const k of keys) draws[k].push(st[k]);
  }
  const ci = {};
  for (const k of keys) {
    const a = draws[k].filter((x) => x !== null && !Number.isNaN(x)).sort((p, q) => p - q);
    ci[k] = a.length
      ? [a[Math.floor(0.025 * a.length)], a[Math.ceil(0.975 * a.length) - 1]]
      : [null, null];
  }
  const verdict = (ok) => (ok ? "met" : "not met");
  const bar =
    hard.length < MIN_HARD
      ? "too few to read"
      : verdict(point.yMinusH >= 0 && point.minutesRatio < 1 && point.dollarsRatio < 1);
  return {
    bar,
    parts: {
      pass: point.yMinusH >= 0,
      minutes: point.minutesRatio < 1,
      dollars: point.dollarsRatio < 1,
    },
    ...point,
    ci,
    tasks: cs.length,
  };
}

/** Reported beside 1e: per arm, time-outs and what sessions shipped (B18's row fields, #2944). */
export function beside(rows, hard) {
  const rs = rows.filter((r) => hard.includes(r.task) && SEEDS.includes(r.seed));
  return {
    sessions: rs.length,
    timedOut: rs.filter((r) => r.timedOut).length,
    addedDependency: rs.filter(
      (r) => r.depsAdded?.length || r.nodeModulesPackages || r.imports?.length,
    ).length,
    leftFiles: rs.filter((r) => r.extraFiles).length,
    lookedOutside: rs.filter((r) => r.outsideLooks?.length).length,
    medianSolutionBytes: median(rs.map((r) => r.solutionBytes ?? 0)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const [yP, hP] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!hP || !opt("--hard")) {
    console.error("usage: bar1e.mjs <H+y.jsonl> <H.jsonl> --hard <hard.json> [--json out.json]");
    process.exit(2);
  }
  const hard = JSON.parse(readFileSync(opt("--hard"), "utf8")).hard;
  const y = readRows(yP);
  const h = readRows(hP);
  const out = { "1e": bar1e(y, h, hard), beside: { hy: beside(y, hard), h: beside(h, hard) } };
  if (opt("--json")) writeFileSync(opt("--json"), `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 2));
}
