// SPDX-License-Identifier: Apache-2.0
// Item 1's score (#2876; the steward's fixes, 01:26 UTC 01-01), on B32's bars and intervals
// (bench/B32-frontier-cost/score.mjs), unchanged:
//   - H's first half is the screen: plain Haiku on seeds 0-14 is B32's "H, seeds 0-14", so the screen's rows
//     are H's rows for those seeds and B32's rule names the same hard set; it must equal results/hard.json;
//   - 1d (H+y - H > 0) is read on every hard task, seeds 15-29;
//   - 1a and 1c are read on the frontier tasks (the first eight hard in candidate order), the only ones F ran;
//   - 1b is dropped (option C), as B32 reads it when F lacks any of the set's tasks;
//   - reported beside the bars: H+y's pass rate on the hard tasks whose module is machine-shaped and on those
//     whose module is readable (the pack's flag, `readable` on each task).
//   node bench/B34-frontier-set/score.mjs [--json results/score.json]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { score as b32, readRows } from "../B32-frontier-cost/score.mjs";

const rate = (rows) => (rows.length ? rows.filter((r) => r.pass).length / rows.length : null);

/** Scores item 1 from its rows. `hard` and `frontier` are results/hard.json's; `readable` maps a task to its flag. */
export function score({ screen, hy, h, f }, { hard, frontier }, readable) {
  const hRows = [...screen, ...h];
  const all = b32(hy, hRows, f);
  const same =
    all.hard.length === hard.length && [...hard].sort().every((t, i) => t === all.hard[i]);
  if (!same) throw new Error(`B32's rule names ${all.hard.join(",")}, hard.json ${hard.join(",")}`);
  const only = (rows, ts) => rows.filter((r) => ts.includes(r.task));
  const onF = b32(only(hy, frontier), only(hRows, frontier), only(f, frontier));
  const yHard = hy.filter((r) => hard.includes(r.task) && r.seed >= 15 && r.seed < 30);
  return {
    hard,
    frontier,
    bars: {
      "1a": onF.bars.failsAlone["1a"],
      "1c": onF.bars.failsAlone["1c"],
      "1d": all.bars.failsAlone["1d"],
      "1b": "dropped (option C)",
    },
    frontierSubset: onF.hardSubset,
    hardSubset: { ...all.hardSubset, fRate: null, yMinusF: null, costRatio: null, fPerPass: null },
    beside: {
      machineShaped: rate(yHard.filter((r) => readable[r.task] === false)),
      readable: rate(yHard.filter((r) => readable[r.task] === true)),
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const res = (n) => join(here, "results", n);
  const hardJson = JSON.parse(readFileSync(res("hard.json"), "utf8"));
  const { tasks } = await import(pathToFileURL(join(here, "tasks.mjs")).href);
  const hyName = process.argv.find((a) => /^hy\..+\.jsonl$/.test(a)) ?? "hy.main.jsonl";
  const out = score(
    {
      screen: readRows(res("screen.plain.jsonl")),
      hy: readRows(res(hyName)),
      h: readRows(res("h.plain.jsonl")),
      f: readRows(res("f.plain.jsonl")),
    },
    hardJson,
    Object.fromEntries(tasks.map((t) => [t.id, t.readable])),
  );
  const j = process.argv.indexOf("--json");
  if (j > 0) writeFileSync(process.argv[j + 1], `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 2));
}
