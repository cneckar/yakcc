// SPDX-License-Identifier: Apache-2.0
// Held-out set 2, per task and yakcc arm: the job rate (B25's job check on this set's registry), how
// often a session fetched any module and the target, mean yakcc calls, and dollars and turns against
// plain on the same task. A breakdown of score.mjs's numbers; nothing here is tuned on.
//   node bench/B26-held-out-2/harness/per-task.mjs
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(bench, "..", "..");
process.env.YAKCC_REGISTRY_PATH ??= join(bench, ".cache", "registry.sqlite");
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const { doesJob } = await import(
  pathToFileURL(join(repo, "bench", "B25-held-out-lift", "harness", "job.mjs")).href
);
const load = (a) =>
  readFileSync(join(bench, "results", `held-out-2.${a}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse);
const mean = (a, k) => a.reduce((s, x) => s + (x[k] ?? 0), 0) / a.length;
const plain = load("plain");
for (const arm of ["default", "near-module", "show-outputs"]) {
  const rows = load(arm);
  console.log(`\n== ${arm}`);
  console.log(
    "task class | job | fetched-any | fetched-target | yakcc calls mean | $ vs plain | turns vs plain",
  );
  for (const t of tasks) {
    const r = rows.filter((x) => x.task === t.id);
    const pr = plain.filter((x) => x.task === t.id);
    let job = 0;
    let fa = 0;
    let ft = 0;
    for (const x of r) {
      const f = x.fetched ?? [];
      if (f.length) fa++;
      if (t.lib && f.includes(t.lib.id)) ft++;
      if (t.class === "fit")
        for (const id of f)
          if ((await doesJob(t, id)).pass) {
            job++;
            break;
          }
    }
    const fit = t.class === "fit";
    console.log(
      `${t.id} ${t.class} | ${fit ? (job / r.length).toFixed(2) : "-"} | ${(fa / r.length).toFixed(2)} | ${fit ? (ft / r.length).toFixed(2) : "-"} | ${mean(r, "yakccCalls").toFixed(2)} | ${(mean(r, "dollars") / mean(pr, "dollars")).toFixed(2)} | ${(mean(r, "turns") / mean(pr, "turns")).toFixed(2)}`,
    );
  }
}
