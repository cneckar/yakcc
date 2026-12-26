// #2347 B18 paired analysis: node b18pair2.mjs <armA prefix> <armB prefix> (r2347<p>{a,b,c}); defaults "" and "ctl".
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mulberry32 } from "../../../scripts/rng.cjs";
// B18_PAIR_DIR / B18_PAIR_PREFIX / B18_PAIR_RUNS: which results to read (defaults: the #2347 run's).
const dir = process.env.B18_PAIR_DIR ?? "/tmp/yk-c2/bench/B18-claude-code-session";
const prefix = process.env.B18_PAIR_PREFIX ?? "r2347";
const runs = (p) => (process.env.B18_PAIR_RUNS ?? "abc").split("").map((x) => `${dir}/results/claude-haiku-5-5.${prefix}${p}${x}.jsonl`);
const job = (f) => JSON.parse(execFileSync("node", ["harness/job.mjs", f], { cwd: dir, encoding: "utf8", maxBuffer: 1 << 26 }));
const rows = (f) => readFileSync(f, "utf8").trim().split("\n").map(JSON.parse);
const [A = "", B = "ctl"] = process.argv.slice(2);
const arms = { change: runs(A), ctl: runs(B) };
const out = {};
for (const [k, files] of Object.entries(arms)) {
  const js = files.map(job);
  const per = {};
  for (const j of js) for (const [t, v] of Object.entries(j.perTask)) { per[t] ??= { runs: 0, job: 0 }; per[t].runs += v.runs; per[t].job += v.job; }
  const lm = js.reduce((s, j) => s + j.jobLargeMedium * j.runs, 0); // runs here = large+medium sessions per file
  const rs = files.flatMap((f, i) => rows(f).map((r) => ({ ...r, run: i })));
  out[k] = { perRun: js.map((j) => j.jobLargeMedium), pooled: js.reduce((s, j) => s + j.jobLargeMedium, 0) / js.length, per, rows: rs };
}
const rnd = mulberry32(7);
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const small = new Set(out.change.rows.filter((r) => r.size === "small").map((r) => r.task));
// S3: per task, job share change - control; bootstrap over the 10 large/medium tasks.
const tasks = Object.keys(out.change.per).filter((t) => out.ctl.per[t] && !small.has(t));
const d = tasks.map((t) => out.change.per[t].job / out.change.per[t].runs - out.ctl.per[t].job / out.ctl.per[t].runs);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const bs = []; for (let b = 0; b < 20000; b++) bs.push(mean(tasks.map(() => d[Math.floor(rnd() * d.length)])));
// H4: small-task cost, yakcc rows, paired by task+seed+run; ratio change/control and each vs plain.
const cost = (r) => r.costUsd ?? r.cost ?? r.dollars ?? 0;
const key = (r) => `${r.task}#${r.seed}#${r.run}`;
const cm = new Map(out.ctl.rows.filter((r) => r.arm === "yakcc").map((r) => [key(r), r]));
const pairs = out.change.rows.filter((r) => r.arm === "yakcc" && small.has(r.task) && cm.has(key(r))).map((r) => [cost(r), cost(cm.get(key(r)))]);
const ratio = (p) => mean(p.map((x) => x[0])) / mean(p.map((x) => x[1]));
const br = []; for (let b = 0; b < 20000; b++) br.push(ratio(pairs.map(() => pairs[Math.floor(rnd() * pairs.length)])));
// Pass rate by whether the session fetched a module, small tasks and large/medium apart, as
// [passed, sessions] (steward 12-24 07:10: every B16 and B18 report carries this split).
const passByFetch = (k) => {
  const ys = out[k].rows.filter((r) => r.arm === "yakcc");
  const o = {};
  for (const [part, inPart] of [["largeMedium", (r) => !small.has(r.task)], ["small", (r) => small.has(r.task)]]) {
    const r = ys.filter(inPart);
    const f = r.filter((x) => x.fetched?.length);
    const n = r.filter((x) => !x.fetched?.length);
    o[part] = { fetched: [f.filter((x) => x.pass).length, f.length], notFetched: [n.filter((x) => x.pass).length, n.length] };
  }
  return o;
};
const pass = (k) => out[k].rows.filter((r) => r.arm === "yakcc").reduce((s, r) => s + (r.pass ? 1 : 0), 0) + "/" + out[k].rows.filter((r) => r.arm === "yakcc").length;
console.log(JSON.stringify({ arms: { change: A || "(merged change)", ctl: B }, S3: { change: out.change.perRun, changePooled: out.change.pooled, ctl: out.ctl.perRun, ctlPooled: out.ctl.pooled, pairedByTask: { mean: mean(d), ci95: [q(bs, 0.025), q(bs, 0.975)], perTask: Object.fromEntries(tasks.map((t, i) => [t, +d[i].toFixed(2)])) } }, H4: { smallTasks: [...small], pairs: pairs.length, costRatioChangeOverCtl: ratio(pairs), ci95: [q(br, 0.025), q(br, 0.975)] }, H1pass: { change: pass("change"), ctl: pass("ctl") }, passByFetch: { change: passByFetch("change"), ctl: passByFetch("ctl") } }, null, 1));
