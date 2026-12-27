// SPDX-License-Identifier: Apache-2.0
// Set 1 on the pin (steward 13:45 UTC 12-27): bar 0.85 on fnv64-hex, set-cookie-parse and uuid-v6-to-v1
// together, from job.mjs's per-task counts; duration-parts beside; and how sessions ended (the last
// lookup decision, and whether a fetch did the job), from the rows' decisions.
//   node score.mjs <job.json> <rows.jsonl>
import { readFileSync } from "node:fs";
const [jobFile, rowsFile] = process.argv.slice(2);
const job = JSON.parse(readFileSync(jobFile, "utf8"));
const rows = readFileSync(rowsFile, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const THREE = ["fnv64-hex", "set-cookie-parse", "uuid-v6-to-v1"];
const per = job.perTask;
const done = THREE.reduce((a, t) => a + (per[t]?.job ?? 0), 0);
const runs = THREE.reduce((a, t) => a + (per[t]?.runs ?? 0), 0);
const ends = {};
for (const r of rows) {
  const last = (r.decisions ?? []).at(-1)?.decision ?? "no lookup";
  const k = `${r.task} ${last}`;
  ends[k] = (ends[k] ?? 0) + 1;
}
console.log(
  JSON.stringify(
    {
      bar: {
        tasks: THREE,
        done,
        runs,
        rate: runs ? done / runs : null,
        met: runs ? done / runs >= 0.85 : null,
      },
      perTask: Object.fromEntries(
        Object.entries(per).map(([t, p]) => [t, { job: p.job, runs: p.runs, pass: p.pass }]),
      ),
      besideTheBar: per["duration-parts"] ?? null,
      lastDecision: ends,
    },
    null,
    2,
  ),
);
