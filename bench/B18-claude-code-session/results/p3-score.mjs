// P3 (show-outputs) on B18 against today's same-build control (steward 12-24 16:40 item 3; bars from the
// #2347 ruling): S3 no worse, pass no worse, fetch-then-fail not up, spend interval includes 1.
// Files: results/claude-haiku-5-5.nr{a,b,c}{ctl,show-outputs}.jsonl, build ae0cff99.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mulberry32 } from "/tmp/yk-rng/scripts/rng.cjs";
const dir = "/tmp/yk-rng/bench/B18-claude-code-session";
const RUNS = ["a", "b", "c"];
const ARMS = ["ctl", "show-outputs"];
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
const rnd = mulberry32(7);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const boot = (items, stat, n = 20000) => {
  const b = [];
  for (let i = 0; i < n; i++)
    b.push(stat(items.map(() => items[Math.floor(rnd() * items.length)])));
  return [q(b, 0.025), q(b, 0.975)];
};
const D = {};
for (const arm of ARMS)
  D[arm] = RUNS.map((run) => ({ run, rows: rows(file(run, arm)), job: job(file(run, arm)) }));
const yak = (arm) =>
  D[arm].flatMap((d) => d.rows.filter((r) => r.arm === "yakcc").map((r) => ({ ...r, run: d.run })));
const sizes = Object.fromEntries(yak("ctl").map((r) => [r.task, r.size]));
// S3: job rate on large and medium tasks, cells (task, run).
const cells = [];
for (const [i] of RUNS.entries())
  for (const [t, s] of Object.entries(sizes)) {
    if (s === "small") continue;
    const c = D.ctl[i].job.perTask[t];
    const p = D["show-outputs"][i].job.perTask[t];
    if (c && p) cells.push({ t, c: c.job / c.runs, p: p.job / p.runs });
  }
const s3diff = (cs) => mean(cs.map((x) => x.p)) - mean(cs.map((x) => x.c));
// pass and fetch-then-fail, paired by task#seed#run.
const key = (r) => `${r.task}#${r.seed}#${r.run}`;
const P = new Map(yak("show-outputs").map((r) => [key(r), r]));
const pairs = yak("ctl")
  .map((c) => [c, P.get(key(c))])
  .filter((x) => x[1]);
const ftf = (r) => ((r.fetched ?? []).length > 0 && !r.pass ? 1 : 0);
const passD = (ps) => mean(ps.map(([c, p]) => (p.pass ? 1 : 0) - (c.pass ? 1 : 0)));
const ftfD = (ps) => mean(ps.map(([c, p]) => ftf(p) - ftf(c)));
// spend: yakcc over plain of the same file, paired by task#seed; the arm's ratio over the control's.
const spendPairs = (arm) =>
  D[arm].flatMap((d) => {
    const pl = new Map(
      d.rows.filter((r) => r.arm === "plain").map((r) => [`${r.task}#${r.seed}`, r]),
    );
    return d.rows
      .filter((r) => r.arm === "yakcc")
      .map((r) => [
        r.dollars ?? 0,
        pl.get(`${r.task}#${r.seed}`)?.dollars ?? 0,
        key({ ...r, run: d.run }),
      ]);
  });
const ratio = (ps) => ps.reduce((s, x) => s + x[0], 0) / ps.reduce((s, x) => s + x[1], 0);
const sc = spendPairs("ctl");
const sp = spendPairs("show-outputs");
const spMap = new Map(sp.map((x) => [x[2], x]));
const both = sc.map((c) => [c, spMap.get(c[2])]).filter((x) => x[1]);
const armOverCtl = (bs) =>
  bs.reduce((s, [, p]) => s + p[0], 0) / bs.reduce((s, [c]) => s + c[0], 0);
const shown = yak("show-outputs").filter((r) =>
  (r.lookups ?? []).some((l) => /\(your example: /.test(String(l.answer ?? ""))),
).length;
const out = {
  S3: {
    ctl: mean(cells.map((x) => x.c)),
    p3: mean(cells.map((x) => x.p)),
    diff: s3diff(cells),
    ci95: boot(cells, s3diff),
    cells: cells.length,
    perTask: Object.fromEntries(
      [...new Set(cells.map((x) => x.t))].map((t) => [
        t,
        [
          +mean(cells.filter((x) => x.t === t).map((x) => x.c)).toFixed(2),
          +mean(cells.filter((x) => x.t === t).map((x) => x.p)).toFixed(2),
        ],
      ]),
    ),
  },
  pass: {
    ctl: `${pairs.filter(([c]) => c.pass).length}/${pairs.length}`,
    p3: `${pairs.filter(([, p]) => p.pass).length}/${pairs.length}`,
    diff: passD(pairs),
    ci95: boot(pairs, passD),
  },
  fetchThenFail: {
    ctl: pairs.filter(([c]) => ftf(c)).length,
    p3: pairs.filter(([, p]) => ftf(p)).length,
    diff: ftfD(pairs),
    ci95: boot(pairs, ftfD),
  },
  spend: {
    ctlOverPlain: ratio(sc),
    ctlCi: boot(sc, ratio),
    p3OverPlain: ratio(sp),
    p3Ci: boot(sp, ratio),
    p3OverCtl: armOverCtl(both),
    p3OverCtlCi: boot(both, armOverCtl),
    dollars: [
      +sc.reduce((s, x) => s + x[0], 0).toFixed(2),
      +sp.reduce((s, x) => s + x[0], 0).toFixed(2),
    ],
  },
  sessionsShownOutputs: shown,
};
console.log(JSON.stringify(out, null, 1));
