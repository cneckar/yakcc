#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// #2457 point 6: a benchmark's spend through the collector's own code path. Each row is priced by
// @yakcc/contracts' modelUsageDollars (or sessionDollars over its usage), the functions a
// collector applies to a field `session.end`, and the arms are compared by spendRatio: total
// over total, scaled by session counts, with a 95% interval over whole tasks. Beside it, the same
// ratio over Claude Code's own `dollars`, so any gap between the two prices shows.
//
//   node scripts/spend-report.mjs <rows.jsonl>... --arms yakcc,plain [--by task] [--json]
//
// Needs packages/contracts built (pnpm -s build).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const { modelUsageDollars, sessionDollars, spendRatio, usageSpend } = await import(
  join(repo, "packages/contracts/dist/index.js")
);

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const files = argv.filter(
  (a, i) => !a.startsWith("--") && !["--arms", "--by"].includes(argv[i - 1] ?? ""),
);
const [armA, armB] = String(opt("arms", "yakcc,plain")).split(",");
const by = opt("by", "task");

const rows = [];
for (const f of files)
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // A torn last line of a run in progress.
    }
  }

/** A row's dollars at the collector's prices; undefined when it has no usage or an unpriced model. */
function rowDollars(r) {
  return modelUsageDollars(r.modelUsage) ?? sessionDollars(usageSpend(r.usage, r.model));
}

const points = { a: [], b: [], aClient: [], bClient: [] };
let unpriced = 0;
let agree = 0;
for (const r of rows) {
  const side = r.arm === armA ? "a" : r.arm === armB ? "b" : undefined;
  if (side === undefined) continue;
  const d = rowDollars(r);
  if (d === undefined) {
    unpriced++;
    continue;
  }
  if (typeof r.dollars === "number" && Math.abs(d - r.dollars) <= 0.001 * r.dollars) agree++;
  const group = String(r[by]);
  points[side].push({ dollars: d, group });
  if (typeof r.dollars === "number") points[`${side}Client`].push({ dollars: r.dollars, group });
}
const collector = spendRatio(points.a, points.b);
const client = spendRatio(points.aClient, points.bClient);
const out = {
  arms: [armA, armB],
  resampledBy: by,
  collector,
  claudeCode: client,
  priced: points.a.length + points.b.length,
  unpriced,
  agreeWithin0_1pct: agree,
};
if (argv.includes("--json")) console.log(JSON.stringify(out, null, 2));
else {
  const f = (r) =>
    r.ratio === null
      ? "n/a"
      : `${r.ratio.toFixed(3)} [${r.ci95?.[0].toFixed(3)}, ${r.ci95?.[1].toFixed(3)}]`;
  console.log(
    `${armA} over ${armB}, sessions ${collector.sessions.join(" / ")}, interval over ${collector.resampled === "groups" ? `${by}s` : "sessions"}`,
  );
  console.log(
    `  collector's prices: ${f(collector)}   ($${collector.dollars[0].toFixed(2)} / $${collector.dollars[1].toFixed(2)})`,
  );
  console.log(
    `  Claude Code's own:  ${f(client)}   ($${client.dollars[0].toFixed(2)} / $${client.dollars[1].toFixed(2)})`,
  );
  console.log(
    `  ${agree} of ${out.priced} sessions priced within 0.1% of Claude Code's; ${unpriced} unpriced`,
  );
}
