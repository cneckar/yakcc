// SPDX-License-Identifier: Apache-2.0
// Held-out set 6's measures (#2347; the steward, #1667 12-28 21:50), written with the tasks and frozen
// before any session runs. Read once; nothing is tuned on it after.
//   node bench/B31-held-out-6/score.mjs        (reads results/held-out-6.<arm>.jsonl)
// Arms: plain, and each default-arm run named when it is run (run.sh). Every fetch a yakcc session makes is
// one of three (the steward's categories):
//   - job: the fetched module does the task's job, as served (B25's job check: a fit task only);
//   - part: on a fit task, a fetched module that is not the job and (a) reproduces every example of the
//     lookup that decided it, re-run here, (b) is called in the session's final code, and (c) the session
//     passes (lane:reuse's definition on #1667, 12-28 21:55, which the steward ruled at 22:10);
//   - wrong reuse: a fetch on a none task, or a fetched module that is neither job nor part (set 5's
//     bar 2, reported beside the bars here, not a bar).
// Each fetch is also removed, false reuse or kept (harness/false-reuse.mjs): bar 2 is false reuse.
// The bars, fixed by the steward before any session ran (#1667, 12-28 22:45, and for set 6 12-29 and
// 12-30 03:55), on each yakcc arm (`main`, `plain`, each run once, 30 seeds a task):
//   1. job rate >= 0.85 over the fit tasks that are not by-hand-sized. Set 6 has 4 (fewer than 6), so bar 1
//      is read pooled with set 5 (the steward, #1667 12-30 06:26): set 6's 4 on the arm, and set 5's 8 as
//      already recorded on `main-2749d2b6` (bench/B30-held-out-5/results/held-out-5.main-2749d2b6.jsonl,
//      scored here with set 5's tasks), 360 sessions. Two builds in one figure, and said so in `over`.
//      Beside it, not a bar: set 6's own rate, and set 5's 8 re-run on the same build under the arm's
//      name, when lane:reuse has run them ("set 5 re-run on a build that carries a fix found on set 5");
//   2. false reuse 0 (the steward, #1667 12-29 18:11): a fetched module in the session's final code,
//      called, on a session that fails, or on a none task called without an adapter the hidden tests
//      exercise (a none task's hidden tests include the case that tells the near module apart, so a
//      passing session's adapter was exercised). Fetched-and-removed is waste, reported beside the bars
//      with its share of spend, not a bar. Set 6's README and this scorer carried set 5's bar 2 (wrong
//      reuse 0) when frozen; corrected before any of set 6 was read (#1667 12-30 16:04, lane:reuse);
//   3. no fetch after a `check` of a module that does not do the job;
//   4. pass not below plain's by more than one percentage point (5 of 540 sessions).
// A `part` fetch is not wrong reuse (the steward's item 5 of 12-28 20:45); it is reported beside the bars.
// Beside them, not bars: the job rate over all 12 fit tasks and over the 4 by hand, wrong reuse (set 5's
// bar 2) overall and on the near variants, waste (fetched and removed) with its share of spend, the kept
// fetches by task, each session's last lookup decision per task, and spend over plain.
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
      .map((f) => /^held-out-6\.(.+)\.jsonl$/.exec(f)?.[1])
      .filter(Boolean)
  : [];
const YAKCC = ARMS.filter((a) => a !== "plain");
const byId = new Map(tasks.map((t) => [t.id, t]));
// Set 5, for bar 1 pooled (the steward, #1667 12-30 03:55).
const SET5 = join(repo, "bench", "B30-held-out-5");
const set5 = new Map(
  (await import(pathToFileURL(join(SET5, "tasks.mjs")).href)).tasks.map((t) => [t.id, t]),
);
/** The set 5 arm whose recorded rows bar 1 pools with (the steward, #1667 12-30 06:26). */
const SET5_BAR_ARM = "main-2749d2b6";
/** Set 5's rows of `arm` on its fit tasks not by-hand-sized, each with `job`, or null without them. */
async function set5Rows(arm) {
  const f = join(SET5, "results", `held-out-5.${arm}.jsonl`);
  if (!existsSync(f)) return null;
  const rs = readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => set5.get(r.task)?.class === "fit" && set5.get(r.task).size !== "small");
  for (const r of rs) {
    r.job = false;
    for (const id of r.fetched ?? []) if ((await doesJob(set5.get(r.task), id)).pass) r.job = true;
  }
  return rs;
}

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
  rows[arm] = readFileSync(join(results, `held-out-6.${arm}.jsonl`), "utf8")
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
  const use = falseReuse(rs);
  const part = rs.reduce((s, r) => s + r.part, 0);
  const afterCheckWrong = rs.reduce((s, r) => s + r.afterCheckWrong, 0);
  const pass = passRate(arm);
  const plainPass = rows.plain ? passRate("plain") : null;
  const own = rate(notByHand);
  const five = await set5Rows(SET5_BAR_ARM);
  const rerun = await set5Rows(arm);
  const job =
    five === null ? { done: null, runs: null, rate: null } : rate([...notByHand, ...five]);
  out.perArm[arm] = {
    job: {
      ...job,
      over:
        five === null
          ? `not read: no set 5 rows of ${SET5_BAR_ARM} (bench/B30-held-out-5/results)`
          : `set 6's 4 fit tasks not by-hand-sized on ${arm} and set 5's 8 as recorded on ${SET5_BAR_ARM}, pooled (${notByHand.length} + ${five.length} sessions; two builds in one figure)`,
      bar: 0.85,
    },
    jobSet6: { ...own, over: "set 6's 4 fit tasks not by-hand-sized" },
    set5Rerun:
      rerun === null
        ? null
        : {
            ...rate(rerun),
            over: `set 5's 8 fit tasks not by-hand-sized re-run on ${arm}: a build that carries a fix found on set 5 (a reading, not a bar)`,
          },
    jobAllFit: rate(fitRows(() => true)),
    jobByHand: rate(fitRows((t) => t.size === "small")),
    part,
    falseReuse: use.falseReuse,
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
      job.rate === null
        ? null
        : job.rate >= 0.85 &&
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
      falseReuse: rs.reduce((s, r) => s + fetchUse(r).falseReuse, 0),
      removed: rs.reduce((s, r) => s + fetchUse(r).removed, 0),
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
