// SPDX-License-Identifier: Apache-2.0
// Check B21's tasks: every task's referenceGlue passes its held-out test with its target module
// in scope (B14's scorer), every referenceScratch passes in a bare context, and B19's doesJob
// accepts the target's registry id; no task's lib is a B14 or B20 task's lib. Exits non-zero on
// any failure.
//   node bench/B21-held-out-tasks/verify.mjs
import { scoreSolution } from "../B14-module-reuse/harness/lib.mjs";
import { tasks as b14 } from "../B14-module-reuse/tasks.mjs";
import { doesJob } from "../B19-need-specs/harness/job.mjs";
import { tasks as b20 } from "../B20-held-out-tasks/tasks.mjs";
import { tasks } from "./tasks.mjs";

let failed = 0;
const report = (label, r) => {
  console.log(`${r.pass ? "ok  " : "FAIL"} ${label}${r.pass ? "" : `: ${r.error}`}`);
  if (!r.pass) failed++;
};
const usedLibs = new Set([...b14, ...b20].map((t) => `${t.lib.file}#${t.lib.name}`));
const ids = new Set();
for (const t of tasks) {
  if (ids.has(t.id)) report(`${t.id} unique id`, { pass: false, error: "duplicate id" });
  ids.add(t.id);
  if (usedLibs.has(`${t.lib.file}#${t.lib.name}`))
    report(`${t.id} lib`, { pass: false, error: "lib is a B14 or B20 task's lib" });
  if (!/export function solve\(/.test(t.spec))
    report(`${t.id} spec`, { pass: false, error: "spec does not name `export function solve(`" });
  const n = t.cases?.length ?? 0;
  report(`${t.id} [${t.size}] glue (${n} cases)`, scoreSolution(t, t.referenceGlue, t.lib));
  if (t.referenceScratch) report(`${t.id} scratch`, scoreSolution(t, t.referenceScratch));
  // The registry id of the target, as B19's doesJob takes it: <pkg>@<version>/<file>#<name>.
  const [dir, ...rest] = t.lib.file.split("/");
  const id = `${dir.replace(/-(?=[\d.]+$)/, "@")}/${rest.join("/")}#${t.lib.name}`;
  report(`${t.id} doesJob ${id}`, doesJob(t, id));
}
console.log(`${tasks.length} tasks, ${failed} failure(s)`);
process.exit(failed ? 1 : 0);
