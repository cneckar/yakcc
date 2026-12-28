// SPDX-License-Identifier: Apache-2.0
// Held-out set 4's measures (#2347; steward 00:05 UTC 12-28), written with the tasks, before either change
// is built or any session runs. Read once; nothing is tuned on it after.
//   node bench/B28-held-out-4/score.mjs        (reads results/held-out-4.<arm>.jsonl)
// Arms: plain; shipped (the default arm as shipped at the freeze); built (the default arm with (i), the
// equivalent-candidate rule, and (ii), the wrong-example change).
// The bar, on built: job rate >= 0.85 over the direct fit tasks (sessions pooled), wrong reuse 0 (no
// none-task session fetches, and every module fetched on a fit task does its job), every fetch that
// follows a `check` of a module that does the job (one fetch of the wrong conversion fails the arm; the
// steward 00:45 UTC 12-28, added before any session ran), and pass not below plain's. Beside it, not bars: the same for shipped, built against shipped paired over tasks with a 95%
// interval, each session's last lookup decision per task, and spend over plain.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const { mulberry32 } = createRequire(import.meta.url)(join(repo, "scripts", "rng.cjs"));
const { tasks, frozen } = await import(pathToFileURL(join(here, "tasks.mjs")).href);
process.env.YAKCC_REGISTRY_PATH ??= join(here, ".cache", "registry.sqlite");
const { doesJob } = await import(
  pathToFileURL(join(repo, "bench", "B25-held-out-lift", "harness", "job.mjs")).href
);
const ARMS = ["plain", "shipped", "built"].filter((a) =>
  existsSync(join(here, "results", `held-out-4.${a}.jsonl`)),
);
const YAKCC = ARMS.filter((a) => a !== "plain");
const byId = new Map(tasks.map((t) => [t.id, t]));
const rows = {};
for (const arm of ARMS)
  rows[arm] = readFileSync(join(here, "results", `held-out-4.${arm}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => byId.has(r.task));
for (const arm of YAKCC)
  for (const r of rows[arm]) {
    r.job = false;
    r.wrongReuse = 0;
    const t = byId.get(r.task);
    for (const id of r.fetched ?? []) {
      if (t.class === "fit" && (await doesJob(t, id)).pass) r.job = true;
      else r.wrongReuse++;
    }
    const searches = (r.funnel ?? []).flatMap((b) =>
      (b.events ?? []).filter((e) => e.kind === "search"),
    );
    r.lastDecision = searches.at(-1)?.decision ?? "no lookup";
    // Fetches the funnel marked as following a `check` (#2347 (ii)); a mark without a public root
    // counts against the arm, since nothing shows it did the job.
    r.afterCheck = 0;
    r.afterCheckWrong = 0;
    for (const e of (r.funnel ?? []).flatMap((b) => b.events ?? []))
      if (e.kind === "fetch" && e.afterCheck === true) {
        r.afterCheck++;
        if (t.class !== "fit" || typeof e.root !== "string" || !(await doesJob(t, e.root)).pass)
          r.afterCheckWrong++;
      }
  }
const rnd = mulberry32(2347);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : Number.NaN);
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const boot = (items, stat, n = 20000) => {
  const b = [];
  for (let i = 0; i < n; i++)
    b.push(stat(items.map(() => items[Math.floor(rnd() * items.length)])));
  return [q(b, 0.025), q(b, 0.975)];
};
const direct = (t) => t.class === "fit" && t.shape === "direct";
const perTask = (arm, pick, keep) => {
  const m = new Map();
  for (const r of rows[arm]) {
    if (!keep(byId.get(r.task))) continue;
    m.set(r.task, [...(m.get(r.task) ?? []), pick(r) ? 1 : 0]);
  }
  return new Map([...m].map(([t, a]) => [t, mean(a)]));
};
const out = { frozen, arms: ARMS, perArm: {}, perTask: {} };
const passRate = (arm) => mean(rows[arm].map((r) => (r.pass ? 1 : 0)));
for (const arm of YAKCC) {
  const fr = rows[arm].filter((r) => direct(byId.get(r.task)));
  const done = fr.filter((r) => r.job).length;
  const wrong = rows[arm].reduce((s, r) => s + r.wrongReuse, 0);
  const pass = passRate(arm);
  const afterCheck = rows[arm].reduce((s, r) => s + r.afterCheck, 0);
  const afterCheckWrong = rows[arm].reduce((s, r) => s + r.afterCheckWrong, 0);
  const plainPass = rows.plain ? passRate("plain") : null;
  out.perArm[arm] = {
    job: { done, runs: fr.length, rate: done / fr.length, bar: 0.85 },
    wrongReuse: wrong,
    fetchesAfterCheck: { all: afterCheck, notDoingTheJob: afterCheckWrong },
    pass,
    plainPass,
    met:
      done / fr.length >= 0.85 &&
      wrong === 0 &&
      afterCheckWrong === 0 &&
      plainPass !== null &&
      pass >= plainPass,
  };
}
for (const t of tasks) {
  out.perTask[t.id] = {};
  for (const arm of YAKCC) {
    const rs = rows[arm].filter((r) => r.task === t.id);
    const decisions = {};
    for (const r of rs) decisions[r.lastDecision] = (decisions[r.lastDecision] ?? 0) + 1;
    out.perTask[t.id][arm] = {
      runs: rs.length,
      job: t.class === "fit" ? rs.filter((r) => r.job).length : null,
      fetched: rs.filter((r) => (r.fetched ?? []).length > 0).length,
      pass: rs.filter((r) => r.pass).length,
      decisions,
    };
  }
}
if (YAKCC.includes("shipped") && YAKCC.includes("built")) {
  const a = perTask("built", (r) => r.job, direct);
  const b = perTask("shipped", (r) => r.job, direct);
  const diffs = [...a].filter(([t]) => b.has(t)).map(([t, v]) => v - b.get(t));
  out.builtAgainstShipped = { jobDiff: mean(diffs), ci95OverTasks: boot(diffs, mean) };
}
if (rows.plain) {
  const total = (arm) => rows[arm].reduce((s, r) => s + (r.dollars ?? 0), 0);
  out.spendOverPlain = Object.fromEntries(YAKCC.map((arm) => [arm, total(arm) / total("plain")]));
}
console.log(JSON.stringify(out, null, 2));
