#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Recall of each admitted root from its package's own README (cneckar/yakcc#1309, the steward's
// 12-23 narrowing): a session that needs what a root does finds it by a description in its own
// words, and the nearest thing to those words a package gives is its README.
//
// The rule, fixed before any result was seen:
//
// - The description of a root is a line of its package's README (README.md in the published
//   tarball), outside fenced code blocks, with markdown taken off (links to their text, images,
//   badges and HTML dropped, backticks, emphasis and heading marks removed):
//   1. the first prose line that names the root (its export name as a whole word), of 4 words or
//      more once stripped; a heading or a line of code that names it gives the first prose line
//      after it;
//   2. else the README's first prose line of 4 words or more (what the package is).
//   Which of the two gave it is recorded (`from`: "names it" or "package").
// - The query is `yakcc_find_modules { need: <description>, k: 5 }`, run in the given project,
//   as a session calls it.
// - A hit is the admitted root's id among the five candidates; its rank is recorded.
//
// The bar: every admitted root among the five for its description (recall@5 = 1). Recall@1 is
// reported beside it. A miss is reported as a miss.
//
// Usage: node bench/starter-pack/recall.mjs --project <dir> --pkgs <dir> [--out recall.json]
//        (after `pnpm --filter @yakcc/mcp-registry... build`; the project holds the registry)

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    project: { type: "string" },
    pkgs: { type: "string" },
    out: { type: "string" },
    admitted: { type: "string" },
  },
});
if (values.project === undefined || values.pkgs === undefined) {
  console.error("usage: recall.mjs --project <dir> --pkgs <dir> [--out recall.json]");
  process.exit(2);
}
const admitted = JSON.parse(
  readFileSync(resolve(values.admitted ?? join(HERE, "admitted.json")), "utf8"),
).roots;

/** The README of a package, from its extracted tarball (`<pkgs>/<name with __>@<version>/`). */
export function readmeOf(pkgs, pkg) {
  const dir = join(resolve(pkgs), pkg.replace("/", "__"));
  if (!existsSync(dir)) return undefined;
  const top = readdirSync(dir).filter((f) => f !== "package.tgz" && f !== "x");
  const base = join(dir, top.length === 1 ? top[0] : "package");
  const file = readdirSync(base).find((f) => /^readme(\.md|\.markdown)?$/i.test(f));
  return file === undefined ? undefined : readFileSync(join(base, file), "utf8");
}

/** A README's lines outside fenced code, each with its kind and its text with markdown off. */
export function readmeLines(text) {
  const out = [];
  let fence = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const heading = /^\s{0,3}#{1,6}\s/.test(raw) || /^\s*<h[1-6]\b/i.test(raw);
    const code = /^( {4}|\t)/.test(raw) || /^\s*[|]/.test(raw);
    const plain = raw
      .replace(/<!--.*?-->/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
      .replace(/^\s*>\s?/, "")
      .replace(/[`*_~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    out.push({ raw, heading, code, plain });
  }
  return out;
}

const words = (s) => s.split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length;
const prose = (l) => !l.heading && !l.code && words(l.plain) >= 4;

/** The description of a root by the rule above: { text, from }, or undefined. */
export function describe(readme, name) {
  const lines = readmeLines(readme);
  const named = new RegExp(`(?<![\\w$])${name.replace(/[$]/g, "\\$")}(?![\\w$])`);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!named.test(l.raw)) continue;
    if (prose(l)) return { text: l.plain, from: "names it" };
    const next = lines.slice(i + 1).find(prose);
    if (next !== undefined) return { text: next.plain, from: "names it" };
  }
  const first = lines.find(prose);
  return first === undefined ? undefined : { text: first.plain, from: "package" };
}

async function main() {
  const project = resolve(values.project);
  process.chdir(project);
  const { makeFindModulesTool } = await import(
    join(HERE, "../../packages/mcp-registry/dist/tools/modules.js")
  );
  const tool = makeFindModulesTool();
  const rows = [];
  for (const a of admitted) {
    const at = a.package.lastIndexOf("@");
    const id = `${a.package}/${a.root.slice(a.package.slice(0, at).length + 1)}`;
    const name = a.root.slice(a.root.lastIndexOf("#") + 1);
    const readme = readmeOf(values.pkgs, a.package);
    const d = readme === undefined ? undefined : describe(readme, name);
    if (d === undefined) {
      rows.push({ root: a.root, id, description: null, rank: null });
      continue;
    }
    const content = await tool.handler({ need: d.text, k: 5 }, null);
    let ids = [];
    try {
      ids = JSON.parse(content.map((c) => c.text).join("")).candidates.map((c) => c.id);
    } catch {}
    const rank = ids.indexOf(id) + 1;
    rows.push({
      root: a.root,
      id,
      from: d.from,
      description: d.text,
      rank: rank === 0 ? null : rank,
      candidates: ids,
    });
    console.error(`${rank === 0 ? "miss" : `#${rank}`}  ${a.root}`);
  }
  const hit = (k) => rows.filter((r) => r.rank !== null && r.rank <= k).length;
  const summary = {
    roots: rows.length,
    described: rows.filter((r) => r.description !== null).length,
    fromNaming: rows.filter((r) => r.from === "names it").length,
    recallAt5: hit(5),
    recallAt1: hit(1),
    bar: { recallAt5: rows.length },
  };
  const result = { summary, rows };
  const text = `${JSON.stringify(result, null, 1)}\n`;
  if (values.out !== undefined) writeFileSync(resolve(HERE, "..", "..", values.out), text);
  console.log(JSON.stringify(summary, null, 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
