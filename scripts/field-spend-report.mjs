#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The field's spend report (#2457, #2035): total spend of sessions yakcc ran in over total spend
// of the holdout sessions, per session, from the funnel envelopes a collector keeps
// (@yakcc/contracts' fieldSpendReport, DEC-FIELD-SPEND-REPORT-001). The same pricing as
// scripts/spend-report.mjs gives a benchmark's rows.
//
//   node scripts/field-spend-report.mjs <dir-or-file>... [--since YYYY-MM-DD] [--until YYYY-MM-DD]
//     [--json] [--resamples N] [--atoms N]
//
// A directory is read to any depth. A `.json` file is one envelope; a `.jsonl` file is one a line.
// --since and --until keep envelopes emitted on or after, and before, that UTC day. An object
// that is not a valid version-3 envelope is counted and skipped. --atoms N (default 25, 0 for
// none) lists the registry roots sessions kept most (DEC-FIELD-ATOM-USE-001).
//
// Needs packages/contracts built (pnpm -s build).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const { atomUseReport, fieldSpendReport, validateFunnelEnvelope } = await import(
  join(repo, "packages/contracts/dist/index.js")
);

const argv = process.argv.slice(2);
const VALUED = ["--since", "--until", "--resamples", "--atoms"];
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const paths = argv.filter((a, i) => !a.startsWith("--") && !VALUED.includes(argv[i - 1] ?? ""));
if (paths.length === 0) {
  console.error(
    "usage: field-spend-report.mjs <dir-or-file>... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json] [--resamples N] [--atoms N]",
  );
  process.exit(2);
}
const day = (k) => {
  const v = opt(k);
  if (v === undefined) return undefined;
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(t)) {
    console.error(`${k} ${v}: expected YYYY-MM-DD`);
    process.exit(2);
  }
  return t;
};
const since = day("--since");
const until = day("--until");

const files = [];
const walk = (p) => {
  const s = statSync(p);
  if (s.isDirectory()) for (const e of readdirSync(p).sort()) walk(join(p, e));
  else if (p.endsWith(".json") || p.endsWith(".jsonl")) files.push(p);
};
for (const p of paths) walk(p);

const envelopes = [];
let skipped = 0;
let outside = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const chunks = f.endsWith(".jsonl") ? text.split("\n").filter((l) => l.trim() !== "") : [text];
  for (const chunk of chunks) {
    let o;
    try {
      o = JSON.parse(chunk);
    } catch {
      skipped += 1;
      continue;
    }
    if (!validateFunnelEnvelope(o).ok) {
      skipped += 1;
      continue;
    }
    if (
      (since !== undefined && o.emittedAt < since) ||
      (until !== undefined && o.emittedAt >= until)
    ) {
      outside += 1;
      continue;
    }
    envelopes.push(o);
  }
}

const resamples = opt("--resamples");
const report = fieldSpendReport(envelopes, resamples ? { resamples: Number(resamples) } : {});
const read = { files: files.length, envelopes: envelopes.length, skipped, outside };

const atoms = atomUseReport(envelopes);
const atomRows = opt("--atoms") === undefined ? 25 : Number(opt("--atoms"));

if (argv.includes("--json")) {
  console.log(JSON.stringify({ read, report, atoms }, null, 2));
  process.exit(0);
}

const usd = (x) => `$${x.toFixed(2)}`;
const ratioText = (r) =>
  r.ratio === null
    ? "no ratio (one side has no priced session)"
    : `${r.ratio.toFixed(3)}${r.ci95 ? ` [${r.ci95[0].toFixed(3)}, ${r.ci95[1].toFixed(3)}]` : ""}`;
const side = (name, s) =>
  `| ${name} | ${s.sessions} | ${s.priced} | ${s.noUsage} | ${s.unpricedModel} | ${usd(s.dollars)} | ${s.priced ? usd(s.dollars / s.priced) : "–"} | ${s.linesWritten} |`;
const out = [];
out.push("# Spend in the field: with yakcc over without");
out.push("");
out.push(
  `Read ${read.envelopes} envelopes from ${read.files} files (${read.skipped} not valid envelopes, ${read.outside} outside the dates): ${report.sessions} sessions.`,
);
out.push("");
out.push(
  `**Total spend with yakcc over total spend without, per session: ${ratioText(report.ratio)}**${report.ratio.ratio === null ? "" : ` (95% interval over ${report.ratio.resampled === "groups" ? "projects" : "sessions"}; below 1, yakcc saves)`}.`,
);
out.push("");
out.push(
  "| Side | Sessions | Priced | No usage | Model with no price | Dollars | Per priced session | Lines written |",
);
out.push("|---|---:|---:|---:|---:|---:|---:|---:|");
out.push(side("yakcc", report.yakcc));
out.push(side("holdout", report.holdout));
out.push("");
const share = report.holdoutShare;
out.push(
  `Holdout share: ${share.observed === null ? "–" : share.observed.toFixed(3)} observed, ${share.configured} configured.`,
);
const c = report.clientCostCheck;
out.push(
  `Collector's dollars over the client's own total, on the ${c.sessions} sessions that state both: ${c.ratio === null ? "–" : c.ratio.toFixed(3)} (${usd(c.collector)} over ${usd(c.client)}).`,
);
out.push(
  `Sessions with a long request priced at the base rate (their price is a floor): ${report.longContextUnpriced}.`,
);
out.push(
  `Reuse on the yakcc side: sessions that kept a fetched module ${report.reuse.sessionsKeeping}; fetches kept ${report.reuse.fetchedKept}, removed ${report.reuse.fetchedRemoved}.`,
);
for (const [title, slices] of [
  ["By model", report.byModel],
  ["By CLI version", report.byCliVersion],
  ["By rules revision", report.byPromptRevision],
]) {
  out.push("");
  out.push(`## ${title}`);
  out.push("");
  out.push("| | yakcc sessions | holdout sessions | Ratio [95%] |");
  out.push("|---|---:|---:|---|");
  for (const s of slices)
    out.push(
      `| ${s.key} | ${s.ratio.sessions[0]} | ${s.ratio.sessions[1]} | ${ratioText(s.ratio)} |`,
    );
}
if (atomRows > 0) {
  out.push("");
  out.push("## Atoms kept most");
  out.push("");
  out.push(
    `${atoms.atoms.length} registry roots appear in ${atoms.sessions} sessions (the holdout left out). Each count is of sessions; a root is ranked by the sessions that ended with it in the code and called.`,
  );
  out.push("");
  out.push(
    "| Root | Kept | Unchanged | Projects | Fetched | Removed | Decided by a search | Project types |",
  );
  out.push("|---|---:|---:|---:|---:|---:|---:|---|");
  for (const a of atoms.atoms.slice(0, atomRows))
    out.push(
      `| \`${a.root}\` | ${a.kept} | ${a.keptUnchanged} | ${a.projects} | ${a.fetched} | ${a.removed} | ${a.decided} | ${a.projectTypes.join(", ") || "–"} |`,
    );
  if (atoms.atoms.length > atomRows)
    out.push(`| … ${atoms.atoms.length - atomRows} more | | | | | | | |`);
  out.push("");
  out.push(
    `Roots shaved from the user's own code (counted, never named): fetched in ${atoms.own.fetched} sessions, kept in ${atoms.own.kept}.`,
  );
}
console.log(out.join("\n"));
