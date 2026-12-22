// SPDX-License-Identifier: Apache-2.0
// node harness/paired.mjs results/<runA> results/<runB>: B16 pass, A − B paired by task#seed, bootstrap over tasks; per task; national IDs; fetches (#2347).
import { readFileSync } from "node:fs";
const load = (d) => readFileSync(`${d}/rows.jsonl`, "utf8").trim().split("\n").map(JSON.parse);
const [A, B] = process.argv.slice(2).map(load);
const key = (x) => `${x.task}#${x.seed}`;
const mb = new Map(B.map((x) => [key(x), x]));
const pairs = A.filter((x) => mb.has(key(x))).map((x) => [x, mb.get(key(x))]);
const tasks = [...new Set(pairs.map(([a]) => a.task))];
const per = Object.fromEntries(tasks.map((t) => {
  const p = pairs.filter(([a]) => a.task === t);
  return [t, { a: p.filter(([a]) => a.pass).length, b: p.filter(([, b]) => b.pass).length, n: p.length,
    fetchA: p.filter(([a]) => a.fetched?.length).length, fetchB: p.filter(([, b]) => b.fetched?.length).length }];
}));
const diff = (ts) => { let s = 0, n = 0; for (const t of ts) { s += per[t].a - per[t].b; n += per[t].n; } return s / n; };
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const bs = []; for (let i = 0; i < 10000; i++) bs.push(diff(tasks.map(() => tasks[Math.floor(rnd() * tasks.length)])));
bs.sort((x, y) => x - y);
const ids = ["bulgarian-egn-valid", "czech-birth-number-valid-brief"];
const sum = (k) => Object.values(per).reduce((s, v) => s + v[k], 0);
console.log(JSON.stringify({ pairs: pairs.length, passA: sum("a"), passB: sum("b"),
  diff: +diff(tasks).toFixed(4), ci95: [bs[250], bs[9750]].map((x) => +x.toFixed(4)),
  idsA: ids.reduce((s, t) => s + (per[t]?.a ?? 0), 0), idsB: ids.reduce((s, t) => s + (per[t]?.b ?? 0), 0),
  fetchA: sum("fetchA"), fetchB: sum("fetchB"), dollarsA: +A.reduce((s, x) => s + x.dollars, 0).toFixed(2),
  dollarsB: +B.reduce((s, x) => s + x.dollars, 0).toFixed(2), per }, null, 1));
