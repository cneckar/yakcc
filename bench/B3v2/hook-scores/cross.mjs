// The same prompts over the same libraries, so the scores are comparable side by side:
//   seed        the seed's root catalog (what run 2 had besides the deleted shave)
//   corpus      B18's bench registry index (exactly what B16's G-haiku sessions searched)
//   seed+corpus both (B3 v2 #2232 step 1's --corpus configuration, less the repository shave)
// for B16's 11 task prompts and B3 v2's 118 none-class requests.  -> cross.jsonl
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, catalogKey, embed, hookScores, makeFindModulesTool, parseModuleIndex, readCachedIndex, readCatalog, readJsonl } from "./lib.mjs";

const out = new URL(".", import.meta.url).pathname;
const seed = parseModuleIndex(JSON.parse(readFileSync(join(out, "seed-index.json"), "utf8")));
const b18 = join(REPO, "bench/B18-claude-code-session/.cache");
const model = (await embed("model")).model;
const corpus = readCachedIndex(join(b18, "module-index.cache.json"), catalogKey(readCatalog(join(b18, "registry.sqlite")), model));
if (!corpus) throw new Error("B18 cache stale");
const union = {
  version: 1,
  model,
  entries: [...corpus.entries, ...seed.entries],
  vectors: [...corpus.vectors, ...seed.vectors],
  sources: {},
};
const libs = { seed, corpus, "seed+corpus": union };

const { taskPrompt } = await import(join(REPO, "bench/B18-claude-code-session/harness/session.mjs"));
const { tasks } = await import(join(REPO, "bench/B16-frontier-parity/tasks.mjs"));
const { requestText } = await import(join(REPO, "bench/B3v2/harness/session.mjs"));
const b16Rows = readJsonl(join(REPO, "bench/B16-frontier-parity/results/phase6-default/rows.jsonl"));
const prompts = [...new Set(b16Rows.map((r) => r.task))].map((id) => ({ side: "B16", task: id, text: taskPrompt(tasks.find((t) => t.id === id)) }));
const reqs = new Map(readJsonl(join(REPO, "bench/B3v2/step2/requests.jsonl")).map((r) => [`${r.repo}#${r.number}`, r]));
const run2 = readJsonl(join(REPO, "bench/B3v2/results/run2/claude-haiku-5-5.jsonl"));
for (const c of readJsonl(join(REPO, "bench/B3v2/step3/classes.jsonl")).filter((c) => c.class === "none")) {
  const key = `${c.repo}#${c.number}`;
  if (reqs.has(key)) prompts.push({ side: "B3v2-none", task: key, inRun2Yakcc: run2.some((r) => r.arm === "yakcc" && r.task === key), text: requestText(reqs.get(key)) });
}
const lines = [];
for (const [lib, index] of Object.entries(libs)) {
  const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
  const bm25Cache = index.entries.map((e) => e.text);
  for (const p of prompts) {
    const s = await hookScores(index, p.text, { tool, bm25Cache });
    const { shown, ...rest } = s;
    lines.push({ lib, side: p.side, task: p.task, ...(p.inRun2Yakcc !== undefined ? { inRun2Yakcc: p.inRun2Yakcc } : {}), ...rest });
  }
  console.error(`${lib}: ${index.entries.length} entries, ${prompts.length} prompts`);
}
writeFileSync(join(out, "cross.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
