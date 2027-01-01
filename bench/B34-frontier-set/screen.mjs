// SPDX-License-Identifier: Apache-2.0
// Item 1's screen (#2876; the steward, 01:26 UTC 01-01). Plain Haiku's rows on seeds 0 to 14 name the hard
// set, and only those seeds: the scoring arms run seeds 15 and up, never the same sessions. A task is hard
// when plain passes fewer than 13 of its 15 screening seeds (B32's HARD_BELOW); a task missing a screening
// seed is not read, and the script stops. The frontier arm takes at most eight hard tasks, the first eight in
// candidate order. It writes results/hard.json once: the hard set is frozen with its screening rows before
// any other arm runs, so a second run refuses.
//   node bench/B34-frontier-set/screen.mjs [results/screen.plain.jsonl]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SCREEN_SEEDS = 15;
export const HARD_BELOW = 13;
export const FRONTIER_MAX = 8;

/**
 * The hard set from plain's screening rows. `order` is the tasks' ids in candidate order; rows are B18's
 * ({ task, seed, pass }), a seed recorded twice keeping its last row (a resumed run).
 */
export function screen(rows, order) {
  const bySeed = new Map(order.map((id) => [id, new Map()]));
  for (const r of rows) {
    if (!bySeed.has(r.task)) throw new Error(`a row for a task not in the set: ${r.task}`);
    if (r.seed >= SCREEN_SEEDS)
      throw new Error(`a scoring seed in the screen: ${r.task} seed ${r.seed}`);
    bySeed.get(r.task).set(r.seed, r);
  }
  const passes = {};
  for (const id of order) {
    const s = bySeed.get(id);
    const missing = Array.from({ length: SCREEN_SEEDS }, (_, i) => i).filter((i) => !s.has(i));
    if (missing.length > 0)
      throw new Error(`${id}: screening seeds missing: ${missing.join(", ")}`);
    passes[id] = [...s.values()].filter((r) => r.pass).length;
  }
  const hard = order.filter((id) => passes[id] < HARD_BELOW);
  return { passes, hard, frontier: hard.slice(0, FRONTIER_MAX) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const rowsPath = resolve(process.argv[2] ?? join(here, "results", "screen.plain.jsonl"));
  const out = join(here, "results", "hard.json");
  if (existsSync(out)) {
    console.error("results/hard.json exists: the hard set is frozen once");
    process.exit(1);
  }
  const { tasks } = await import(pathToFileURL(join(here, "tasks.mjs")).href);
  const { candidates } = await import(pathToFileURL(join(here, "candidates.mjs")).href);
  const rootOf = (id) => id.replace(/^((?:@[^/]+\/)?[^@/]+)@[^/]+/, "$1");
  const order = candidates.map((c) => {
    const t = tasks.find((x) => rootOf(x.lib.id) === c.root);
    if (!t) throw new Error(`no task for candidate ${c.root}`);
    return t.id;
  });
  const rows = readFileSync(rowsPath, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const result = screen(rows, order);
  writeFileSync(
    out,
    `${JSON.stringify({ rows: rowsPath.slice(here.length + 1), ...result }, null, 2)}\n`,
  );
  console.log(
    `hard: ${result.hard.length} of ${order.length}; frontier arm: ${result.frontier.join(", ") || "none"}`,
  );
}
