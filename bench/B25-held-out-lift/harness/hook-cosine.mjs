// SPDX-License-Identifier: Apache-2.0
// B25: the prompt hook's best-card scores for each task's prompt, offline and read-only, with the
// product's own built search (bench/B3v2/hook-scores/lib.mjs) over the registry an install wrote.
//   node harness/hook-cosine.mjs --registry <project>/.yakcc/registry.sqlite
//     --index <project>/.yakcc/module-index.cache.json [--out results/hook-cosine.jsonl]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPO,
  catalogKey,
  embed,
  hookScores,
  makeFindModulesTool,
  quantiles,
  readCachedIndex,
  readCatalog,
} from "../../B3v2/hook-scores/lib.mjs";
import { tasks } from "../tasks.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const registry = arg("registry");
const cacheFile = arg("index");
const out = arg("out", new URL("../results/hook-cosine.jsonl", import.meta.url).pathname);
if (!registry || !cacheFile) throw new Error("--registry and --index are required");
if (tasks.length === 0)
  throw new Error("tasks.mjs is empty: the set is written after the stack is frozen");
const { taskPrompt } = await import(
  join(REPO, "bench/B18-claude-code-session/harness/session.mjs")
);
const roots = readCatalog(registry);
const model = (await embed("model")).model;
const index = readCachedIndex(cacheFile, catalogKey(roots, model));
if (index === null)
  throw new Error(`the index does not match the registry's catalog (${roots.length} roots)`);
const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
const bm25Cache = index.entries.map((e) => e.text);
const rows = [];
for (const t of tasks) {
  const s = await hookScores(index, taskPrompt(t), { tool, bm25Cache });
  rows.push({
    task: t.id,
    class: t.class,
    size: t.size,
    top1_cos: s.top1_cos,
    shown_max_cos: s.shown_max_cos,
    shown: s.shown.map((x) => x.id),
    toolIds: s.toolIds,
  });
}
writeFileSync(out, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
for (const c of ["fit", "none"]) {
  const xs = rows
    .filter((r) => r.class === c)
    .map((r) => r.shown_max_cos)
    .filter((x) => x !== null);
  console.log(c, xs.length, xs.length ? quantiles(xs) : "-");
}
