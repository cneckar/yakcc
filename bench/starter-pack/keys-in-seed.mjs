#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// keys-in-seed.mjs: every root of the pinned pack has its readable text in the pinned seed under
// the key this build computes for it (the steward, #1667 12-26 22:40). A fetch serves a seeded text
// only under that key (readableKey, DEC-BOOTSTRAP-SEED-ASSET-001); a change that moves it (the
// readable passes' sources, the lifter, the graph format, TypeScript, a lock) leaves every root
// without its text until the next pin. scripts/pre-pr-check.sh asks such a pull request to say
// `Readable key changes`; this is the nightly's view of the same lag, which until 12-26 it could not
// see.
//
// Usage: node bench/starter-pack/keys-in-seed.mjs --project <dir>
//   --project  a project `yakcc init` seeded with the pinned pack
// Prints each root whose key is absent and exits 1 when any is.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const { values } = parseArgs({ options: { project: { type: "string" } } });
if (values.project === undefined) {
  console.error("usage: keys-in-seed.mjs --project <dir>");
  process.exit(2);
}
const dist = (pkg) => pathToFileURL(join(REPO, "packages", pkg, "dist", "index.js")).href;
const { openRegistry } = await import(dist("registry"));
const { collectClosure, resolveGraphRoot } = await import(dist("compile"));
const { emitClosure, readableKey, storedFunctions, READABLE_SEED_FILE, READABLE_VERSION } =
  await import(dist("duc"));

const yakcc = join(resolve(values.project), ".yakcc");
const seed = JSON.parse(readFileSync(join(yakcc, READABLE_SEED_FILE), "utf8"));
const keys = new Set(seed.format === 1 ? Object.keys(seed.texts ?? {}) : []);
const roots = JSON.parse(readFileSync(join(HERE, "seeded.json"), "utf8")).roots;
const registry = await openRegistry(join(yakcc, "registry.sqlite"));
const absent = [];
try {
  for (const r of roots) {
    const name = r.root.slice(r.root.lastIndexOf("#") + 1);
    const closure = await collectClosure(registry, [await resolveGraphRoot(registry, r.root)]);
    const [lowered] = emitClosure(closure, "ts", { name });
    const stored = storedFunctions(lowered.from ?? closure);
    if (!keys.has(readableKey(name, lowered.contents, stored, closure))) absent.push(r.root);
  }
} finally {
  await registry.close();
}
console.log(
  `keys-in-seed: ${roots.length - absent.length} of ${roots.length} roots have their readable text in the seed under this build's key (READABLE_VERSION ${READABLE_VERSION.slice(0, 8)}; the seed holds ${keys.size} texts)`,
);
for (const a of absent) console.log(`  absent: ${a}`);
if (absent.length > 0) {
  console.log(
    "The key moved since the pin (#1667 12-26 22:40): pin the starter pack the current main publishes.",
  );
  process.exit(1);
}
