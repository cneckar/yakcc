#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// #2457 point 6: a benchmark's spend through the collector's own code path. Each row is priced by
// @yakcc/contracts' modelUsageDollars (or sessionDollars over its usage), the functions a
// collector applies to a field `session.end`, and the arms are compared by spendRatio: total
// over total, scaled by session counts, with a 95% interval over whole tasks. Beside it, the same
// ratio over Claude Code's own `dollars`, so any gap between the two prices shows.
//
// A row's usage is a session total, so it cannot show which requests were over 100k tokens of
// context and billed at the long-context rate (#2489). With --transcripts, each row is matched to
// its Claude Code transcript in that directory or one level down (e.g. ~/.claude/projects): by
// its `sessionId` when it has one, otherwise by its exact token totals. A matched row is priced
// from the transcript, as a collector prices a field `session.end` (steward 12-23 23:40). Rows
// with no single match keep the usage price; both prices are then also compared over the matched
// sessions alone, which is the agreement the field depends on.
//
//   node scripts/spend-report.mjs <rows.jsonl>... --arms yakcc,plain [--by task]
//     [--transcripts <dir>] [--json]
//
// Needs packages/contracts built (pnpm -s build).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const { modelUsageDollars, sessionDollars, spendRatio, transcriptSpend, usageSpend } = await import(
  join(repo, "packages/contracts/dist/index.js")
);

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const files = argv.filter(
  (a, i) => !a.startsWith("--") && !["--arms", "--by", "--transcripts"].includes(argv[i - 1] ?? ""),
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

/** Token totals that identify a session: input, output, cache reads, cache writes. */
const totalsKey = (input, output, read, write) => [input, output, read, write].join("/");

/** Each transcript's spend under the directory (its files and its subdirectories' files), by totals. */
function transcriptIndex(dir) {
  const index = new Map();
  const add = (path) => {
    const id = path.slice(path.lastIndexOf("/") + 1, -".jsonl".length);
    let s;
    try {
      s = transcriptSpend(readFileSync(path, "utf8"));
    } catch {
      return;
    }
    if (!s.usageKnown) return;
    const k = totalsKey(s.inputTokens, s.outputTokens, s.cacheReadTokens, s.cacheWriteTokens);
    index.set(k, [...(index.get(k) ?? []), s]);
    index.set(`id:${id}`, [s]);
  };
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith(".jsonl")) add(join(dir, e.name));
    else if (e.isDirectory())
      for (const f of readdirSync(join(dir, e.name)))
        if (f.endsWith(".jsonl")) add(join(dir, e.name, f));
  }
  return index;
}
const transcriptsDir = opt("transcripts", undefined);
const transcripts = transcriptsDir === undefined ? undefined : transcriptIndex(transcriptsDir);
let fromTranscripts = 0;

/** A row's dollars at the collector's prices; undefined when it has no usage or an unpriced model. */
function rowDollars(r) {
  const u = r.usage ?? {};
  const hit =
    (typeof r.sessionId === "string" ? transcripts?.get(`id:${r.sessionId}`) : undefined) ??
    transcripts?.get(
      totalsKey(
        u.input_tokens,
        u.output_tokens,
        u.cache_read_input_tokens,
        u.cache_creation_input_tokens,
      ),
    );
  if (hit?.length === 1) {
    const d = sessionDollars(hit[0]);
    if (d !== undefined) return { dollars: d, transcript: true };
  }
  const d = modelUsageDollars(r.modelUsage) ?? sessionDollars(usageSpend(r.usage, r.model));
  return d === undefined ? undefined : { dollars: d, transcript: false };
}

const points = { a: [], b: [], aClient: [], bClient: [] };
const matched = { a: [], b: [], aClient: [], bClient: [] };
let unpriced = 0;
let agree = 0;
for (const r of rows) {
  const side = r.arm === armA ? "a" : r.arm === armB ? "b" : undefined;
  if (side === undefined) continue;
  const priced = rowDollars(r);
  const d = priced?.dollars;
  if (d === undefined) {
    unpriced++;
    continue;
  }
  if (typeof r.dollars === "number" && Math.abs(d - r.dollars) <= 0.001 * r.dollars) agree++;
  const group = String(r[by]);
  points[side].push({ dollars: d, group });
  if (typeof r.dollars === "number") points[`${side}Client`].push({ dollars: r.dollars, group });
  if (priced.transcript && typeof r.dollars === "number") {
    fromTranscripts++;
    matched[side].push({ dollars: d, group });
    matched[`${side}Client`].push({ dollars: r.dollars, group });
  }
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
  ...(transcripts === undefined
    ? {}
    : {
        fromTranscripts,
        matchedOnly: {
          collector: spendRatio(matched.a, matched.b),
          claudeCode: spendRatio(matched.aClient, matched.bClient),
        },
      }),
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
  if (out.matchedOnly !== undefined) {
    const m = out.matchedOnly;
    console.log(
      `  ${fromTranscripts} of ${out.priced} priced from their transcripts (long-context rate included); the rest from usage totals`,
    );
    console.log(
      `  over those ${fromTranscripts} alone: collector ${f(m.collector)} ($${m.collector.dollars[0].toFixed(2)} / $${m.collector.dollars[1].toFixed(2)}), Claude Code ${f(m.claudeCode)} ($${m.claudeCode.dollars[0].toFixed(2)} / $${m.claudeCode.dollars[1].toFixed(2)})`,
    );
  }
}
