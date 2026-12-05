#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// B15 from the registry (#1658): the same model-written functions (results/impls.json) checked
// by the production tool, yakcc_check_duplicates, against the behavior fingerprints that
// `yakcc shave` stored in a registry, with no index file. Measures whether the registry-held
// index finds what B15's harness found.
//
// Differences from harness/run.mjs, by design of the tool: text candidates come from BM25 over
// the roots' rendered names (the harness used dense embeddings over B12's card text and
// model-written descriptions), and the stored side's examples are not used (the registry does
// not hold B12's examples). No mutants or timing here: those measure the comparison rules,
// which the tool shares with the harness (pinned in check-duplicates.test.ts).
//
// First shave the corpus into a registry:
//   for d in packages/shave/src/__fixtures__/module-graph/*/; do
//     node packages/cli/dist/bin.js shave "$d" --offline --registry /tmp/b15/r.sqlite; done
// Then:
//   node bench/B15-upsert-dedup/harness/registry-run.mjs --registry /tmp/b15/r.sqlite \
//     [--k 5] [--out results/registry-run.json]
process.env.TZ = "UTC";

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseTarget } from "../../B12-need-to-code/harness/match.mjs";
import { loadQueries } from "./write-impls.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const dist = (p) => pathToFileURL(join(repo, p)).href;

/** The registry's package name ("ms@2.1.3") as the corpus directory B12 names ("ms-2.1.3"). */
export const corpusDir = (pkg) => pkg.replace(/@(?=[^@]*$)/, "-");

/** Whether a stored entry is one of a query's targets. */
export function isTargetEntry(e, q) {
  const dir = corpusDir(e.pkg);
  const file = e.sourceFile.slice(e.pkg.length + 1);
  return q.targets.some((t) => {
    const { pkg, file: tf, name } = parseTarget(t);
    return pkg === dir && (tf === "*" || tf === file) && name === e.name;
  });
}

const queryText = (q) =>
  [
    q.need,
    ...(q.inputs.length ? [`takes ${q.inputs.map((p) => `${p.name}: ${p.type}`).join(", ")}`] : []),
    ...(q.output ? [`returns ${q.output}`] : []),
  ].join("\n");

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : d;
  };
  const registryPath = arg("registry", null);
  if (!registryPath) throw new Error("--registry <path> is required");
  const k = Number(arg("k", "5"));
  const out = resolve(arg("out", join(bench, "results", "registry-run.json")));
  const { openRegistry } = await import(dist("packages/registry/dist/index.js"));
  const { mergeBehavior } = await import(dist("packages/mcp-registry/dist/behavior-build.js"));
  const { makeCheckDuplicatesTool } = await import(
    dist("packages/mcp-registry/dist/tools/check-duplicates.js")
  );
  const registry = await openRegistry(resolve(registryPath));
  const index = mergeBehavior(await registry.listBehavior());
  await registry.close();
  const tool = makeCheckDuplicatesTool({ loadIndex: async () => index });

  const { impls } = JSON.parse(readFileSync(join(bench, "results", "impls.json"), "utf8"));
  const queries = loadQueries().filter((q) => impls[q.id]);
  const t0 = Date.now();
  const rows = [];
  for (const q of queries) {
    const impl = impls[q.id];
    const row = { query: q.id };
    rows.push(row);
    const arity = q.inputs.length;
    const target = index.entries.find((e) => e.arity === arity && isTargetEntry(e, q));
    row.target = target?.id ? `${target.pkg}:${target.id}` : null;
    if (!target) {
      row.skipped = "target not fingerprinted at this arity";
      continue;
    }
    const [content] = await tool.handler(
      {
        code: impl.code,
        name: impl.name,
        paramTypes: q.inputs.map((p) => p.type),
        description: queryText(q),
        examples: q.examples,
        k,
      },
      undefined,
    );
    const r = JSON.parse(content.text);
    if (r.error) {
      row.skipped = `new function: ${r.error}`;
      continue;
    }
    row.passesOwnExamples = r.passesOwnExamples;
    const isT = (n) => n.pkg === target.pkg && n.id === target.id;
    const tn = r.neighbors.find(isT);
    row.from = tn?.from ?? [];
    row.targetVerdict = tn?.verdict ?? "not found";
    row.topIsTarget = r.neighbors[0] ? isT(r.neighbors[0]) : false;
    row.otherEquivalent = r.neighbors.filter((n) => !isT(n) && n.verdict === "equivalent").length;
  }
  const scored = rows.filter((r) => !r.skipped);
  const frac = (f, of = scored) =>
    of.length ? +(of.filter(f).length / of.length).toFixed(3) : null;
  const verdicts = {};
  for (const r of scored) verdicts[r.targetVerdict] = (verdicts[r.targetVerdict] ?? 0) + 1;
  const passing = scored.filter((r) => r.passesOwnExamples);
  const summary = {
    entries: index.entries.length,
    packages: new Set(index.entries.map((e) => e.pkg)).size,
    queries: rows.length,
    skipped: rows.length - scored.length,
    scored: scored.length,
    targetFound: {
      [`text top-${k}`]: frac((r) => r.from.includes("text")),
      [`behavior top-${k}`]: frac((r) => r.from.includes("behavior")),
      union: frac((r) => r.from.length > 0),
    },
    targetVerdicts: verdicts,
    targetEquivalentOrNear: frac((r) => ["equivalent", "near"].includes(r.targetVerdict)),
    targetEquivalentOrNearWhenNewPassesExamples: frac(
      (r) => ["equivalent", "near"].includes(r.targetVerdict),
      passing,
    ),
    topNeighborIsTarget: frac((r) => r.topIsTarget),
    queriesWithOtherEquivalent: frac((r) => r.otherEquivalent > 0),
    skippedReasons: Object.fromEntries(
      [...new Set(rows.filter((r) => r.skipped).map((r) => r.skipped))].map((s) => [
        s,
        rows.filter((r) => r.skipped === s).length,
      ]),
    ),
  };
  writeFileSync(
    out,
    `${JSON.stringify({ registry: "yakcc shave of the module-graph corpus", k, seconds: Math.round((Date.now() - t0) / 1000), summary, rows }, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
