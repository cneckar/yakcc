// no-route on B18 against a same-day control (steward 12-24 16:40, #2346); bars as fixed on 12-22:
// (1) job rate on small tasks up, its interval above 0; (2) total spend over plain wholly below 1;
// (3) pass no worse. Files: results/claude-haiku-5-5.nr{a,b,c}{ctl,no-route}.jsonl (each holds the
// run's 39 plain rows and 39 yakcc rows). RUNS=ab limits the runs.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mulberry32 } from "/tmp/yk-rng/scripts/rng.cjs";
const dir = "/tmp/yk-rng/bench/B18-claude-code-session";
const RUNS = (process.env.RUNS ?? "abc").split("");
const file = (run, arm) => `${dir}/results/claude-haiku-5-5.nr${run}${arm}.jsonl`;
const job = (f) =>
  JSON.parse(
    execFileSync("node", ["harness/job.mjs", f], {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 1 << 26,
    }),
  );
const rows = (f) =>
  readFileSync(f, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const cost = (r) => r.costUsd ?? r.cost ?? r.dollars ?? 0;
const rnd = mulberry32(7);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const boot = (items, stat, n = 20000) => {
  const b = [];
  for (let i = 0; i < n; i++)
    b.push(stat(items.map(() => items[Math.floor(rnd() * items.length)])));
  return [q(b, 0.025), q(b, 0.975)];
};
const data = {};
for (const arm of ["ctl", "no-route"])
  data[arm] = RUNS.map((run) => ({
    run,
    rows: rows(file(run, arm)).map((r) => ({ ...r, run })),
    job: job(file(run, arm)),
  }));
const small = [
  ...new Set(data.ctl.flatMap((d) => d.rows.filter((r) => r.size === "small").map((r) => r.task))),
];
// (1) job rate on small tasks: cells (task, run), each the share of that cell's sessions that fetched a module doing the job.
const cells = [];
for (const [i, run] of RUNS.entries())
  for (const t of small) {
    const c = data.ctl[i].job.perTask[t];
    const n = data["no-route"][i].job.perTask[t];
    if (c && n) cells.push({ t, run, ctl: c.job / c.runs, nr: n.job / n.runs });
  }
const jobDiff = (cs) => mean(cs.map((c) => c.nr)) - mean(cs.map((c) => c.ctl));
// (2) total spend over plain, paired by task#seed#run: each arm's yakcc rows against the plain rows of the same file.
const spend = (arm) => {
  const pairs = [];
  for (const d of data[arm]) {
    const plain = new Map(
      d.rows.filter((r) => r.arm === "plain").map((r) => [`${r.task}#${r.seed}`, r]),
    );
    for (const r of d.rows.filter((r) => r.arm === "yakcc")) {
      const p = plain.get(`${r.task}#${r.seed}`);
      if (p) pairs.push([cost(r), cost(p)]);
    }
  }
  const ratio = (ps) => ps.reduce((s, x) => s + x[0], 0) / ps.reduce((s, x) => s + x[1], 0);
  return {
    pairs: pairs.length,
    yakcc: +pairs.reduce((s, x) => s + x[0], 0).toFixed(2),
    plain: +pairs.reduce((s, x) => s + x[1], 0).toFixed(2),
    ratio: ratio(pairs),
    ci95: boot(pairs, ratio),
  };
};
const passOf = (arm, filt = () => true) => {
  const y = data[arm].flatMap((d) => d.rows.filter((r) => r.arm === "yakcc" && filt(r)));
  return `${y.filter((r) => r.pass).length}/${y.length}`;
};
const out = {
  runs: RUNS.join(""),
  smallTasks: small,
  jobRateSmall: {
    ctl: mean(cells.map((c) => c.ctl)),
    noRoute: mean(cells.map((c) => c.nr)),
    diff: jobDiff(cells),
    ci95: boot(cells, jobDiff),
    cells: cells.length,
    perTask: Object.fromEntries(
      small.map((t) => [
        t,
        {
          ctl: +mean(cells.filter((c) => c.t === t).map((c) => c.ctl)).toFixed(2),
          noRoute: +mean(cells.filter((c) => c.t === t).map((c) => c.nr)).toFixed(2),
        },
      ]),
    ),
  },
  jobRateLargeMedium: {
    ctl: mean(data.ctl.map((d) => d.job.jobLargeMedium)),
    noRoute: mean(data["no-route"].map((d) => d.job.jobLargeMedium)),
  },
  spendOverPlain: { ctl: spend("ctl"), noRoute: spend("no-route") },
  pass: {
    ctl: passOf("ctl"),
    noRoute: passOf("no-route"),
    plain: `${data.ctl.flatMap((d) => d.rows.filter((r) => r.arm === "plain")).filter((r) => r.pass).length}/${data.ctl.flatMap((d) => d.rows.filter((r) => r.arm === "plain")).length}`,
    smallCtl: passOf("ctl", (r) => r.size === "small"),
    smallNoRoute: passOf("no-route", (r) => r.size === "small"),
  },
};
console.log(JSON.stringify(out, null, 1));
