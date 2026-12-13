#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B18 analysis: the README's bars, from a results file.
//   node harness/analyze.mjs results/<model>.jsonl [--boot 4000]
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
// The north stars as the field computes them (#2032), over the funnel events each session recorded.
const { funnelReport, sessionsFromEnvelopes } = await import(
  join(repo, "packages", "contracts", "dist", "index.js")
);

/** The yakcc arm's north stars, from the rows that recorded funnel events (runs since #2032). */
export function northStars(rows) {
  const recorded = rows.filter((r) => r.arm === "yakcc" && Array.isArray(r.funnel));
  const report = funnelReport(sessionsFromEnvelopes(recorded.flatMap((r) => r.funnel)));
  return { rows: recorded.length, ...report };
}

/** A seeded generator, so the interval is the same on every run of the same rows. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const perPass = (rows) => {
  const p = rows.filter((r) => r.pass).length;
  return p ? rows.reduce((s, r) => s + (r.dollars ?? 0), 0) / p : Number.POSITIVE_INFINITY;
};
const mean = (rows, f) => rows.reduce((s, r) => s + f(r), 0) / rows.length;

/** Ratio of yakcc to plain dollars per passing session, with a bootstrap over tasks. */
export function costRatio(rows, { boot = 4000, seed = 1 } = {}) {
  const tasks = [...new Set(rows.map((r) => r.task))];
  const by = new Map(tasks.map((t) => [t, rows.filter((r) => r.task === t)]));
  const ratio = (ts) => {
    const pick = ts.flatMap((t) => by.get(t));
    return (
      perPass(pick.filter((r) => r.arm === "yakcc")) /
      perPass(pick.filter((r) => r.arm === "plain"))
    );
  };
  const r = rng(seed);
  const xs = [];
  for (let b = 0; b < boot; b++)
    xs.push(
      ratio(Array.from({ length: tasks.length }, () => tasks[Math.floor(r() * tasks.length)])),
    );
  xs.sort((a, b) => a - b);
  return {
    ratio: ratio(tasks),
    lo: xs[Math.floor(boot * 0.025)],
    hi: xs[Math.floor(boot * 0.975)],
  };
}

export function analyze(rows) {
  const arm = (a, f = () => true) => rows.filter((r) => r.arm === a && f(r));
  const small = (r) => r.size === "small";
  const big = (r) => r.size !== "small";
  const pass = (rs) => (rs.length ? rs.filter((r) => r.pass).length / rs.length : null);
  const h1 = { plain: pass(arm("plain")), yakcc: pass(arm("yakcc")) };
  const h2 = costRatio(rows);
  const h3 = mean(arm("yakcc", big), (r) => (r.fetchedTarget ? 1 : 0));
  const smallCost =
    mean(arm("yakcc", small), (r) => r.dollars) / mean(arm("plain", small), (r) => r.dollars);
  const yk = arm("yakcc");
  const mechanics = {
    mcpConnected: yk.filter((r) => r.mcp.includes("yakcc:connected")).length,
    hookFailures: yk.reduce((s, r) => s + r.hookFailures, 0),
    runs: yk.length,
  };
  const perTask = [...new Set(rows.map((r) => r.task))].map((t) => {
    const o = { task: t, size: rows.find((r) => r.task === t).size };
    for (const a of ["plain", "yakcc"]) {
      const rs = arm(a, (r) => r.task === t);
      o[a] = {
        pass: pass(rs),
        dollars: rs.length ? mean(rs, (r) => r.dollars ?? 0) : null,
        lines: rs.length ? mean(rs, (r) => r.solutionLines) : null,
        fetchedTarget: rs.length ? mean(rs, (r) => (r.fetchedTarget ? 1 : 0)) : null,
        shown: rs.length ? mean(rs, (r) => (r.shown ? 1 : 0)) : null,
      };
    }
    return o;
  });
  return {
    H1: { ...h1, holds: h1.yakcc >= h1.plain - 0.05 },
    H2: { ...h2, holds: h2.ratio <= 1 },
    H3: { fetchedTargetLarge: h3, holds: h3 >= 0.4 },
    H4: { smallCostRatio: smallCost, holds: smallCost <= 1.2 },
    mechanics: {
      ...mechanics,
      holds: mechanics.mcpConnected === mechanics.runs && mechanics.hookFailures === 0,
    },
    perTask,
    northStars: northStars(rows),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  const rows = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  console.log(JSON.stringify(analyze(rows), null, 2));
}
