#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 analysis: the protocol's own report per arm (`yakcc bench b3 report`), and from the rows and
// the telemetry: the hook's outcomes, the narrow count (edits substituted), hit rate by task source,
// and each arm's dollars and turns (the token-spend delta of PROTOCOL.md §5).
//
//   node harness/analyze.mjs [--rows results/<model>.jsonl] [--telemetry /tmp/yakcc-b3/telemetry-run1]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const rowsFile = resolve(arg("rows", join(bench, "results", "claude-haiku-5-5.jsonl")));
const telemetryRoot = resolve(arg("telemetry", "/tmp/yakcc-b3/telemetry-run1"));
const cli = join(repo, "packages", "cli", "dist", "bin.js");

const rows = readFileSync(rowsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));

function report(arm) {
  const env = { ...process.env, YAKCC_TELEMETRY_DIR: join(telemetryRoot, arm) };
  const args = [cli, "bench", "b3", "report", "--sprint", arm, "--tasks", join(bench, "tasks.csv")];
  const text = execFileSync(process.execPath, args, { env, encoding: "utf8" });
  const json = JSON.parse(
    execFileSync(process.execPath, [...args, "--json"], { env, encoding: "utf8" }),
  );
  return { text, json };
}

/** The arm's north stars from its funnel events, by the field's own command (#2032). */
function northStars(arm) {
  const env = { ...process.env, YAKCC_TELEMETRY_DIR: join(telemetryRoot, arm) };
  const j = JSON.parse(
    execFileSync(process.execPath, [cli, "stats", "--funnel", "--json"], { env, encoding: "utf8" }),
  );
  return j.groups[0].report;
}

function outcomes(arm) {
  const dir = join(telemetryRoot, arm);
  const counts = {};
  if (!existsSync(dir)) return counts;
  for (const f of readdirSync(dir))
    if (f.endsWith(".jsonl"))
      for (const line of readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean)) {
        const e = JSON.parse(line);
        counts[e.outcome] = (counts[e.outcome] ?? 0) + 1;
      }
  return counts;
}

const sum = (rs, f) => rs.reduce((s, r) => s + (f(r) ?? 0), 0);
const out = { rows: rowsFile, arms: {} };
for (const arm of ["b3-on", "b3-off"]) {
  const rs = rows.filter((r) => r.arm === arm);
  if (rs.length === 0) continue;
  const bySource = {};
  for (const source of ["issue", "pull-request"]) {
    const s = rs.filter((r) => r.source === source);
    bySource[source] = {
      n: s.length,
      hookEvents: sum(s, (r) => r.hookEvents),
      registryHits: sum(s, (r) => r.registryHits),
    };
  }
  const r = report(arm);
  console.log(`== ${arm}\n${r.text}`);
  out.arms[arm] = {
    n: rs.length,
    report: r.json,
    hookOutcomes: outcomes(arm),
    northStars: northStars(arm),
    hookEvents: sum(rs, (x) => x.hookEvents),
    registryHits: sum(rs, (x) => x.registryHits),
    substituted: sum(rs, (x) => x.substituted),
    sessionsWithEdits: rs.filter((x) => x.changedFiles > 0).length,
    sessionsCallingYakcc: rs.filter((x) => x.yakccCalls > 0).length,
    bySource,
    dollars: sum(rs, (x) => x.dollars),
    meanTurns: sum(rs, (x) => x.turns) / rs.length,
    maxTurnsReached: rs.filter((x) => x.status === "error_max_turns").length,
    markerErrors: rs.filter((x) => x.markerErrors?.length).length,
  };
}
const on = out.arms["b3-on"];
const off = out.arms["b3-off"];
if (on && off) out.dollarRatio = on.dollars / off.dollars;
const file = rowsFile.replace(/\.jsonl$/, ".analysis.json");
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
const brief = Object.fromEntries(
  Object.entries(out.arms).map(([k, v]) => [k, { ...v, report: undefined }]),
);
console.log(JSON.stringify({ ...brief, dollarRatio: out.dollarRatio }, null, 2));
