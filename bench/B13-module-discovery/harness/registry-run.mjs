#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B13 from the registry (#1658): the seed needs searched by the production tool,
// yakcc_find_modules, over the root catalog that `yakcc shave <dir>` stored for the corpus in a
// registry. No module index file and no B12/B13 harness names are used: the catalog's rendered
// names (#1309, DEC-SHAVE-ROOT-NAMES-001) are what is searched, dense plus BM25 as the tool does.
// The pool is the catalog's exported roots (the tool's pool), not B13's "large roots".
//
// First shave the corpus into a registry (see bench/B15-upsert-dedup/README.md), then:
//   node bench/B13-module-discovery/harness/registry-run.mjs --registry /tmp/b15/r.sqlite \
//     [--k 10] [--out results/registry-run.json]
process.env.TZ = "UTC";

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const dist = (p) => pathToFileURL(join(repo, p)).href;

/** The registry's package name ("ms@2.1.3") as the corpus directory ("ms-2.1.3"). */
const corpusDir = (pkg) => pkg.replace(/@(?=[^@]*$)/, "-");

/** Whether a module index entry (id `<pkg>/<file>#<name>`) is one of a query's targets. */
export function isTarget(entry, q) {
  const file = entry.sourceFile;
  return q.targets.some((t) => {
    const [pkg, rest] = t.split(":");
    const [tf, name] = rest.split("#");
    return pkg === corpusDir(entry.pkg) && (tf === "*" || tf === file) && name === entry.name;
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : d;
  };
  const registryPath = arg("registry", null);
  if (!registryPath) throw new Error("--registry <path> is required");
  const k = Number(arg("k", "10"));
  const out = resolve(arg("out", join(bench, "results", "registry-run.json")));
  const { openRegistry, rootCatalogEntry } = await import(dist("packages/registry/dist/index.js"));
  const { indexFromRoots, makeFindModulesTool, defaultModuleDeps } = await import(
    dist("packages/mcp-registry/dist/tools/modules.js")
  );
  const registry = await openRegistry(resolve(registryPath));
  const roots = (await registry.listRootNames()).map(rootCatalogEntry);
  await registry.close();
  const t0 = Date.now();
  const index = await indexFromRoots(roots, (t) => defaultModuleDeps.embed(t));
  const tIndex = Date.now() - t0;
  const tool = makeFindModulesTool({
    loadIndex: async () => index,
    embed: defaultModuleDeps.embed,
  });

  const { queries } = JSON.parse(readFileSync(join(bench, "queries", "seed.json"), "utf8"));
  const rows = [];
  for (const q of queries.filter((x) => x.targets?.length > 0)) {
    const inPool = index.entries.some((e) => isTarget(e, q));
    const [content] = await tool.handler({ need: q.need, k }, undefined);
    const r = JSON.parse(content.text);
    const ids = (r.candidates ?? []).map((c) => c.id);
    const i = ids.findIndex((id) =>
      isTarget(
        index.entries.find((e) => e.id === id),
        q,
      ),
    );
    rows.push({ query: q.id, inPool, rank: i < 0 ? null : i + 1, top: ids.slice(0, 3) });
  }
  const n = rows.length;
  const frac = (f) => +(rows.filter(f).length / n).toFixed(3);
  const summary = {
    roots: roots.length,
    exportedRootsSearched: index.entries.length,
    indexSeconds: Math.round(tIndex / 1000),
    positives: n,
    targetInPool: frac((r) => r.inPool),
    top1: frac((r) => r.rank === 1),
    top5: frac((r) => r.rank !== null && r.rank <= 5),
    [`top${k}`]: frac((r) => r.rank !== null),
    mrr: +(rows.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / n).toFixed(3),
  };
  writeFileSync(
    out,
    `${JSON.stringify({ registry: "yakcc shave of the module-graph corpus", k, summary, rows }, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
