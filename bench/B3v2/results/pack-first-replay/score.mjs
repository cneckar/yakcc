// Score pack-first's replay (#2346): per repository and arm, how each lookup ended; "unread for lack of
// time" = an unread whose first line says candidates were not run within the time budget; reuse ids per call.
import { readFileSync } from "node:fs";
const rows = readFileSync(new URL("./replay.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const timeUnread = (r) => r.kind === "unread" && /time budget/.test(r.head);
const recTimeUnread = (r) => /^Decision — unread/.test(r.recorded) && /time budget/.test(r.recorded);
const per = {};
for (const r of rows) {
  const p = ((per[r.repo] ??= {})[r.arm] ??= { calls: 0, reuse: 0, none: 0, unread: 0, unreadForTime: 0, ambiguous: 0, other: 0, msTotal: 0 });
  p.calls++; p.msTotal += r.ms;
  p[["reuse", "none", "unread", "ambiguous"].includes(r.kind) ? r.kind : "other"]++;
  if (timeUnread(r)) p.unreadForTime++;
}
const recorded = {};
for (const r of rows.filter((r) => r.arm === "default")) { const q = (recorded[r.repo] ??= { calls: 0, unreadForTime: 0 }); q.calls++; if (recTimeUnread(r)) q.unreadForTime++; }
console.log(JSON.stringify({ per, recordedInCostRunA: recorded }, null, 1));
const key = (r) => `${r.task}/${r.k}`;
const pf = new Map(rows.filter((r) => r.arm === "pack-first").map((r) => [key(r), r]));
for (const d of rows.filter((r) => r.arm === "default")) {
  const p = pf.get(key(d));
  if (!p || d.kind !== p.kind || d.reuse !== p.reuse) console.log(`DIFF ${key(d)} n=${d.n}\n  default:    ${d.head}\n  pack-first: ${p?.head}`);
}
