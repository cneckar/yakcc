// SPDX-License-Identifier: Apache-2.0
// node harness/paired.mjs results/<runA> results/<runB>: B16 pass, A − B paired by task#seed, bootstrap over tasks; per task; national IDs; fetches (#2347);
// passByFetch: [passed, sessions] for fetched and not-fetched sessions, IDs and the rest (12-24 07:10).
import { readFileSync } from "node:fs";
import { mulberry32 } from "../../../scripts/rng.cjs";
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
const rnd = mulberry32(7);
const bs = []; for (let i = 0; i < 10000; i++) bs.push(diff(tasks.map(() => tasks[Math.floor(rnd() * tasks.length)])));
bs.sort((x, y) => x - y);
const ids = ["bulgarian-egn-valid", "czech-birth-number-valid-brief"];
const sum = (k) => Object.values(per).reduce((s, v) => s + v[k], 0);
// Pass rate by whether the session fetched a module, for each arm, on the national-ID tasks and on
// the rest (steward 12-24 07:10: every B16 and B18 report carries this split, counted, not by hand).
const split = (rows) => {
  const out = {};
  for (const [part, inPart] of [["ids", (t) => ids.includes(t)], ["other", (t) => !ids.includes(t)]]) {
    const r = rows.filter((x) => inPart(x.task));
    const f = r.filter((x) => x.fetched?.length);
    const n = r.filter((x) => !x.fetched?.length);
    out[part] = { fetched: [f.filter((x) => x.pass).length, f.length], notFetched: [n.filter((x) => x.pass).length, n.length] };
  }
  return out;
};
console.log(JSON.stringify({ pairs: pairs.length, passA: sum("a"), passB: sum("b"),
  diff: +diff(tasks).toFixed(4), ci95: [bs[250], bs[9750]].map((x) => +x.toFixed(4)),
  idsA: ids.reduce((s, t) => s + (per[t]?.a ?? 0), 0), idsB: ids.reduce((s, t) => s + (per[t]?.b ?? 0), 0),
  fetchA: sum("fetchA"), fetchB: sum("fetchB"), dollarsA: +A.reduce((s, x) => s + x.dollars, 0).toFixed(2),
  dollarsB: +B.reduce((s, x) => s + x.dollars, 0).toFixed(2),
  passByFetchA: split(pairs.map(([a]) => a)), passByFetchB: split(pairs.map(([, b]) => b)), per }, null, 1));
