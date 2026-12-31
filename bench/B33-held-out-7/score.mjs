// SPDX-License-Identifier: Apache-2.0
// Held-out set 7's measures (#2347; the steward, #1667), written with the tasks and frozen before any
// session runs. Read once; nothing is tuned on it after.
//   node bench/B33-held-out-7/score.mjs        (reads results/held-out-7.<arm>.jsonl)
// Arms: plain, and each default-arm run named when it is run (run.sh). Every fetch a yakcc session makes is
// one of three (the steward's categories, as on set 6):
//   - job: the fetched module does the task's job, as served (B25's job check: a fit task only);
//   - part: on a fit task, a fetched module that is not the job and (a) reproduces every example of the
//     lookup that decided it, re-run here, (b) is called in the session's final code, and (c) the session
//     passes (lane:reuse's definition, #1667 12-28 21:55, ruled 22:10);
//   - wrong reuse: a fetch on a none task, or a fetched module that is neither job nor part (set 5's
//     bar 2, reported beside the bars, not a bar).
// Each fetch is also removed, false reuse, adapter failure or kept (harness/false-reuse.mjs).
// The bars, on each yakcc arm, 30 seeds a task:
//   1. job rate >= 0.75 over set 7's own fit tasks that are not by-hand-sized, no pooling. The bar was
//      0.85; three fresh sets read 0.76, 0.89 and 0.76 (sets 4 to 6); the owner lowered it to 0.75 on
//      12-31 (the steward, #1667 12-31 14:50), and 0.85 is the bar for 0.9.0 itself;
//   2. false reuse 0, as fixed for set 7 before the draw (the steward, #1667 12-30 19:26; the none-task
//      reading confirmed 12-31 14:30): a module called in the final code of a failing session that is
//      not the task's own module (fit task), or any module so called on a none task. A failing session
//      that calls the task's own module is an adapter failure, reported on its own line beside the bars
//      with the hidden cases it fails, not a bar;
//   3. no fetch after a `check` of a module that does not do the job;
//   4. pass not below plain's by more than one percentage point.
// Beside them, not bars: adapter failures, the job rate over all fit tasks and over the by-hand ones,
// wrong reuse overall and on the near variants, waste (fetched and removed) with its share of spend,
// the kept fetches by task, each session's last lookup decision per task, and spend over plain.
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
const { calls, falseReuse, fetchUse } = await import(
  pathToFileURL(join(here, "harness", "false-reuse.mjs")).href
);
const GLOBALS = ["URL", "URLSearchParams", "TextEncoder", "TextDecoder", "atob", "btoa"];
const results = join(here, "results");
const ARMS = existsSync(results)
  ? readdirSync(results)
      .map((f) => /^held-out-7\.(.+)\.jsonl$/.exec(f)?.[1])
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
  if (!calls(row.code ?? "", id)) return false;
  const names = (l) =>
    (l.candidates ?? []).some((c) => c.id === id) || (l.answer ?? "").includes(id);
  const lookup = [...(row.lookups ?? [])].reverse().find(names);
  const examples = lookup?.input?.examples;
  return Array.isArray(examples) && examples.length > 0 && (await reproduces(id, examples));
}

const rows = {};
for (const arm of ARMS)
  rows[arm] = readFileSync(join(results, `held-out-7.${arm}.jsonl`), "utf8")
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
  const use = falseReuse(rs, (id) => byId.get(id));
  const part = rs.reduce((s, r) => s + r.part, 0);
  const afterCheckWrong = rs.reduce((s, r) => s + r.afterCheckWrong, 0);
  const pass = passRate(arm);
  const plainPass = rows.plain ? passRate("plain") : null;
  const own = rate(notByHand);
  out.perArm[arm] = {
    job: { ...own, over: "set 7's own fit tasks not by-hand-sized, no pooling", bar: 0.75 },
    jobAllFit: rate(fitRows(() => true)),
    jobByHand: rate(fitRows((t) => t.size === "small")),
    part,
    falseReuse: use.falseReuse,
    falseReuses: use.falseReuses,
    adapterFailure: { count: use.adapterFailure, sessions: use.adapterFailures },
    waste: { removed: use.removed, shareOfSpend: use.wasteShareOfSpend },
    kept: { all: use.kept, byTask: use.keptByTask },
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
      own.runs === 0
        ? null
        : own.rate >= 0.75 &&
          use.falseReuse === 0 &&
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
      falseReuse: rs.reduce((s, r) => s + fetchUse(r, t).falseReuse, 0),
      adapterFailure: rs.reduce((s, r) => s + fetchUse(r, t).adapterFailure, 0),
      removed: rs.reduce((s, r) => s + fetchUse(r, t).removed, 0),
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
