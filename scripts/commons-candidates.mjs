#!/usr/bin/env node
import { readdirSync, writeFileSync } from "node:fs";
// SPDX-License-Identifier: Apache-2.0
// The commons' next packages by DEC-COMMONS-BREADTH-001 (#2130): npm's registry searched by the
// rule's keywords, filtered by licence, native code, size and dependencies, ranked by dependents,
// at most PER_CATEGORY per category. Writes the ranked list and the search results it read, with
// the date of the query, so the list can be checked against its inputs.
//
//   node scripts/commons-candidates.mjs --out commons/candidates.json [--take 120]
//
// Reads registry.npmjs.org only. The rule is in docs/decisions/DEC-COMMONS-BREADTH-001.md: change
// it there and here together, never to admit or drop a particular package.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS = join(repo, "packages/shave/src/__fixtures__/module-graph");
// The corpus's own semver, to resolve a dependency's range as npm would.
const semver = createRequire(import.meta.url)(join(CORPUS, "semver-7.8.0"));

/** The rule's categories and their keywords, in order: a package's category is its first keyword's. */
export const CATEGORIES = [
  ["strings", ["slug", "camelcase", "string", "escape", "truncate"]],
  ["dates and times", ["date", "time", "duration"]],
  ["validation", ["validate", "validator"]],
  ["parsing and formats", ["csv", "yaml", "ini", "querystring", "url", "json"]],
  ["encoding", ["base64", "hex", "utf8", "encoding"]],
  ["checksums", ["hash", "crc", "checksum"]],
  ["async control", ["retry", "debounce", "throttle", "promise", "queue", "memoize"]],
  ["objects and collections", ["merge", "deep", "clone", "equal", "object", "array"]],
  ["identifiers", ["uuid", "id"]],
  ["versions", ["semver", "version"]],
  ["text comparison", ["diff", "levenshtein"]],
  ["colours", ["color"]],
  ["numbers and sizes", ["bytes", "number", "format"]],
  ["paths and patterns", ["glob", "path", "match"]],
  ["arguments", ["argv", "arguments"]],
  ["web formats", ["jwt", "cookie", "mime", "header"]],
];
export const LICENCES = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "Unlicense",
]);
export const UI_FRAMEWORKS = new Set([
  "react",
  "react-dom",
  "vue",
  "@angular/core",
  "svelte",
  "preact",
  "solid-js",
]);
export const PER_KEYWORD = 250;
export const PER_CATEGORY = 5;
export const MAX_DEPENDENCIES = 5;
export const MAX_UNPACKED = 1_000_000;
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

