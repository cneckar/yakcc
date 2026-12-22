// SPDX-License-Identifier: Apache-2.0
// S3 (#1854): in the yakcc arm's sessions, was a module that does the job fetched? B19's test
// (bench/B19-need-specs/harness/job.mjs) on every module a session fetched.
//   node harness/job.mjs results/<file>.jsonl
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { tasks as b14Tasks } from "../../B14-module-reuse/tasks.mjs";
// B18_TASKS (B25): the task set the rows were run on, as run.mjs reads it.
const tasks = process.env.B18_TASKS
  ? (await import(pathToFileURL(resolvePath(process.env.B18_TASKS)).href)).tasks
  : b14Tasks;
import { doesJob } from "../../B19-need-specs/harness/job.mjs";

const rows = readFileSync(process.argv[2], "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((r) => r.arm === "yakcc");
// Whether the session searched by need-spec: from its transcript (sessions are persisted, #1822).
const projects = join(homedir(), ".claude", "projects");
const dirs = existsSync(projects) ? readdirSync(projects).map((d) => join(projects, d)) : [];
function specSearched(r) {
  for (const d of dirs) {
    const f = join(d, `${r.sessionId}.jsonl`);
    if (existsSync(f))
      return readFileSync(f, "utf8")
        .split("\n")
        .some(
          (l) =>
            l.includes("tool_use") &&
            ((l.includes("yakcc_find_modules") && l.includes('"spec"')) ||
              (l.includes("yakcc_lookup") && l.includes('"examples"'))),
        );
  }
  return null;
}
for (const r of rows) r.specSearched = specSearched(r);
const byId = new Map(tasks.map((t) => [t.id, t]));
const big = rows.filter((r) => r.size !== "small");
const job = (r) => (r.fetched ?? []).some((id) => doesJob(byId.get(r.task), id).pass);
const perTask = {};
for (const r of rows) {
  perTask[r.task] ??= { runs: 0, job: 0, target: 0, specSearch: 0 };
  const t = perTask[r.task];
  t.runs++;
  if (job(r)) t.job++;
  if (r.fetchedTarget) t.target++;
  if (r.specSearched) t.specSearch++;
}
const share = (rs, f) => rs.filter(f).length / rs.length;
const out = {
  runs: rows.length,
  jobLargeMedium: share(big, job),
  targetLargeMedium: share(big, (r) => r.fetchedTarget),
  specSearched: rows.filter((r) => r.specSearched).length,
  transcriptsMissing: rows.filter((r) => r.specSearched === null).length,
  holds: share(big, job) >= 0.7,
  perTask,
};
console.log(JSON.stringify(out, null, 2));
