// SPDX-License-Identifier: Apache-2.0
// B25's job rate (#2345 exit criterion 5): in the yakcc arm, did the session fetch a module that does
// the task's job? B18's S3 asks the same, but runs the module from B14's package fixtures, which hold
// none of the starter pack's packages. Here the module is the bundle the product serves (what
// yakcc_get_module writes into a session's file), from B25's registry: the bundle, then the task's
// reference glue calling it by name, scored on the task's cases as B18 scores a solution.
//   YAKCC_REGISTRY_PATH=bench/B25-held-out-lift/.cache/registry.sqlite \
//     node harness/job.mjs results/<file>.jsonl
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = resolve(here, "..");
const repo = resolve(bench, "..", "..");
process.env.YAKCC_REGISTRY_PATH ??= join(bench, ".cache", "registry.sqlite");
process.env.YAKCC_AIRGAP = "1";
const { defaultModuleDeps } = await import(
  pathToFileURL(join(repo, "packages", "mcp-registry", "dist", "tools", "modules.js")).href
);
const { scoreSolution } = await import(
  pathToFileURL(join(repo, "bench", "B14-module-reuse", "harness", "lib.mjs")).href
);
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const byId = new Map(tasks.map((t) => [t.id, t]));
const index = await defaultModuleDeps.loadIndex(undefined);
const entries = new Map(index.entries.map((e) => [e.id, e]));
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];

const memo = new Map();
/** Does the module `id` do `task`'s job, as served? */
export async function doesJob(task, id) {
  const k = `${task.id} ${id}`;
  if (memo.has(k)) return memo.get(k);
  const entry = entries.get(id);
  let out;
  if (!entry || !task.lib) out = { pass: false, error: entry ? "task has no lib" : "not in index" };
  else {
    const bundle = await defaultModuleDeps.loadBundle(entry, undefined, "ts").catch(() => null);
    if (bundle === null) out = { pass: false, error: "no bundle" };
    else {
      const glue = task.referenceGlue.replaceAll(`lib.${task.lib.name}`, entry.name);
      out = scoreSolution(task, `${bundle}\n${glue}\n`, null, { globals: GLOBALS });
    }
  }
  memo.set(k, out);
  return out;
}

if (process.argv[2]) {
  const rows = readFileSync(process.argv[2], "utf8")
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)
    .filter((r) => r.arm === "yakcc");
  const per = {};
  for (const r of rows) {
    const t = byId.get(r.task);
    if (!t) continue;
    per[r.task] ??= { class: t.class, size: t.size, runs: 0, job: 0, pass: 0 };
    per[r.task].runs++;
    if (r.pass) per[r.task].pass++;
    for (const id of r.fetched ?? [])
      if ((await doesJob(t, id)).pass) {
        per[r.task].job++;
        break;
      }
  }
  const sum = (cls, k) =>
    Object.values(per)
      .filter((p) => p.class === cls)
      .reduce((s, p) => s + p[k], 0);
  const fitRuns = sum("fit", "runs");
  console.log(
    JSON.stringify(
      {
        runs: rows.length,
        jobRateFit: fitRuns ? sum("fit", "job") / fitRuns : null,
        fitRuns,
        holds: fitRuns ? sum("fit", "job") / fitRuns >= 0.85 : null,
        perTask: per,
      },
      null,
      2,
    ),
  );
}