async function get(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (attempt >= 4) throw new Error(`${url}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

const packuments = new Map();
/** A package's manifest for the version a range resolves to, as npm would pick it. */
async function manifest(name, range) {
  if (!packuments.has(name))
    packuments.set(name, await get(`https://registry.npmjs.org/${name.replace("/", "%2F")}`));
  const doc = packuments.get(name);
  if (doc === null) return null;
  const versions = Object.keys(doc.versions ?? {});
  const version =
    range === undefined || range === "latest"
      ? doc["dist-tags"]?.latest
      : semver.maxSatisfying(versions, range);
  return version === undefined || version === null ? null : doc.versions[version];
}

const licenceOf = (m) => (typeof m.license === "string" ? m.license : m.license?.type);

/**
 * Whether an SPDX licence expression lets the user take the code under an allowed licence: an
 * `OR` expression when one of its terms is allowed, an `AND` expression when all are. A string that
 * is not an SPDX expression (`MIT/X11`) is not allowed.
 */
export function licenceAllowed(expr) {
  if (typeof expr !== "string") return false;
  const e = expr
    .trim()
    .replace(/^\((.*)\)$/, "$1")
    .trim();
  if (/ OR /.test(e)) return e.split(/ OR /).some((t) => licenceAllowed(t));
  if (/ AND /.test(e)) return e.split(/ AND /).every((t) => licenceAllowed(t));
  return LICENCES.has(e);
}

/** A version's unpacked size: the manifest's, else its tarball's files added up. */
async function unpackedSize(m) {
  if (typeof m.dist?.unpackedSize === "number") return m.dist.unpackedSize;
  const res = await fetch(m.dist.tarball);
  if (!res.ok) throw new Error(`${m.dist.tarball}: HTTP ${res.status}`);
  const tar = gunzipSync(Buffer.from(await res.arrayBuffer()));
  let total = 0;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const size = Number.parseInt(
      header.subarray(124, 136).toString().replace(/\0.*$/, "").trim() || "0",
      8,
    );
    if (header[156] === 0x30 || header[156] === 0) total += size;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return total;
}

/** Why a manifest fails the per-package filters, or undefined. */
function refusal(m) {
  if (!licenceAllowed(licenceOf(m))) return `licence ${licenceOf(m) ?? "none"}`;
  if (m.deprecated) return "deprecated";
  if (m.gypfile) return "native code (gypfile)";
  for (const s of INSTALL_SCRIPTS) if (m.scripts?.[s]) return `install script (${s})`;
  for (const p of Object.keys(m.peerDependencies ?? {}))
    if (UI_FRAMEWORKS.has(p)) return `peer dependency on ${p}`;
  return undefined;
}

/** The package with its runtime dependencies, checked as the rule says; a reason when it fails. */
async function closure(m) {
  const own = refusal(m);
  if (own !== undefined) return { refused: own };
  const direct = Object.keys(m.dependencies ?? {});
  if (direct.length > MAX_DEPENDENCIES) return { refused: `${direct.length} runtime dependencies` };
  const seen = new Map([[m.name, m]]);
  const queue = Object.entries(m.dependencies ?? {});
  while (queue.length > 0) {
    const [name, range] = queue.shift();
    if (seen.has(name)) continue;
    const d = await manifest(name, range);
    if (d === null) return { refused: `dependency ${name}@${range} not found` };
    const why = refusal(d);
    if (why !== undefined) return { refused: `dependency ${name}: ${why}` };
    seen.set(name, d);
    queue.push(...Object.entries(d.dependencies ?? {}));
  }
  let unpacked = 0;
  for (const d of seen.values()) unpacked += await unpackedSize(d);
  if (unpacked > MAX_UNPACKED)
    return { refused: `${unpacked} bytes unpacked with its dependencies` };
  return {
    unpacked,
    dependencies: [...seen.values()]
      .filter((d) => d.name !== m.name)
      .map((d) => ({ name: d.name, version: d.version, licence: licenceOf(d) })),
  };
}

async function main() {
  const out = arg("--out", join(repo, "commons", "candidates.json"));
  const take = Number(arg("--take", "120"));
  const queriedAt = new Date().toISOString();
  const inCorpus = new Set(readdirSync(CORPUS).map((d) => d.replace(/-\d+\.\d+\.\d+.*$/, "")));

  // Search: every keyword, in the rule's order; a package keeps the first category that found it.
  const found = new Map();
  const results = [];
  for (const [category, keywords] of CATEGORIES)
    for (const keyword of keywords) {
      const res = await get(
        `https://registry.npmjs.org/-/v1/search?text=keywords:${encodeURIComponent(keyword)}&size=${PER_KEYWORD}`,
      );
      for (const o of res?.objects ?? []) {
        const p = o.package;
        const row = {
          keyword,
          name: p.name,
          version: p.version,
          licence: p.license ?? null,
          dependents: Number(o.dependents ?? 0),
          monthly: Number(o.downloads?.monthly ?? 0),
        };
        results.push(row);
        if (!found.has(p.name)) found.set(p.name, { ...row, category });
      }
      process.stderr.write(`${keyword}: ${res?.objects?.length ?? 0}\n`);
    }

  // Rank by dependents, then monthly downloads; filter in that order, at most PER_CATEGORY each.
  const ranked = [...found.values()]
    .filter((p) => !p.name.startsWith("@types/") && !inCorpus.has(p.name))
    .sort(
      (a, b) => b.dependents - a.dependents || b.monthly - a.monthly || (a.name < b.name ? -1 : 1),
    );
  const perCategory = new Map();
  const list = [];
  const refused = [];
  for (const p of ranked) {
    if (list.length >= take) break;
    if ((perCategory.get(p.category) ?? 0) >= PER_CATEGORY) continue;
    const m = await manifest(p.name, p.version);
    if (m === null) {
      refused.push({ name: p.name, version: p.version, reason: "manifest not found" });
      continue;
    }
    const c = await closure(m);
    if ("refused" in c) {
      refused.push({ name: p.name, version: m.version, category: p.category, reason: c.refused });
      continue;
    }
    perCategory.set(p.category, (perCategory.get(p.category) ?? 0) + 1);
    list.push({
      rank: list.length + 1,
      name: p.name,
      version: m.version,
      category: p.category,
      licence: licenceOf(m),
      dependents: p.dependents,
      monthly: p.monthly,
      unpacked: c.unpacked,
      dependencies: c.dependencies,
    });
    process.stderr.write(`${list.length}. ${p.name}@${m.version} (${p.category})\n`);
  }

  // One row per line: the list and its inputs read and diff line by line.
  const rows = (xs) => `[\n${xs.map((x) => `  ${JSON.stringify(x)}`).join(",\n")}\n ]`;
  writeFileSync(
    out,
    [
      "{",
      ` "rule": "DEC-COMMONS-BREADTH-001",`,
      ` "queriedAt": ${JSON.stringify(queriedAt)},`,
      ` "list": ${rows(list)},`,
      ` "refused": ${rows(refused)},`,
      ` "searched": ${rows(results)}`,
      "}",
      "",
    ].join("\n"),
  );
  process.stderr.write(`${list.length} candidates, ${refused.length} refused; ${out}\n`);
}

// Run when invoked, not when imported (its rule's parts are exported for the tests).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
