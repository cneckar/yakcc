#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// mark-agrees.mjs: the machine-shaped mark is computed in two places, and they must agree on every
// pinned root (criterion 6b, the steward, #1667 14:26 UTC 12-31). readable.mjs wrote each root's
// `readable` and `generatedNames` into readable.json; the lookup card and the fetched file's header
// say machine-shaped by text-shape.ts. This fetches each root's text as yakcc_get_module writes it,
// from a project `yakcc init` seeded with the pinned pack, and checks text-shape.ts on it against the
// row: the same mark and the same count of generated names.
//
// Usage: node bench/starter-pack/mark-agrees.mjs --project <dir>
//   --project  a project `yakcc init` seeded with the pinned pack
// Prints each root that disagrees and exits 1 when any does.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({ options: { project: { type: "string" } } });
if (values.project === undefined) {
  console.error("usage: mark-agrees.mjs --project <dir>");
  process.exit(2);
}
process.env.YAKCC_REGISTRY_PATH = join(resolve(values.project), ".yakcc", "registry.sqlite");
const tools = (file) =>
  pathToFileURL(join(REPO, "packages", "mcp-registry", "dist", "tools", file)).href;
const { defaultModuleDeps } = await import(tools("modules.js"));
const { textShape } = await import(tools("text-shape.js"));

const pack = JSON.parse(readFileSync(join(HERE, "readable.json"), "utf8"));
const rows = new Map(pack.rows.map((r) => [r.root, r]));
const pinned = JSON.parse(readFileSync(join(HERE, "seeded.json"), "utf8")).roots.length;
const index = await defaultModuleDeps.loadIndex(undefined);
const disagree = [];
let compared = 0;
for (const entry of index.entries) {
  // The index names a root with its package's version; readable.json without it.
  const root = entry.pkg.slice(0, entry.pkg.lastIndexOf("@")) + entry.id.slice(entry.pkg.length);
  const row = rows.get(root);
  if (row === undefined) continue;
  const shape = textShape(await defaultModuleDeps.loadBundle(entry, undefined, "ts"), entry.name);
  compared++;
  if (shape.machineShaped === row.readable || shape.generatedNames !== row.generatedNames) {
    disagree.push(
      `${root}: readable.json ${row.readable ? "readable" : "machine-shaped"}, ${row.generatedNames} generated names; text-shape ${shape.machineShaped ? "machine-shaped" : "readable"}, ${shape.generatedNames}`,
    );
  }
}
console.log(
  `mark-agrees: ${compared - disagree.length} of ${compared} fetched roots marked alike by readable.json and text-shape.ts (${pinned} pinned)`,
);
for (const d of disagree) console.log(`  disagrees: ${d}`);
if (disagree.length > 0 || compared !== pinned) {
  if (compared !== pinned) console.log(`  ${pinned - compared} pinned roots were not in the index`);
  process.exit(1);
}
