// SPDX-License-Identifier: Apache-2.0
//
// bench/starter-pack/widen.mjs
//
// The draw, widened by its own rule (README, "The decision, fixed before the full run"): when the
// list admits fewer than the bar, the draw takes three, then four, packages per topic. Nothing
// else changes, and nothing is searched again: the registry's search order moves from day to day,
// and the draw already recorded, for each topic, every package it looked at, with its dependents
// and whether it qualified. This re-takes from that record by the same ranking as draw.mjs
// (dependents, most first, then name), the first TAKE of each topic, a package taken for an
// earlier topic not taken again, and writes list.json back with the new marks.
//
// Usage: node bench/starter-pack/widen.mjs --take 3

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { take: { type: "string" } } });
const TAKE = Number(values.take);
if (!Number.isInteger(TAKE) || TAKE < 2) throw new Error("--take <n>, at least 2");

const path = join(HERE, "list.json");
const list = JSON.parse(readFileSync(path, "utf8"));
// A package qualified when draw.mjs took it or passed it over only for its rank or an earlier
// topic: every other `why` is a reason it does not qualify.
const qualified = (e) =>
  e.taken === true ||
  /^qualifies, fewer dependents than/.test(e.why) ||
  e.why === "taken for an earlier topic";

const taken = new Set();
for (const topic of list.topics) {
  const qualifying = topic.looked
    .filter(qualified)
    .sort((a, b) => b.dependents - a.dependents || a.name.localeCompare(b.name));
  let n = 0;
  for (const e of qualifying) {
    if (taken.has(e.name)) {
      e.taken = false;
      e.why = "taken for an earlier topic";
    } else if (n < TAKE) {
      e.taken = true;
      const place = ["most", "second most", "third most", "fourth most"][n] ?? `number ${n + 1} by`;
      e.why = `qualifies, ${place} dependents of the topic`;
      taken.add(e.name);
      n++;
    } else {
      e.taken = false;
      e.why = `qualifies, fewer dependents than the ${TAKE} taken`;
    }
  }
  console.log(
    `${topic.category}/${topic.topic}: ${qualifying
      .filter((e) => e.taken)
      .map((e) => `${e.name}@${e.version} (${e.dependents})`)
      .join(", ")}`,
  );
}
list.take = TAKE;
list.widened = `from the draw of ${list.drawn}, by its recorded results`;
writeFileSync(path, `${JSON.stringify(list, null, 2)}\n`);
console.log(`${taken.size} packages taken`);
