#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Discovery replay: every need a reuse arm wrote in the recorded runs, searched again against a
// module index, scored by whether the task's target module is in the top k. A change to cards,
// descriptions or ranking is measured on real needs, offline and at no cost, before any run.
//
//   node harness/discovery-replay.mjs [--index .cache/module-index-min150.json] [--k 5] [--runs a,b]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isTargetEntry } from "../../B14-module-reuse/harness/lib.mjs";
import { moduleLibrary } from "../../B14-module-reuse/harness/run.mjs";
import { tasks } from "../tasks.mjs";

const bench = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const k = Number(arg("k", "5"));
const runs = arg(
  "runs",
  "phase1-haiku,phase1b-haiku,phase1c-haiku,phase1d-forced,phase1e-cards,phase1f-cases",
).split(",");
const byId = new Map(tasks.map((t) => [t.id, t]));
// (The target, or the same function in another build of its package, `dist/cjs/v3.js` for
// `dist/cjs-browser/v3.js`: the same code.)
const sameBuild = (f) => f.replace(/\/dist\/(cjs|esm)(-browser)?\//, "/dist/");
const isTarget = (task, e) =>
  isTargetEntry(task, e) ||
  (e.name === task.lib.name && sameBuild(e.sourceFile) === sameBuild(task.lib.file));

/** The recorded needs: one per searching attempt, with its task. */
export function recordedNeeds(runNames) {
  const out = [];
  for (const run of runNames)
    for (const l of readFileSync(join(bench, "results", run, "rows.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)) {
      const r = JSON.parse(l);
      const need = (r.need ?? "").trim();
      if (!need || /^NONE\b/i.test(need) || !byId.has(r.task)) continue;
      out.push({ task: r.task, need });
    }
  return out;
}

const library = await moduleLibrary(
  resolve(bench, arg("index", ".cache/module-index-min150.json")),
);
const needs = recordedNeeds(runs);
const perTask = new Map();
for (const { task, need } of needs) {
  const hits = await library.search(need, k);
  const hit = hits.some((e) => isTarget(byId.get(task), e));
  const s = perTask.get(task) ?? { n: 0, hit: 0 };
  s.n++;
  if (hit) s.hit++;
  perTask.set(task, s);
}
const rows = [...perTask].sort((a, b) => a[1].hit / a[1].n - b[1].hit / b[1].n);
const all = rows.reduce((a, [, s]) => ({ n: a.n + s.n, hit: a.hit + s.hit }), { n: 0, hit: 0 });
const meanTask = rows.reduce((a, [, s]) => a + s.hit / s.n, 0) / rows.length;
console.log(
  JSON.stringify({
    index: arg("index", ".cache/module-index-min150.json"),
    k,
    needs: all.n,
    hitRate: +(all.hit / all.n).toFixed(3),
    meanTaskHitRate: +meanTask.toFixed(3),
    tasks: rows.length,
  }),
);
for (const [t, s] of rows.filter(([, s]) => s.hit < s.n))
  console.log(`  ${t.padEnd(32)} ${s.hit}/${s.n}`);
