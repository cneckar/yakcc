#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B3 ask 3, measure 1 (#2000): does a "nearest sibling" search over the project's own source, given
// only the task's request text, put the code a class (c) task copied from in its top 3?
//
// The method was fixed before the first run and is run once; nothing here was tuned on the targets.
//   Regions: each non-test .ts file under packages/*/src at the task's parent, cut where a comment
//     or a top-level declaration starts after code; a region under 4 lines joins the next; a region
//     over 60 lines is cut into 60-line pieces.
//   Score: reciprocal-rank fusion (k = 60) of BM25 over identifier words (camelCase split, lower
//     case) and cosine similarity of local bge-small embeddings (query: the request text; region:
//     its file path and text).
//   Hit: a top-3 region overlaps a target range in results/run2/sibling-targets.json.
//
//   node harness/sibling.mjs [--out results/run2/sibling-measure1.json]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const out = resolve(bench, arg("out", "results/run2/sibling-measure1.json"));
const cacheFile = resolve(arg("cache", "/tmp/yakcc-b3/sibling-embed-cache.json"));

const { createLocalEmbeddingProvider } = await import(
  join(repo, "packages", "contracts", "dist", "index.js")
);
const embedder = createLocalEmbeddingProvider();

const targets = JSON.parse(
  readFileSync(join(bench, "results", "run2", "sibling-targets.json"), "utf8"),
).targets;
const tasksJson = JSON.parse(readFileSync(join(bench, "tasks.json"), "utf8"));
const tasks = (tasksJson.tasks ?? tasksJson).filter((t) => t.slug in targets);

const git = (args) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 30 });

const MIN = 4;
const MAX = 60;
const isComment = (s) => /^(\/\/|\/\*|\*)/.test(s.trim());
const isTopDecl = (s) =>
  /^(export\s+)?(async\s+)?(function|const|let|class|interface|type|enum)\b/.test(s);

/** Regions of one file: { file, start, end, text } with 1-based inclusive lines. */
export function regionsOf(file, text) {
  const lines = text.split("\n");
  const cuts = [0];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    const startsBlock = isComment(cur) || isTopDecl(cur);
    if (startsBlock && !isComment(prev) && prev.trim() !== "") cuts.push(i);
    else if (startsBlock && prev.trim() === "") cuts.push(i);
  }
  cuts.push(lines.length);
  let spans = [];
  for (let j = 0; j + 1 < cuts.length; j++) spans.push([cuts[j], cuts[j + 1]]);
  // A region under MIN lines joins the next.
  const merged = [];
  let carry;
  for (const [a, b] of spans) {
    const s = carry ?? a;
    if (b - s < MIN) {
      carry = s;
      continue;
    }
    merged.push([s, b]);
    carry = undefined;
  }
  if (carry !== undefined) merged.push([carry, lines.length]);
  spans = [];
  for (const [a, b] of merged)
    for (let s = a; s < b; s += MAX) spans.push([s, Math.min(b, s + MAX)]);
  return spans
    .map(([a, b]) => ({ file, start: a + 1, end: b, text: lines.slice(a, b).join("\n") }))
    .filter((r) => r.text.trim() !== "");
}

const words = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);

function bm25(regions, query) {
  const k1 = 1.2;
  const b = 0.75;
  const docs = regions.map((r) => words(r.text));
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length;
  const df = new Map();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const q = [...new Set(words(query))];
  const N = docs.length;
  return docs.map((d) => {
    const tf = new Map();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    let s = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const n = df.get(w) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * d.length) / avg));
    }
    return s;
  });
}

const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
async function embed(text) {
  const key = createHash("sha256").update(text).digest("hex");
  if (!cache[key]) cache[key] = Array.from(await embedder.embed(text));
  return cache[key];
}
const cos = (a, b) => {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return d / Math.sqrt(na * nb);
};
const ranks = (scores) => {
  const order = scores.map((s, i) => [s, i]).sort((x, y) => y[0] - x[0]);
  const r = new Array(scores.length);
  order.forEach(([, i], k) => {
    r[i] = k + 1;
  });
  return r;
};

const rows = [];
for (const t of tasks) {
  const files = git(["ls-tree", "-r", "--name-only", t.parent, "packages"])
    .split("\n")
    .filter((f) => /^packages\/[^/]+\/src\/.*\.ts$/.test(f))
    .filter((f) => !/\.(test|spec|d)\.ts$/.test(f) && !/\/(__tests__|test)\//.test(f));
  const regions = files.flatMap((f) => regionsOf(f, git(["show", `${t.parent}:${f}`])));
  const lex = bm25(regions, t.text);
  const q = await embed(t.text);
  const sem = [];
  for (const r of regions) sem.push(cos(q, await embed(`${r.file}\n${r.text}`)));
  const rl = ranks(lex);
  const rs = ranks(sem);
  const fused = regions.map((_, i) => 1 / (60 + rl[i]) + 1 / (60 + rs[i]));
  const top = ranks(fused)
    .map((rank, i) => [rank, i])
    .sort((a, b) => a[0] - b[0])
    .slice(0, 10)
    .map(([rank, i]) => ({
      rank,
      file: regions[i].file,
      lines: [regions[i].start, regions[i].end],
    }));
  const overlaps = (r) =>
    targets[t.slug].some(
      (g) => g.file === r.file && r.lines[0] <= g.lines[1] && g.lines[0] <= r.lines[1],
    );
  // The best-ranked region that overlaps a target, for the report (not the bar).
  const firstHit = ranks(fused)
    .map((rank, i) => [rank, i])
    .sort((a, b) => a[0] - b[0])
    .find(([, i]) =>
      overlaps({ file: regions[i].file, lines: [regions[i].start, regions[i].end] }),
    );
  const hit = top.slice(0, 3).some(overlaps);
  rows.push({ slug: t.slug, regions: regions.length, hit, targetRank: firstHit?.[0] ?? null, top });
  console.log(
    `${t.slug}: ${hit ? "HIT" : "miss"}  target's best rank ${firstHit?.[0]} of ${regions.length}`,
  );
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache));
}
const hits = rows.filter((r) => r.hit).length;
const summary = {
  measure: "top-3 overlap",
  bar: "≥ 4 of 7",
  hits,
  of: rows.length,
  pass: hits >= 4,
  rows,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
console.log(`hits ${hits} of ${rows.length} (bar ≥ 4): ${summary.pass ? "PASS" : "MISS"}`);
