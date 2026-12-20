// B16 phase6-default (G-haiku) sessions: the prompt hook's top-candidate scores per task prompt,
// over B18's bench registry and its cached prompt index (read only), joined to each session.
//   node b16.mjs  -> b16.jsonl, b16-tasks.json
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, catalogKey, embed, hookScores, makeFindModulesTool, readCachedIndex, readCatalog, readJsonl } from "./lib.mjs";

const out = new URL(".", import.meta.url).pathname;
const cache = join(REPO, "bench/B18-claude-code-session/.cache");
const registry = join(cache, "registry.sqlite");
const cacheFile = join(cache, "module-index.cache.json");
const { taskPrompt } = await import(join(REPO, "bench/B18-claude-code-session/harness/session.mjs"));
const { tasks } = await import(join(REPO, "bench/B16-frontier-parity/tasks.mjs"));

const roots = readCatalog(registry);
const model = (await embed("model")).model;
const key = catalogKey(roots, model);
const index = readCachedIndex(cacheFile, key);
if (index === null) throw new Error(`B18 index cache key does not match the registry's catalog (${roots.length} roots)`);
console.error(`B18 catalog ${roots.length} roots; cached index key matches; ${index.entries.length} entries; model ${model}`);
const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
const bm25Cache = index.entries.map((e) => e.text);

const rows = readJsonl(join(REPO, "bench/B16-frontier-parity/results/phase6-default/rows.jsonl"));
const byTask = {};
for (const id of [...new Set(rows.map((r) => r.task))]) {
  const t = tasks.find((x) => x.id === id);
  byTask[id] = await hookScores(index, taskPrompt(t), { tool, bm25Cache });
  const s = byTask[id];
  console.error(id, s.top1_rrf.toFixed(5), s.top1_cos.toFixed(4), s.top1_bm25.toFixed(2), s.toolAgrees, s.shown.map((x) => x.id).join(" | "));
}
const lines = rows.map((r) => {
  const s = byTask[r.task];
  const shownIds = s.toolIds;
  return {
    task: r.task,
    seed: r.seed,
    arm: r.arm,
    fetched: (r.fetched ?? []).length > 0,
    fetchedIds: r.fetched ?? [],
    fetchedShownRank: (r.fetched ?? []).map((f) => shownIds.indexOf(f) + 1),
    pass: r.pass,
    sessionHookShown: r.shown,
    ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== "shown" && k !== "toolIds")),
    shownIds,
  };
});
writeFileSync(join(out, "b16.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
writeFileSync(join(out, "b16-tasks.json"), JSON.stringify({ registry, cacheFile, key, roots: roots.length, byTask }, null, 1));
console.error(`wrote ${lines.length} rows`);
