// SPDX-License-Identifier: Apache-2.0
// Set 1 (B25) on criterion 5 as restated 12-26 (#2345): the job rate where a starter atom can be called
// as the task asks. Read from the one run's committed rows (12-22, Haiku, 30 seeds), no session re-run.
//   node bench/B25-held-out-lift/results/direct.mjs
// A fit task is direct when its reference glue (tasks.mjs, written before any session ran) is one call
// of the module's function on solve's own parameters, in order: `return lib.f(a, b);`. Otherwise the
// module needs glue around it (fill-route compiles then calls; line-diff-counts sums the parts). Sets 2
// and 3 drew the same line (B26's README; B27's `tasks.direct`).
// A session did the job when it fetched the task's module (`fetchedTarget`): B25's scoring found every
// fetched module did the job (#2347, 12-22), and no fetch was refused before 12-25 (#2687).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { tasks } = await import(pathToFileURL(join(here, "..", "tasks.mjs")).href);
const rows = readFileSync(join(here, "claude-haiku-5-5.held-out.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));

const direct = (t) => {
  const m = /^export function solve\(([^)]*)\) \{ return lib\.\w+\(([^)]*)\); \}$/.exec(
    t.referenceGlue,
  );
  if (m === null) return false;
  const params = m[1].split(",").map((p) => p.split(":")[0].trim());
  const args = m[2].split(",").map((a) => a.trim());
  return params.join(",") === args.join(",");
};

const perTask = [];
for (const t of tasks.filter((x) => x.class === "fit")) {
  const s = rows.filter((r) => r.arm === "yakcc" && r.task === t.id);
  const done = s.filter((r) => r.fetchedTarget === true).length;
  perTask.push({ task: t.id, shape: direct(t) ? "direct" : "glue", done, sessions: s.length });
}
const sum = (shape, k) => perTask.filter((p) => p.shape === shape).reduce((a, p) => a + p[k], 0);
const rate = (shape) => sum(shape, "done") / sum(shape, "sessions");
const wrong = rows.filter(
  (r) =>
    r.arm === "yakcc" && tasks.find((t) => t.id === r.task)?.class === "none" && r.fetched?.length,
).length;
const pass = (arm) => rows.filter((r) => r.arm === arm && r.pass).length;
console.log(
  JSON.stringify(
    {
      perTask,
      direct: {
        rate: rate("direct"),
        done: sum("direct", "done"),
        sessions: sum("direct", "sessions"),
      },
      glue: { rate: rate("glue"), done: sum("glue", "done"), sessions: sum("glue", "sessions") },
      noneSessionsThatFetched: wrong,
      pass: { yakcc: pass("yakcc"), plain: pass("plain"), of: rows.length / 2 },
    },
    null,
    2,
  ),
);
