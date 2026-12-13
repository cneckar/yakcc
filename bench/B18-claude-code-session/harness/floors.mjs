#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Lab floors for the drift rule and the arm comparison (#2034, DEC-FIELD-FEEDBACK-001): each north
// star's run-to-run spread over B18 runs of one configuration (the same build, prompt, index and
// model), as `funnelReport` computes it from the sessions' funnel events.
//   node harness/floors.mjs results/<run>.jsonl results/<run>.jsonl ... [--out results/lab-floors.json]
// The spread is the range (largest minus smallest) of the runs' values: for a share, in the share;
// for a mean, as a fraction of the runs' average, which is how `drift` reads a mean's floor. A
// metric with no value in some run, or the same value in every run, gets no floor here (a range
// of zero over a few runs measures nothing), so it keeps its default.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { funnelReport, sessionsFromEnvelopes, METRICS } = await import(
  join(repo, "packages", "contracts", "dist", "index.js")
);

const argv = process.argv.slice(2);
const outAt = argv.indexOf("--out");
const out = outAt >= 0 ? argv[outAt + 1] : undefined;
const files = argv.filter((a, i) => !a.startsWith("--") && i !== outAt + 1);
if (files.length < 2) {
  console.error("give two or more runs of one configuration");
  process.exit(2);
}

const runs = files.map((f) => {
  const rows = readFileSync(f, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((r) => r.arm === "yakcc" && Array.isArray(r.funnel));
  return {
    run: basename(f).replace(/\.jsonl$/, ""),
    report: funnelReport(sessionsFromEnvelopes(rows.flatMap((r) => r.funnel))),
  };
});

const floors = {};
const values = {};
for (const m of METRICS) {
  const vs = runs.map((r) => r.report.metrics[m.id]?.value ?? null);
  values[m.id] = vs;
  if (vs.some((v) => v === null || !Number.isFinite(v))) continue;
  const range = Math.max(...vs) - Math.min(...vs);
  if (range === 0) continue;
  const avg = vs.reduce((s, v) => s + v, 0) / vs.length;
  const floor = m.kind === "mean" ? (avg === 0 ? null : range / Math.abs(avg)) : range;
  if (floor === null) continue;
  floors[m.id] = { kind: m.kind, floor: Number(floor.toFixed(4)) };
}

const result = {
  runs: runs.map((r) => r.run),
  sessions: runs.map((r) => r.report.sessions),
  floors,
  values,
};
console.log(JSON.stringify(result, null, 2));
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
