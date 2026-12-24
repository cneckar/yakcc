// Scores B (own-cards-free) on cost run A from the recomputed cards (cards.jsonl), the package.json
// names at each task's parent (pkgnames.json) and cost run A's rows (holds, fetches, changed files).
// own(id, file) is reuse-gate.ts isOwnPackage(id, filePath) as written: an id whose package has no
// version is own; else own when some package.json above the file (the file's own directory up to the
// root) is named the package's name.
import { readFileSync } from "node:fs";
import { posix } from "node:path";
const S = "/tmp/claude-0/-home-user/3a5a76a8-1859-5a72-9006-2b8f5102a046/scratchpad/bcards";
const rows = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const cards = new Map(rows(`${S}/cards.jsonl`).map((r) => [r.task, r]));
const names = JSON.parse(readFileSync(`${S}/pkgnames.json`, "utf8"));
const parents = JSON.parse(readFileSync(`${S}/parents.json`, "utf8"));
const taskParent = JSON.parse(readFileSync(`${S}/taskparent.json`, "utf8"));
const runA = rows("/tmp/yk-c2/bench/B3v2/results/cost-run-a/claude-haiku-5-5.jsonl").filter((x) => x.arm === "yakcc" && x.rep < 1);
const CODE = /\.(m?[jt]sx?|cjs|cts|mts)$/;
const pkgOf = (id) => {
  const at = id.lastIndexOf("#");
  const parts = (at < 0 ? id : id.slice(0, at)).split("/");
  return parts.slice(0, parts[0]?.startsWith("@") ? 2 : 1).join("/");
};
const own = (id, file, map) => {
  const pkg = pkgOf(id);
  if (!/@\d/.test(pkg)) return true;
  const name = pkg.slice(0, pkg.lastIndexOf("@"));
  let dir = posix.dirname(file);
  for (;;) {
    const m = dir === "." ? "package.json" : `${dir}/package.json`;
    if (map[m] === name) return true;
    if (dir === "." || dir === "/" || dir === "") return false;
    dir = posix.dirname(dir);
  }
};
const out = [];
const per = {};
for (const x of runA) {
  const c = cards.get(x.task);
  const repo = x.task.split("#")[0];
  const idx = parents[repo] ? Object.keys(names[repo]) : [];
  // the task's own parent: parents.json is in pickedTasks order filtered to the sample
  const ev = (x.funnel || []).flatMap((e) => e.events);
  const held = ev.filter((e) => e.kind === "gate.held");
  const shownRow = ev.filter((e) => e.kind === "prompt.cards").map((e) => e.shown);
  const files = (x.changed || []).filter((f) => CODE.test(f) && !f.startsWith(".yakcc/"));
  const par = taskParent[x.task];
  const map = (par && names[repo][par]) || names[repo][Object.keys(names[repo])[0]];
  const shown = c?.shown ?? [];
  const ownAll = (f) => shown.length > 0 && shown.every((id) => own(id, f, map));
  const fileOwn = files.map((f) => ({ f, ownOnly: ownAll(f), nonOwn: shown.filter((id) => !own(id, f, map)) }));
  // An id whose package has no version, or is named as the root package.json is, is own for any file in
  // the repository: the gate walks up to the root, so it meets that package.json from every file.
  const anyFile = (id) => { const p = pkgOf(id); return !/@\d/.test(p) || p.slice(0, p.lastIndexOf("@")) === map["package.json"]; };
  const unversioned = shown.length > 0 && shown.every(anyFile);
  const kind = shown.length === 0 ? "no-cards" : unversioned ? "own-only" : files.length === 0 ? "no-code-change" : fileOwn.every((z) => z.ownOnly) ? "own-only" : fileOwn.some((z) => z.ownOnly) ? "mixed-by-file" : "non-own-shown";
  const fetched = ev.filter((e) => e.kind === "fetch").map((e) => e.root);
  out.push({ task: x.task, kind, held: held.length, why: held.map((e) => e.why), shown, shownCountRow: shownRow, shownCountReplay: shown.length, files: fileOwn, fetched });
  const p = (per[repo] ??= { sessions: 0, held: 0, heldSessions: 0, ownOnlyHeld: 0, ownOnlyHeldSessions: 0, nonOwnHeld: 0, nonOwnHeldSessions: 0, otherHeld: 0, countMismatch: 0 });
  p.sessions++; p.held += held.length; if (held.length) p.heldSessions++;
  if (kind === "own-only") { p.ownOnlyHeld += held.length; if (held.length) p.ownOnlyHeldSessions++; }
  else if (kind === "non-own-shown" || kind === "mixed-by-file") { p.nonOwnHeld += held.length; if (held.length) p.nonOwnHeldSessions++; }
  else p.otherHeld += held.length;
  if (shownRow.length && shownRow[0] !== shown.length) p.countMismatch++;
}
console.log(JSON.stringify(per, null, 1));
for (const t of ["calcom/cal.diy#29857", "calcom/cal.diy#29740", "DayuanJiang/next-ai-draw-io#1102", "DayuanJiang/next-ai-draw-io#1039"]) {
  const o = out.find((z) => z.task === t);
  console.log(t, o?.kind, "held", o?.held, "shown", JSON.stringify(o?.shown), "fetched", o?.fetched.join(" "));
}
for (const o of out.filter((z) => z.kind !== "own-only")) console.log("NOT own-only:", o.task, o.kind, "held", o.held, JSON.stringify(o.files.map((z) => [z.f, z.nonOwn])).slice(0, 300), "rowShown", JSON.stringify(o.shownCountRow));
import("node:fs").then((fs) => fs.writeFileSync(`${S}/score.json`, JSON.stringify({ per, out }, null, 1)));
