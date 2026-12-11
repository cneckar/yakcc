// SPDX-License-Identifier: Apache-2.0
// Rescore committed B18 rows with the current scorer (DEC-B18-SCORER-GLOBALS-001). Each row keeps
// the solution it wrote (`code`), so no session is rerun. Prints the old and new pass rate per arm,
// and every row whose verdict changed; with --write, writes <file>.rescored.jsonl beside it.
//
//   node harness/rescore.mjs results/claude-haiku-5-5.r1854o.jsonl [--write]
import { readFileSync, writeFileSync } from "node:fs";
import { tasks } from "../../B14-module-reuse/tasks.mjs";
import { scoreSession } from "./session.mjs";

const [file, ...flags] = process.argv.slice(2);
const rows = readFileSync(file, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const byId = new Map(tasks.map((t) => [t.id, t]));
const out = { file, arms: {}, changed: [] };
const rescored = rows.map((row) => {
  const task = byId.get(row.task);
  const score =
    row.code == null ? { pass: false, error: "no solution.ts" } : scoreSession(task, row.code);
  if (!out.arms[row.arm]) out.arms[row.arm] = { n: 0, before: 0, after: 0 };
  const arm = out.arms[row.arm];
  arm.n++;
  if (row.pass) arm.before++;
  if (score.pass) arm.after++;
  if (score.pass !== row.pass)
    out.changed.push({
      task: row.task,
      seed: row.seed,
      arm: row.arm,
      before: row.error,
      after: score.error,
    });
  return { ...row, pass: score.pass, error: score.error };
});
for (const a of Object.values(out.arms)) {
  a.passBefore = +(a.before / a.n).toFixed(3);
  a.passAfter = +(a.after / a.n).toFixed(3);
}
console.log(JSON.stringify(out, null, 2));
if (flags.includes("--write"))
  writeFileSync(
    file.replace(/\.jsonl$/, ".rescored.jsonl"),
    `${rescored.map((r) => JSON.stringify(r)).join("\n")}\n`,
  );
