// (i), the ladder again: old (eec7a653) against new (main at 956850df). A session wrote a module when one of its
// fetches (yakcc_get_module, or the compile/reference aliases) answered with a written module: not an
// error, a timeout, {"error": ...} or "ready": false. Reads rows.{old,new}.jsonl and the yakcc tool
// calls taken from each session's transcript (yakcc-calls.{old,new}.jsonl), beside this file.
import { readFileSync } from "node:fs";
const S = process.env.ROWS ?? new URL(".", import.meta.url).pathname;
const kind = (a) => {
  if (a.answer === null) return "no-answer";
  const t = a.answer;
  if (/timed out after/.test(t)) return "timeout";
  if (a.isError === true) return "error";
  if (/^\s*\{\s*"error"\s*:/.test(t)) return "refused";
  if (/"ready"\s*:\s*false/.test(t)) return "not_ready";
  const w = /"?written"?\s*:\s*"?([a-z-]+)/.exec(t);
  return w ? w[1] : "wrote";
};
const WROTE = new Set(["wrote", "readable", "types-unchecked", "emitter"]);
const jsonl = (f) => readFileSync(`${S}/${f}`, "utf8").trim().split("\n").map(JSON.parse);
const rows = {};
const kinds = { old: {}, new: {} };
for (const b of ["old", "new"]) {
  const calls = new Map(jsonl(`yakcc-calls.${b}.jsonl`).map((c) => [c.sessionId, c.yakccCalls]));
  rows[b] = jsonl(`rows.${b}.jsonl`).filter((r) => r.arm === "yakcc");
  for (const r of rows[b]) {
    r.wrote = false;
    for (const a of calls.get(r.sessionId) ?? []) {
      if (!/get_module|compile|reference/.test(a.tool)) continue;
      const k = kind(a);
      kinds[b][k] = (kinds[b][k] ?? 0) + 1;
      if (WROTE.has(k)) r.wrote = true;
    }
  }
}
const old = rows.old,
  nw = rows.new;
const by = (rs) => {
  const m = {};
  for (const r of rs) (m[r.task] ??= []).push(r);
  return m;
};
const O = by(old),
  N = by(nw);
const tasks = Object.keys(O).filter((t) => N[t]);
const fetched = (r) => r.wrote;
const fetchTasks = tasks.filter((t) => [...O[t], ...N[t]].some(fetched));
const sum = (a) => a.reduce((s, x) => s + x, 0);
const cost = (r) => r.dollars ?? 0;
const ratio = (ts) =>
  sum(ts.map((t) => sum(N[t].map(cost)))) / sum(ts.map((t) => sum(O[t].map(cost))));
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const bs = [];
for (let b = 0; b < 20000; b++)
  bs.push(ratio(fetchTasks.map(() => fetchTasks[Math.floor(rnd() * fetchTasks.length)])));
bs.sort((a, b) => a - b);
const line = (name, rs) =>
  `${name}: ${rs.length} sessions, wrote ${rs.filter(fetched).length}, pass ${rs.filter((r) => r.pass).length}, $${sum(rs.map(cost)).toFixed(3)}`;
console.log(line("old", old));
console.log(line("new", nw));
console.log("fetch answers old", JSON.stringify(kinds.old), "new", JSON.stringify(kinds.new));
console.log(`fetched tasks (${fetchTasks.length}): ${fetchTasks.join(", ")}`);
console.log(
  `spend new/old on fetched tasks: ${ratio(fetchTasks).toFixed(3)} [${bs[500].toFixed(3)}, ${bs[19499].toFixed(3)}]`,
);
for (const t of tasks)
  console.log(
    `  ${t}: old ${O[t].filter(fetched).length}/${O[t].length} wrote $${sum(O[t].map(cost)).toFixed(3)} | new ${N[t].filter(fetched).length}/${N[t].length} wrote $${sum(N[t].map(cost)).toFixed(3)}`,
  );
