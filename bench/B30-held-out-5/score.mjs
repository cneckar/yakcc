// SPDX-License-Identifier: Apache-2.0
// Held-out set 5's measures (#2347; the steward, #1667 12-28 21:50), written with the tasks and frozen
// before any session runs. Read once; nothing is tuned on it after.
//   node bench/B30-held-out-5/score.mjs        (reads results/held-out-5.<arm>.jsonl)
// Arms: plain, and each default-arm run named when it is run (run.sh). Every fetch a yakcc session makes is
// one of three (the steward's categories):
//   - job: the fetched module does the task's job, as served (B25's job check: a fit task only);
//   - part: on a fit task, a fetched module that is not the job and (a) reproduces every example of the
//     lookup that decided it, re-run here, (b) is called in the session's final code, and (c) the session
//     passes (lane:reuse's definition on #1667, 12-28 21:55, which the steward ruled at 22:10);
//   - wrong reuse: a fetch on a none task, or a fetched module that is neither job nor part.
// The bars, fixed by the steward before any session ran (#1667, 12-28 22:45), on each yakcc arm (`main`,
// `change`; with `plain`, each run once, 30 seeds a task):
//   1. job rate >= 0.85 over the 8 fit tasks that are not by-hand-sized (all direct; 240 sessions an arm);
//   2. wrong reuse 0 (a fetch on a none task is wrong reuse whatever the session then does);
//   3. no fetch after a `check` of a module that does not do the job;
//   4. pass not below plain's by more than one percentage point (5 of 540 sessions).
// A `part` fetch is not wrong reuse (the steward's item 5 of 12-28 20:45); it is reported beside the bars.
// Beside them, not bars: the job rate over all 12 fit tasks and over the 4 by hand, wrong reuse on the
// near variants, each session's last lookup decision per task, and spend over plain.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const { tasks, frozen } = await import(pathToFileURL(join(here, "tasks.mjs")).href);
process.env.YAKCC_REGISTRY_PATH ??= join(here, ".cache", "registry.sqlite");
const { doesJob } = await import(
  pathToFileURL(join(repo, "bench", "B25-held-out-lift", "harness", "job.mjs")).href
);
const { scoreSolution } = await import(
  pathToFileURL(join(repo, "bench", "B14-module-reuse", "harness", "lib.mjs")).href
);
const { defaultModuleDeps } = await import(
  pathToFileURL(join(repo, "packages", "mcp-registry", "dist", "tools", "modules.js")).href
);
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];
const results = join(here, "results");
const ARMS = existsSync(results)
  ? readdirSync(results)
      .map((f) => /^held-out-5\.(.+)\.jsonl$/.exec(f)?.[1])
      .filter(Boolean)
  : [];
const YAKCC = ARMS.filter((a) => a !== "plain");
const byId = new Map(tasks.map((t) => [t.id, t]));

let entries = null;
/** Whether the root `id`, called as `solve` itself as served, gives every example's answer. */
async function reproduces(id, examples) {
  entries ??= new Map((await defaultModuleDeps.loadIndex(undefined)).entries.map((e) => [e.id, e]));
  const entry = entries.get(id);
  if (!entry) return false;
  const bundle = await defaultModuleDeps.loadBundle(entry, undefined, "ts").catch(() => null);
  if (bundle === null) return false;
  const solve = `export function solve(...a: any[]) { return (${entry.name} as any)(...a); }`;
  return scoreSolution({ id: `part ${id}`, cases: examples }, `${bundle}\n${solve}\n`, null, {
    globals: GLOBALS,
  }).pass;
}

/**
 * Whether a fetch of `id` that is not the job is `part` (lane:reuse, #1667 12-28 21:55; the steward
 * 22:10). (a) The lookup that decided it is the session's last lookup whose answer names `id` (its
 * recorded `candidates`, cneckar/yakcc#2809, or its text); the module, re-run here on that lookup's
 * recorded examples, reproduces every one. (b) The session's final
 * code calls the module's function by its name, other than in its own declaration. (c) The session
 * passes. A fetch with no lookup naming it, or a lookup with no examples, is not part.
 */
