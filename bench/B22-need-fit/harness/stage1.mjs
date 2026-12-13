#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// B22 stage 1, discovery (#2008). No model. Each task's hand-written tight need-spec (specs.mjs)
// goes to `yakcc_find_modules` over B18's bench registry, as B19's harness asks it. The decided
// module's fit is its closure size (catalog closure_size + 1) over the floor: the least root that
// passes the task in stage 0 (results/stage0.json); see fit.mjs.
//   node harness/stage1.mjs [--out results/stage1.json]
process.env.TZ = "UTC";

import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { specs } from "../specs.mjs";
import { pairs, tasks } from "../tasks.mjs";
import { scoreAnswer } from "./fit.mjs";
import { catalogRoots } from "./stage0.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
const cache = join(repo, "bench", "B18-claude-code-session", ".cache");
const dir = mkdtempSync(join(tmpdir(), "b22-"));
for (const f of ["registry.sqlite", "module-index.cache.json"])
  copyFileSync(join(cache, f), join(dir, f));
process.env.YAKCC_REGISTRY_PATH = join(dir, "registry.sqlite");

const { makeFindModulesTool } = await import(
  join(repo, "packages/mcp-registry/dist/tools/modules.js")
);
const find = makeFindModulesTool();
const http = { get: async () => ({ roots: [] }) };
const ask = async (args) => JSON.parse((await find.handler(args, http))[0].text);

const stage0 = JSON.parse(readFileSync(join(bench, "results", "stage0.json"), "utf8"));
const roots = new Map(catalogRoots().map((r) => [r.id, r]));

const rows = [];
for (const t of tasks) {
  const r = await ask({ spec: specs[t.id] });
  const floor = stage0.tasks[t.id].least;
  const row = { task: t.id, family: t.family, side: t.side, floor: floor?.closureSize ?? null };
  if (r.error) {
    rows.push({ ...row, error: r.error, message: r.message });
    console.log(`${t.id.padEnd(24)} error ${r.error}`);
    continue;
  }
  Object.assign(row, scoreAnswer(t, r, roots, floor));
  // What recall by fit did (#2024): roots whose parameters fit, how many ran, and the time.
  if (r.fitRecall) row.fitRecall = r.fitRecall;
  rows.push(row);
  console.log(
    `${t.side.padEnd(6)} ${t.id.padEnd(24)} ${row.decision}${row.id ? ` ${row.id} (${row.closureSize})` : ""}${row.job ? ` fit ${row.fit?.toFixed(2) ?? "—"}` : row.falseReuse ? " FALSE REUSE" : ""} | floor ${row.floor ?? "none"}`,
  );
}

// The bar: on pairs whose floor exists, the narrow task's decided module has fit ≤ 2; no false reuse.
const withFloor = pairs.filter((p) => stage0.tasks[p.narrow.id].least !== null);
const narrowRows = withFloor.map((p) => rows.find((r) => r.task === p.narrow.id));
const fits = narrowRows.filter((r) => r.fit !== null && r.fit <= 2).length;
const summary = {
  pairsWithFloor: withFloor.length,
  narrowFitWithin2: fits,
  share: withFloor.length ? fits / withFloor.length : null,
  bar: 0.8,
  holds: withFloor.length > 0 && fits / withFloor.length >= 0.8 && !rows.some((r) => r.falseReuse),
  falseReuse: rows.filter((r) => r.falseReuse).map((r) => r.task),
};
console.log(JSON.stringify(summary));
if (process.argv.includes("--out"))
  writeFileSync(
    join(bench, process.argv[process.argv.indexOf("--out") + 1]),
    `${JSON.stringify({ summary, rows }, null, 2)}\n`,
  );
