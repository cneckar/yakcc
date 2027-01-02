// SPDX-License-Identifier: Apache-2.0
// What each card floor does to the replay's rows (README): node bench/B37-card-floor/floors.mjs [rows.jsonl]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const file =
  process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "results", "rows.jsonl");
const rows = readFileSync(file, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const top = (r) => Math.max(...r.shown.map((s) => s.cos));
const none = rows.filter((r) => r.class === "none");
console.log(
  "| floor | fit tasks losing their own card | in-pack fit tasks left with no card | none tasks with no card | uncovered prompts with a card | cards shown |",
);
console.log("|---:|---:|---:|---:|---:|---:|");
for (const F of [0, 0.58, 0.6, 0.62, 0.64, 0.6496]) {
  const lose = rows.filter(
    (r) => r.class === "fit" && r.ownShown && r.shown.find((s) => s.own).cos < F,
  ).length;
  const bare = rows
    .filter((r) => r.class === "fit" && r.inPack && top(r) < F)
    .map((r) => `${r.set}:${r.task}`);
  const n = none.filter((r) => top(r) < F).length;
  const u = rows.filter((r) => r.class === "uncovered" && top(r) >= F).length;
  const cards = rows.reduce((k, r) => k + r.shown.filter((s) => s.cos >= F).length, 0);
  console.log(
    `| ${F} | ${lose} | ${bare.length}${bare.length ? ` (${bare.join(", ")})` : ""} | ${n} of ${none.length} | ${u} of 3 | ${cards} |`,
  );
}
const own = rows
  .filter((r) => r.class === "fit" && r.ownShown)
  .map((r) => r.shown.find((s) => s.own).cos);
console.log(
  `\nfit tasks shown their own card: ${own.length}; lowest own-card cosine ${Math.min(...own)}`,
);
for (const r of rows.filter((x) => x.class === "uncovered"))
  console.log(
    `${r.task}: top card cosine ${top(r)} (${r.shown.map((s) => s.id.split("#")[1]).join(", ")})`,
  );
