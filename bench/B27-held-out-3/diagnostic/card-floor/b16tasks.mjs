// B16's 11 tasks in phase9h-ctl's rows, as fit tasks, for cards.mjs.
import { readFileSync } from "node:fs";
import { tasks as all } from "../../../B16-frontier-parity/tasks.mjs";
const rows = new URL(
  "../../../B16-frontier-parity/results/phase9h-ctl/rows.jsonl",
  import.meta.url,
);
const ids = new Set(
  readFileSync(rows, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).task),
);
export const tasks = all.filter((t) => ids.has(t.id)).map((t) => ({ ...t, class: "fit" }));
