// B3 v2 report: per class, plain vs yakcc pass, cost and kept (Wilson 95%), the
// opportunity funnels and the passes with an empty diff.
// Usage: node harness/report.cjs <bench dir> <results file> [repo,repo,...]
// The repositories named in the third argument are pooled as the run; any other
// repository in the file is listed beside it, not pooled.
const fs = require("node:fs");

const dir = process.argv[2] ?? ".";
const file = process.argv[3] ?? `${dir}/results/claude-haiku-5-5.jsonl`;
const pooled = (process.argv[4] ?? "excalidraw/excalidraw,DayuanJiang/next-ai-draw-io").split(",");

const readJsonl = (path) =>
  fs
    .readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

const rows = readJsonl(file);
const classes = new Map(
  readJsonl(`${dir}/step3/classes.jsonl`).map((c) => [`${c.repo}#${c.number}`, c.class]),
);

function wilson(k, n, z = 1.96) {
  if (n === 0) return [0, 0];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)];
}

const f = (x) => x.toFixed(3);
const sum = (rs) => rs.reduce((a, r) => a + r.dollars, 0);
const emptyPass = (r) => r.pass && !r.diff?.trim();

function table(selected, label) {
  console.log(`\n## ${label}`);
  for (const klass of ["helper", "none", null]) {
    const rs = selected.filter((r) => klass === null || classes.get(r.task) === klass);
    const tasks = [...new Set(rs.map((r) => r.task))].filter(
      (t) =>
        rs.some((r) => r.task === t && r.arm === "plain") &&
        rs.some((r) => r.task === t && r.arm === "yakcc"),
    );
    const plain = rs.filter((r) => r.arm === "plain" && tasks.includes(r.task));
    const yakcc = rs.filter((r) => r.arm === "yakcc" && tasks.includes(r.task));
    const pp = plain.filter((r) => r.pass).length;
    const yp = yakcc.filter((r) => r.pass).length;
    const kept = yakcc.filter((r) => r.kept > 0).length;
    const n = tasks.length;
    console.log(
      [
        `${klass ?? "all"}: tasks ${n}`,
        `plain pass ${pp}/${n} $${f(sum(plain))}`,
        `yakcc pass ${yp}/${n} $${f(sum(yakcc))}`,
        `cost ratio ${n ? f(sum(yakcc) / sum(plain)) : "-"}`,
        `pass diff ${n ? f((yp - pp) / n) : "-"}`,
        `kept ${kept}/${n} Wilson [${wilson(kept, n).map(f).join(", ")}]`,
        `passes with empty diff: plain ${plain.filter(emptyPass).length}, yakcc ${yakcc.filter(emptyPass).length}`,
      ].join(" | "),
    );
  }
}

table(
  rows.filter((r) => pooled.includes(r.repo)),
  `Pooled (${pooled.join(" + ")})`,
);
for (const repo of [...new Set(rows.map((r) => r.repo))].filter((r) => !pooled.includes(r))) {
  table(
    rows.filter((r) => r.repo === repo),
    `Beside, not pooled: ${repo}`,
  );
}

console.log("\n## Opportunity funnels (yakcc arm)");
for (const r of rows.filter((r) => r.arm === "yakcc" && classes.get(r.task) === "helper")) {
  console.log(
    r.task,
    r.pass ? "pass" : "FAIL",
    `$${f(r.dollars)}`,
    `yakccCalls ${r.yakccCalls} searches ${r.searches} fetched ${r.fetched} settled ${r.settled} kept ${r.kept}`,
  );
}

console.log("\n## Passes with an empty diff");
for (const r of rows.filter(emptyPass)) console.log(r.task, r.arm, classes.get(r.task));

console.log(`\nTotal rows ${rows.length}, $${f(sum(rows))}`);