async function isPart(row, id) {
  if (row.pass !== true) return false;
  const name = id.slice(id.lastIndexOf("#") + 1).replace(/[$]/g, "\\$");
  const code = row.code ?? "";
  const called = [...code.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(`, "g"))].some(
    (m) => !/function\s*\*?\s*$/.test(code.slice(Math.max(0, m.index - 16), m.index)),
  );
  if (!called) return false;
  const names = (l) =>
    (l.candidates ?? []).some((c) => c.id === id) || (l.answer ?? "").includes(id);
  const lookup = [...(row.lookups ?? [])].reverse().find(names);
  const examples = lookup?.input?.examples;
  return Array.isArray(examples) && examples.length > 0 && (await reproduces(id, examples));
}

const rows = {};
for (const arm of ARMS)
  rows[arm] = readFileSync(join(results, `held-out-5.${arm}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => byId.has(r.task));
for (const arm of YAKCC)
  for (const r of rows[arm]) {
    const t = byId.get(r.task);
    r.job = false;
    r.part = 0;
    r.wrongReuse = 0;
    for (const id of r.fetched ?? []) {
      if (t.class === "fit" && (await doesJob(t, id)).pass) r.job = true;
      else if (t.class === "fit" && (await isPart(r, id))) r.part++;
      else r.wrongReuse++;
    }
    const searches = (r.funnel ?? []).flatMap((b) =>
      (b.events ?? []).filter((e) => e.kind === "search"),
    );
    r.lastDecision = searches.at(-1)?.decision ?? "no lookup";
    r.afterCheck = 0;
    r.afterCheckWrong = 0;
    for (const e of (r.funnel ?? []).flatMap((b) => b.events ?? []))
      if (e.kind === "fetch" && e.afterCheck === true) {
        r.afterCheck++;
        if (t.class !== "fit" || typeof e.root !== "string" || !(await doesJob(t, e.root)).pass)
          r.afterCheckWrong++;
      }
  }

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : Number.NaN);
const passRate = (arm) => mean(rows[arm].map((r) => (r.pass ? 1 : 0)));
const out = { frozen, arms: ARMS, perArm: {}, perTask: {} };
for (const arm of YAKCC) {
  const rs = rows[arm];
  const fitRows = (keep) =>
    rs.filter((r) => byId.get(r.task).class === "fit" && keep(byId.get(r.task)));
  const rate = (sel) => ({
    done: sel.filter((r) => r.job).length,
    runs: sel.length,
    rate: sel.filter((r) => r.job).length / sel.length,
  });
  const notByHand = fitRows((t) => t.size !== "small");
  const wrong = rs.reduce((s, r) => s + r.wrongReuse, 0);
  const part = rs.reduce((s, r) => s + r.part, 0);
  const afterCheckWrong = rs.reduce((s, r) => s + r.afterCheckWrong, 0);
  const pass = passRate(arm);
  const plainPass = rows.plain ? passRate("plain") : null;
  const job = rate(notByHand);
  out.perArm[arm] = {
    job: { ...job, over: "the 8 fit tasks not by-hand-sized", bar: 0.85 },
    jobAllFit: rate(fitRows(() => true)),
    jobByHand: rate(fitRows((t) => t.size === "small")),
    part,
    wrongReuse: wrong,
    wrongReuseOnNearVariants: rs
      .filter((r) => byId.get(r.task).near)
      .reduce((s, r) => s + r.wrongReuse, 0),
    fetchesAfterCheck: {
      all: rs.reduce((s, r) => s + r.afterCheck, 0),
      notDoingTheJob: afterCheckWrong,
    },
    pass,
    plainPass,
    passBar: plainPass === null ? null : plainPass - 0.01,
    met:
      job.rate >= 0.85 &&
      wrong === 0 &&
      afterCheckWrong === 0 &&
      plainPass !== null &&
      pass >= plainPass - 0.01,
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
      part: rs.reduce((s, r) => s + r.part, 0),
      wrongReuse: rs.reduce((s, r) => s + r.wrongReuse, 0),
      pass: rs.filter((r) => r.pass).length,
      decisions,
    };
  }
}
if (rows.plain) {
  const total = (arm) => rows[arm].reduce((s, r) => s + (r.dollars ?? 0), 0);
  out.spendOverPlain = Object.fromEntries(YAKCC.map((arm) => [arm, total(arm) / total("plain")]));
}
console.log(JSON.stringify(out, null, 2));
