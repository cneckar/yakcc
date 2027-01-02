// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/draw.mjs
//
// Draws the starter pack's candidate packages (cneckar/yakcc#2348, the release plan #2345): for
// each topic of the plan's four categories, the npm packages that do it, ranked by dependents.
// Written and run before any of them is shaved; nothing here reads a benchmark's tasks.
//
// The rule, per topic:
// - Candidates: the npm registry's own search for the topic's query (`/-/v1/search`, the first 50
//   results), in the registry's order.
// - A candidate qualifies when its latest version
//   - is under a permissive licence (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD,
//     Unlicense), the licence field of the version itself;
//   - has no runtime `dependencies` (the pack is dependency-free; an atom that needs another
//     package's code is that package's atom);
//   - is not deprecated, and is not a `@types/` package;
//   - names the topic: one of the topic's words is in its name, description or keywords (the
//     search's text match is loose; this keeps a popular unrelated package out).
// - The qualifying candidates are ranked by the registry's count of dependents (the search
//   result's `dependents`), most first, and the first TAKE of the topic are taken. A package taken
//   for an earlier topic is not taken again.
// Every package looked at is written to list.json with why it was taken or passed over.
//
// Item 1's draw by shape (cneckar/yakcc#2876, step 2): `--shapes 4,5` draws only the topics of
// shape-topics.json under those shapes, by the same rule, and appends them to list.json, leaving
// every topic already recorded as it is. A package the pack already took is not taken again.
//
// Usage: node bench/starter-pack/draw.mjs [--shapes <n,n>] (needs the npm registry)

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REGISTRY = "https://registry.npmjs.org";
const TAKE = 2;
const PERMISSIVE = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "Unlicense",
]);

/** The plan's categories and topics (#2345), each with its search query and the words that name it. */
const TOPICS = [
  ["validation", "email", "email validator", ["email"]],
  ["validation", "uuid", "uuid", ["uuid"]],
  ["validation", "ip-cidr", "ip address cidr", ["ip", "cidr", "ipv4", "ipv6"]],
  ["validation", "semver", "semver", ["semver", "version"]],
  ["validation", "cron", "cron expression parser", ["cron"]],
  ["validation", "slug", "slugify", ["slug", "slugify"]],
  ["parsers", "csv", "csv parse", ["csv"]],
  ["parsers", "ini", "ini parser", ["ini"]],
  ["parsers", "query-string", "query string parse stringify", ["query", "querystring", "qs"]],
  [
    "parsers",
    "canonical-json",
    "canonical json stable stringify",
    ["canonical", "stable", "deterministic"],
  ],
  ["parsers", "cookie", "cookie parse serialize", ["cookie"]],
  ["parsers", "duration", "duration parse milliseconds", ["duration", "ms", "milliseconds"]],
  ["parsers", "byte-size", "bytes size format parse", ["bytes", "byte", "size", "filesize"]],
  ["hashing", "crc32", "crc32", ["crc", "crc32"]],
  ["hashing", "fnv", "fnv hash", ["fnv"]],
  ["hashing", "xxhash", "xxhash", ["xxhash", "xxh"]],
  ["hashing", "base64url", "base64url", ["base64url", "base64"]],
  ["hashing", "hex", "hex encode decode", ["hex"]],
  [
    "hashing",
    "constant-time",
    "timing safe compare",
    ["timing", "constant", "safe-compare", "timingsafe"],
  ],
  ["hashing", "utf8", "utf8 encode decode", ["utf8", "utf-8"]],
  ["reliability", "backoff", "exponential backoff jitter", ["backoff", "retry"]],
  ["reliability", "token-bucket", "token bucket rate limit", ["token", "bucket", "rate"]],
  ["reliability", "toposort", "topological sort", ["topological", "toposort", "topo"]],
  ["reliability", "lru", "lru cache", ["lru"]],
  ["reliability", "diff", "deep object diff", ["diff"]],
  ["reliability", "deep-merge", "deep merge", ["merge"]],
  ["reliability", "glob", "glob match minimatch", ["glob", "match", "wildcard"]],
  ["reliability", "path-match", "path to regexp route match", ["path", "route", "regexp"]],
];

const getJson = async (url) => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { headers: { accept: "application/json" } });
    if (r.ok) return r.json();
    if (attempt >= 3) throw new Error(`${url}: ${r.status}`);
    await new Promise((s) => setTimeout(s, 1000 * 2 ** attempt));
  }
};

