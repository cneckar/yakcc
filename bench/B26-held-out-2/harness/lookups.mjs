// SPDX-License-Identifier: Apache-2.0
// Held-out set 2: every lookup the sessions made, per task, from the funnel events the MCP server
// recorded: its decision, whether any candidate ran on the session's examples, and its time.
//   node bench/B26-held-out-2/harness/lookups.mjs [arm ...]   (default: default)
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bench = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { tasks } = await import(pathToFileURL(join(bench, "tasks.mjs")).href);
const arms = process.argv.slice(2);
for (const arm of arms.length ? arms : ["default"]) {
  console.log(`== ${arm}`);
  const rows = readFileSync(join(bench, "results", `held-out-2.${arm}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse);
  for (const t of tasks) {
    const ev = [];
    for (const x of rows.filter((x) => x.task === t.id))
      for (const b of x.funnel ?? [])
        for (const e of b.events ?? []) if (e.kind === "search") ev.push(e);
    const c = {};
    for (const e of ev) {
      const k = `${e.decision} ran${e.ran > 0 ? ">0" : "=0"}`;
      c[k] = (c[k] || 0) + 1;
    }
    const ms = ev.map((e) => e.ms).sort((a, b) => a - b);
    console.log(
      t.id.padEnd(17),
      t.class.padEnd(4),
      "lookups",
      String(ev.length).padStart(3),
      "median ms",
      String(ms[ms.length >> 1]).padStart(5),
      JSON.stringify(c),
    );
  }
}
