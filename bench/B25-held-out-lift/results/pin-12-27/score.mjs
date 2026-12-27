// SPDX-License-Identifier: Apache-2.0
// Set 1 on the pin (steward 13:45 UTC 12-27, and 00:05 UTC 12-28): bar 0.85 on fnv64-hex and uuid-v6-to-v1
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
// The steward's 00:05 UTC 12-28: set-cookie-parse leaves the bar (its module left the pack on 12-24,
// so it is a nothing-to-reuse task); it is reported beside, with duration-parts.
const THREE = ["fnv64-hex", "uuid-v6-to-v1"];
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
      besideTheBar: {
        "duration-parts": per["duration-parts"] ?? null,
        "set-cookie-parse": per["set-cookie-parse"] ?? null,
      },
      lastDecision: ends,
    },
    null,
    2,
  ),
);