const licenceOf = (v) => {
  const l = v.license ?? v.licenses;
  if (typeof l === "string") return l;
  if (Array.isArray(l)) return l.map((x) => (typeof x === "string" ? x : x?.type)).join(" OR ");
  if (l && typeof l === "object") return l.type;
  return undefined;
};

const names = (topicWords, pkg) => {
  const text = [pkg.name, pkg.description ?? "", ...(pkg.keywords ?? [])].join(" ").toLowerCase();
  const tokens = new Set(text.split(/[^a-z0-9]+/).filter(Boolean));
  return topicWords.some((w) => (w.includes("-") ? text.includes(w) : tokens.has(w)));
};

const { values } = parseArgs({ options: { shapes: { type: "string" } } });
const shapes = values.shapes?.split(",").map((n) => Number.parseInt(n, 10));
if (shapes?.some((n) => !(n >= 1 && n <= 5)))
  throw new Error(`--shapes takes shapes 1 to 5, not ${values.shapes}`);
const listPath = join(HERE, "list.json");
const recorded = shapes ? JSON.parse(readFileSync(listPath, "utf8")) : undefined;
const shapeTopics = shapes
  ? JSON.parse(readFileSync(join(HERE, "shape-topics.json"), "utf8"))
      .topics.filter((t) => shapes.includes(t.shape))
      .filter((t) => !recorded.topics.some((r) => r.topic === t.topic))
  : [];

const taken = new Set(
  recorded?.topics.flatMap((t) => t.looked.filter((e) => e.taken === true).map((e) => e.name)) ??
    [],
);
const out = [];
const drawing = shapes
  ? shapeTopics.map((t) => [t.category, t.topic, t.query, t.words, t.shape])
  : TOPICS;
for (const [category, topic, query, words, shape] of drawing) {
  const found = await getJson(`${REGISTRY}/-/v1/search?text=${encodeURIComponent(query)}&size=50`);
  const looked = [];
  for (const o of found.objects) {
    const p = o.package;
    const entry = { name: p.name, dependents: Number(o.dependents ?? 0) };
    const passed = (why) => looked.push({ ...entry, taken: false, why });
    if (p.name.startsWith("@types/")) {
      passed("a @types package");
      continue;
    }
    if (!names(words, p)) {
      passed("does not name the topic");
      continue;
    }
    const meta = await getJson(`${REGISTRY}/${p.name.replace("/", "%2F")}`);
    const latest = meta["dist-tags"]?.latest;
    const v = meta.versions?.[latest];
    if (v === undefined) {
      passed("no latest version");
      continue;
    }
    entry.version = latest;
    entry.licence = licenceOf(v);
    entry.integrity = v.dist?.integrity;
    if (v.deprecated) passed("deprecated");
    else if (!PERMISSIVE.has(entry.licence ?? "")) passed(`licence ${entry.licence ?? "none"}`);
    else if (Object.keys(v.dependencies ?? {}).length > 0)
      passed(`${Object.keys(v.dependencies).length} runtime dependencies`);
    else looked.push({ ...entry, taken: null, why: "qualifies" });
  }
  const qualifying = looked
    .filter((e) => e.taken === null)
    .sort((a, b) => b.dependents - a.dependents || a.name.localeCompare(b.name));
  let n = 0;
  for (const e of qualifying) {
    if (taken.has(e.name)) {
      e.taken = false;
      e.why = "taken for an earlier topic";
    } else if (n < TAKE) {
      e.taken = true;
      e.why = `qualifies, ${n === 0 ? "most" : "second most"} dependents of the topic`;
      taken.add(e.name);
      n++;
    } else {
      e.taken = false;
      e.why = `qualifies, fewer dependents than the ${TAKE} taken`;
    }
  }
  out.push({ category, topic, query, words, ...(shape ? { shape } : {}), looked });
  console.log(
    `${category}/${topic}: ${qualifying
      .filter((e) => e.taken)
      .map((e) => `${e.name}@${e.version} (${e.dependents})`)
      .join(", ")}`,
  );
}

const drawn = new Date().toISOString().slice(0, 10);
const written = recorded
  ? {
      ...recorded,
      topics: [...recorded.topics, ...out.map((t) => ({ ...t, drawn }))],
    }
  : { drawn, take: TAKE, topics: out };
writeFileSync(listPath, `${JSON.stringify(written, null, 2)}\n`);
