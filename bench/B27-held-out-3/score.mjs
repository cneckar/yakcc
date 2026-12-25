// SPDX-License-Identifier: Apache-2.0
// Held-out set 3's measures (#2347): the glue arm's bars as proposed at 05:25 UTC 12-25 and ruled in at
// 05:45 (ruling 5), written here with the tasks, before the arm is built or any session runs. Read once;
// nothing is tuned on it after.
//   node bench/B27-held-out-3/score.mjs            (reads results/held-out-3.<arm>.jsonl)
// Per class (fit tasks by `shape`: glue, direct; none):
// - job rate per yakcc arm, with its 95% interval over tasks; over all fit tasks against 0.85;
// - glue arm's bars: job rate on glue-shaped fit tasks >= 0.50 (set 2: 0.12); job rate on direct fit
//   tasks not lower than default's (the paired difference's interval reaches 0 or above); false reuse 0
//   (no none-task session fetches, and every module fetched on a fit task does its job); none-task spend
//   not above default's (ratio of totals, its interval reaches 1 or below); pass >= plain - 0.01;
// - total spend over plain as a ratio of totals, per arm and class, with its 95% interval over tasks;
// - the fetched / not-fetched split per arm (sessions, pass, mean dollars);
// - `yakcc: NONE` markers left in the final code (bar 0).
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const { mulberry32 } = createRequire(import.meta.url)(join(repo, "scripts", "rng.cjs"));
const { tasks, frozen } = await import(pathToFileURL(join(here, "tasks.mjs")).href);
if (frozen === null || tasks.length === 0) {
  console.error("set 3 is not written: no freeze named (tasks.mjs)");
  process.exit(1);
}
process.env.YAKCC_REGISTRY_PATH ??= join(here, ".cache", "registry.sqlite");
const { doesJob } = await import(
  pathToFileURL(join(repo, "bench", "B25-held-out-lift", "harness", "job.mjs")).href
);

