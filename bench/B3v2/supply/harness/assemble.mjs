// Round-robin over the per-repo scans; writes step3/helpers.jsonl and prints counts as JSON.
import { readFileSync, writeFileSync } from "node:fs";
const WORK = process.env.SUPPLY_WORK ?? "/tmp/b3v2-supply";
const OUT = new URL("..", import.meta.url).pathname;
const ORDER = [
  "excalidraw/excalidraw",
  "moeru-ai/airi",
  "calcom/cal.diy",
  "reactive-resume/reactive-resume",
  "DayuanJiang/next-ai-draw-io",
];
const rows = Object.fromEntries(
  ORDER.map((r) => [
    r,
    readFileSync(`${WORK}/${r.replace("/", "__")}.examined.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l)),
  ]),
);
const cands = Object.fromEntries(ORDER.map((r) => [r, rows[r].filter((x) => x.candidate)]));
let total = 0;
let round = 0;
const taken = Object.fromEntries(ORDER.map((r) => [r, 0]));
const picked = [];
while (total < 20) {
  let any = false;
  for (const r of ORDER) {
    const c = cands[r][round];
    if (c === undefined) continue;
    any = true;
    taken[r]++;
    total += c.helpers.length;
    for (const h of c.helpers) picked.push({ round: round + 1, c, h });
  }
  round++;
  if (!any) throw new Error("ran out of scanned candidates in every repo; scan further");
  for (const r of ORDER)
    if (cands[r][round] === undefined && total < 20)
      throw new Error(`${r}: scan has only ${cands[r].length} candidates; scan further`);
}
const counts = {};
for (const r of ORDER) {
  const last = cands[r][taken[r] - 1];
  const upto = rows[r].slice(0, rows[r].indexOf(last) + 1);
  const n = (f) => upto.filter(f).length;
  counts[r] = {
    prCommitsRead: upto.length,
    lastOrder: last.order,
    dupNumber: n((x) => x.failed?.startsWith("number already")),
    bot: n((x) => x.failed === "bot author"),
    inStep2: n((x) => x.failed === "in step2's 25"),
    noSource: n((x) => x.failed === "changes no application source"),
    over400: n((x) => /over 400/.test(x.failed ?? "")),
    candidates: n((x) => x.candidate),
    withHelpers: n((x) => x.candidate && x.helpers.length > 0),
    helpers: upto.reduce((s, x) => s + (x.helpers?.length ?? 0), 0),
    oldestDate: last.date,
    rejectedFunctions: upto.reduce((s, x) => s + (x.rejected?.length ?? 0), 0),
  };
}
const lines = picked.map(({ round, c, h }) =>
  JSON.stringify({
    round,
    repo: c.repo,
    pr: c.number,
    subject: c.subject,
    mergeSha: c.mergeSha,
    parentSha: c.parentSha,
    mergedAt: c.date,
    file: h.file,
    name: h.name,
    startLine: h.line,
    endLine: h.endLine,
    nonBlankLines: h.lines,
    source: h.source,
    tests: h.tests,
    callSites: h.callSites,
    nestedIn:
      c.helpers.find(
        (o) =>
          o !== h &&
          o.file === h.file &&
          o.line <= h.line &&
          o.endLine >= h.endLine &&
          (o.line < h.line || o.endLine > h.endLine),
      )?.name ?? null,
  }),
);
writeFileSync(`${OUT}/helpers.jsonl`, `${lines.join("\n")}\n`);
console.log(
  JSON.stringify(
    {
      rounds: round,
      total,
      counts,
      list: picked.map(
        ({ round, c, h }) =>
          `${round} ${c.repo}#${c.number} ${h.file}:${h.line} ${h.name} (${h.lines}) tests=${h.tests.length} calls=${h.callSites.length}`,
      ),
    },
    null,
    1,
  ),
);
