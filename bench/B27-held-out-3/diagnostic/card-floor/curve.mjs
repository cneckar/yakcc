import { readFileSync } from "node:fs";
const load = (f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const B = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const here = (f) => new URL(f, import.meta.url).pathname;
const sets = [
  {
    name: "set 2",
    cards: here("set2.cards.json"),
    rows: [`${B}/B26-held-out-2/results/held-out-2.default.jsonl`],
  },
  {
    name: "set 3",
    cards: here("set3.cards.json"),
    rows: [`${B}/B27-held-out-3/results/held-out-3.default.jsonl`],
  },
  {
    name: "B18",
    cards: here("b18.cards.json"),
    rows: ["a", "b", "c"].map(
      (x) => `${B}/B18-claude-code-session/results/claude-haiku-5-5.nr${x}ctl.jsonl`,
    ),
  },
];
const S = [];
for (const s of sets) {
  const cards = JSON.parse(readFileSync(s.cards, "utf8"));
  for (const f of s.rows)
    for (const r of load(f)) {
      if (r.arm !== "yakcc" || r.yakccArm) continue;
      const c = cards[r.task];
      if (!c) continue;
      const cls = c.class ?? "fit";
      const fetched = r.fetched ?? [];
      // A reuse: a fit-task session that fetched and passed (set 2/3: the scorer's job check is stricter; pass+fetch here).
      const reuse = cls === "fit" && fetched.length > 0 && r.pass;
      const fromCard = reuse && fetched.some((id) => c.cards.some((k) => k.id === id));
      S.push({ set: s.name, task: r.task, cls, dot: c.maxDot, reuse, fromCard, size: c.size });
    }
}
const none = S.filter((x) => x.cls === "none"),
  reuses = S.filter((x) => x.reuse);
console.log(
  `sessions: none ${none.length}, fit ${S.length - none.length}, fit reuses ${reuses.length} (from a card ${reuses.filter((x) => x.fromCard).length})`,
);
console.log("thr    none spared   reuses lost (all)   (from a card)   lost by set");
for (let t = 0.6; t <= 0.7001; t += 0.005) {
  const sp = none.filter((x) => x.dot <= t).length,
    lo = reuses.filter((x) => x.dot <= t),
    lc = lo.filter((x) => x.fromCard).length;
  const by = ["set 2", "set 3", "B18"]
    .map(
      (n) =>
        `${n}:${lo.filter((x) => x.set === n).length}/${reuses.filter((x) => x.set === n).length}`,
    )
    .join(" ");
  console.log(
    t.toFixed(3),
    `${sp}/${none.length} (${((sp / none.length) * 100).toFixed(0)}%)`.padEnd(14),
    `${lo.length}/${reuses.length} (${((lo.length / reuses.length) * 100).toFixed(0)}%)`.padEnd(18),
    String(lc).padEnd(14),
    by,
  );
}
const tasksLost = (t) =>
  [...new Set(reuses.filter((x) => x.dot <= t).map((x) => `${x.task}(${x.dot})`))].join(", ");
console.log("\nfit tasks with reuses at <= 0.650:", tasksLost(0.65));