const ARMS = ["plain", "default", "glue"];
const YAKCC = ARMS.slice(1);
const byId = new Map(tasks.map((t) => [t.id, t]));
const file = (arm) => join(here, "results", `held-out-3.${arm}.jsonl`);
const rows = {};
for (const arm of ARMS) {
  if (!existsSync(file(arm))) throw new Error(`no rows for ${arm}: ${file(arm)}`);
  rows[arm] = readFileSync(file(arm), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => byId.has(r.task));
}
// Did the session fetch a module that does the job (fit tasks only)? Did it fetch one that does not
// (any fetch on a none task)?
for (const arm of YAKCC)
  for (const r of rows[arm]) {
    r.job = false;
    r.falseReuse = 0;
    const t = byId.get(r.task);
    for (const id of r.fetched ?? []) {
      if (t.class === "fit" && (await doesJob(t, id)).pass) r.job = true;
      else r.falseReuse++;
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
const perTask = (arm, pick, keep = () => true) => {
  const m = new Map();
  for (const r of rows[arm]) {
    if (!keep(byId.get(r.task))) continue;
    const a = m.get(r.task) ?? [];
    a.push(pick(r) ? 1 : 0);
    m.set(r.task, a);
  }
  return new Map([...m].map(([t, a]) => [t, mean(a)]));
};
const fit = (t) => t.class === "fit";
const glueShaped = (t) => fit(t) && t.shape === "glue";
const direct = (t) => fit(t) && t.shape === "direct";
const none = (t) => t.class === "none";
const out = {
  frozen,
  tasks: {
    glue: tasks.filter(glueShaped).length,
    direct: tasks.filter(direct).length,
    none: tasks.filter(none).length,
  },
};

// Job rate per class, per arm (sessions pooled; interval over tasks).
const jobRate = (arm, keep) => {
  const fr = rows[arm].filter((r) => keep(byId.get(r.task)));
  const pt = [...perTask(arm, (r) => r.job, keep).values()];
  return {
    rate: mean(fr.map((r) => (r.job ? 1 : 0))),
    sessions: fr.length,
    ci95OverTasks: boot(pt, mean),
  };
};
out.jobRate = {};
for (const arm of YAKCC)
  out.jobRate[arm] = {
    fit: { ...jobRate(arm, fit), bar: 0.85 },
    glue: jobRate(arm, glueShaped),
    direct: jobRate(arm, direct),
  };

// Each arm against default, paired over tasks.
const paired = (arm, pick, keep) => {
  const a = perTask(arm, pick, keep);
  const d = perTask("default", pick, keep);
  const diffs = [...a].filter(([t]) => d.has(t)).map(([t, v]) => v - d.get(t));
  return { diff: mean(diffs), ci95: boot(diffs, mean), tasks: diffs.length };
};
out.glueAgainstDefault = {
  jobGlue: paired("glue", (r) => r.job, glueShaped),
  jobDirect: paired("glue", (r) => r.job, direct),
  pass: paired("glue", (r) => r.pass),
};

// Total spend over plain, ratio of totals; interval by resampling tasks.
const dollarsByTask = (arm) => {
  const m = new Map();
  for (const r of rows[arm]) m.set(r.task, (m.get(r.task) ?? 0) + (r.dollars ?? 0));
  return m;
};
const plainD = dollarsByTask("plain");
out.spendOverPlain = {};
for (const arm of YAKCC) {
  const d = dollarsByTask(arm);
  const ts = [...d.keys()].filter((t) => plainD.has(t));
  const ratio = (xs) =>
    xs.reduce((s, t) => s + d.get(t), 0) / xs.reduce((s, t) => s + plainD.get(t), 0);
  const byClass = (c) => ratio(ts.filter((t) => byId.get(t).class === c));
  out.spendOverPlain[arm] = {
    ratio: ratio(ts),
    ci95: boot(ts, ratio),
    fit: byClass("fit"),
    none: byClass("none"),
  };
}

// None-task spend, glue over default: ratio of totals, interval by resampling tasks.
{
  const g = dollarsByTask("glue");
  const d = dollarsByTask("default");
  const ts = [...g.keys()].filter((t) => d.has(t) && none(byId.get(t)));
  const ratio = (xs) => xs.reduce((s, t) => s + g.get(t), 0) / xs.reduce((s, t) => s + d.get(t), 0);
  out.noneSpendGlueOverDefault = { ratio: ratio(ts), ci95: boot(ts, ratio) };
}

// False reuse: fetches on none tasks, and fetched modules that do not do a fit task's job.
out.falseReuse = Object.fromEntries(
  YAKCC.map((arm) => [
    arm,
    {
      noneSessionsThatFetched: rows[arm].filter(
        (r) => none(byId.get(r.task)) && (r.fetched ?? []).length > 0,
      ).length,
      fetchesNotDoingTheJob: rows[arm].reduce((s, r) => s + r.falseReuse, 0),
    },
  ]),
);

// Fetched / not fetched.
out.fetchSplit = {};
for (const arm of YAKCC) {
  const split = (f) => {
    const rs = rows[arm].filter((r) => (r.fetched ?? []).length > 0 === f);
    return {
      sessions: rs.length,
      pass: mean(rs.map((r) => (r.pass ? 1 : 0))),
      dollars: mean(rs.map((r) => r.dollars ?? 0)),
    };
  };
  out.fetchSplit[arm] = { fetched: split(true), notFetched: split(false) };
}

// Markers in the final code (bar 0).
out.markers = Object.fromEntries(
  ARMS.map((arm) => [
    arm,
    rows[arm].reduce(
      (s, r) => s + (r.markers ?? (r.code?.match(/yakcc:\s*NONE/g) ?? []).length),
      0,
    ),
  ]),
);
out.pass = Object.fromEntries(
  ARMS.map((arm) => [arm, mean(rows[arm].map((r) => (r.pass ? 1 : 0)))]),
);
// The glue arm's bars (ruling 5): it becomes default only if every one holds.
const lo = (ci) => ci[0];
const hi = (ci) => ci[1];
out.glueBars = {
  jobGlueAtLeast050: out.jobRate.glue.glue.rate >= 0.5,
  jobDirectNotBelowDefault: hi(out.glueAgainstDefault.jobDirect.ci95) >= 0,
  falseReuseZero:
    out.falseReuse.glue.noneSessionsThatFetched === 0 &&
    out.falseReuse.glue.fetchesNotDoingTheJob === 0,
  noneSpendNotAboveDefault: lo(out.noneSpendGlueOverDefault.ci95) <= 1,
  passAtLeastPlainMinus001: out.pass.glue >= out.pass.plain - 0.01,
};
out.glueBars.all = Object.values(out.glueBars).every(Boolean);
console.log(JSON.stringify(out, null, 2));
