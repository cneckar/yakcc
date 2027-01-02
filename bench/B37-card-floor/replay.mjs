// SPDX-License-Identifier: Apache-2.0
// Card-relevance replay (#2957 gap 5): for each held-out task's prompt (sets 1-7, as B18 sends it) and the
// uncovered-domain prompts in uncovered.json, the three cards the prompt hook showed before the floor, each
// card's cosine to the prompt and BM25 score, and the task's own module's. No session runs.
//   node bench/B37-card-floor/replay.mjs <repo> <module-index.cache.json> <out.jsonl> bench/B37-card-floor
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [repo, indexFile, outFile] = process.argv.slice(2);
const ds = {
  ...(await import(pathToFileURL(join(repo, "packages/discovery-search/dist/index.js")))),
  ...(await import(pathToFileURL(join(repo, "packages/discovery-search/dist/modules.js")))),
};
const mods = await import(pathToFileURL(join(repo, "packages/mcp-registry/dist/tools/modules.js")));
const index = ds.parseModuleIndex(JSON.parse(readFileSync(indexFile, "utf8")));
const sets = [
  ["1", "B25-held-out-lift"],
  ["2", "B26-held-out-2"],
  ["3", "B27-held-out-3"],
  ["4", "B28-held-out-4"],
  ["5", "B30-held-out-5"],
  ["6", "B31-held-out-6"],
  ["7", "B33-held-out-7"],
];
const { taskPrompt } = await import(
  pathToFileURL(join(repo, "bench/B18-claude-code-session/harness/session.mjs"))
);
const prompts = [];
for (const [set, dir] of sets) {
  const { tasks } = await import(pathToFileURL(join(repo, "bench", dir, "tasks.mjs")));
  for (const t of tasks)
    prompts.push({
      set,
      task: t.id,
      class: t.class,
      lib: t.lib?.id ?? null,
      prompt: taskPrompt(t),
    });
}
for (const [task, prompt] of JSON.parse(
  readFileSync(join(process.argv[5] ?? "", "uncovered.json"), "utf8"),
))
  prompts.push({ set: "uncovered", task, class: "uncovered", lib: null, prompt });
const texts = index.entries.map((e) => e.text);
const norm = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
const bm25All = (q) => {
  const docs = texts.map(ds.tokenize);
  const n = docs.length;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const avgdl = docs.reduce((s, d) => s + d.length, 0) / n;
  const terms = [...new Set(ds.tokenize(q))];
  return docs.map((d) => {
    let s = 0;
    for (const term of terms) {
      const tf = d.filter((t) => t === term).length;
      if (!tf) continue;
      const dfT = df.get(term) ?? 0;
      s +=
        Math.log(1 + (n - dfT + 0.5) / (dfT + 0.5)) *
        ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.length) / avgdl)));
    }
    return s;
  });
};
const same = (a, b) =>
  a && b && (a === b || a.replace(/@[^/]+\//, "/") === b.replace(/@[^/]+\//, "/"));
const rows = [];
for (const p of prompts) {
  const { vector } = await mods.defaultModuleDeps.embed(p.prompt);
  const qn = norm(vector);
  const cos = index.vectors.map((v) => {
    let d = 0;
    for (let j = 0; j < v.length; j++) d += v[j] * vector[j];
    return d / (qn * norm(v));
  });
  const bm = bm25All(p.prompt);
  const hits = ds.searchModules(index, vector, p.prompt, { k: 3 });
  const at = (id) => index.entries.findIndex((e) => e.id === id);
  const shown = hits.map((h) => {
    const i = at(h.entry.id);
    return {
      id: h.entry.id,
      cos: +cos[i].toFixed(4),
      bm25: +bm[i].toFixed(3),
      own:
        same(h.entry.id, p.lib) ||
        (h.otherBuilds ?? []).some((b) => same(b.id, p.lib)) ||
        (h.equivalents ?? []).some((b) => same(b.id, p.lib)),
    };
  });
  const ownI = p.lib ? index.entries.findIndex((e) => same(e.id, p.lib)) : -1;
  rows.push({
    ...p,
    prompt: undefined,
    inPack: ownI >= 0,
    own: ownI >= 0 ? { cos: +cos[ownI].toFixed(4), bm25: +bm[ownI].toFixed(3) } : null,
    ownShown: shown.some((s) => s.own),
    shown,
  });
}
const { writeFileSync } = await import("node:fs");
writeFileSync(outFile, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
console.log(`${rows.length} prompts`);
