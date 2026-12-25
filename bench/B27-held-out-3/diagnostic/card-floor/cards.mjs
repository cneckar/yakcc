// The prompt hook's cards per task, with their strength (#2347, steward 10:40 step 1).
// node cards.mjs <tasks.mjs> <module-index.cache.json> > cards.json   (YAKCC_AIRGAP=1, built packages)
import { readFileSync } from "node:fs";
const R = new URL("../../../../packages", import.meta.url).pathname.replace(/\/$/, "");
const { searchModules, parseModuleIndex } = await import(`${R}/discovery-search/dist/modules.js`);
const { defaultModuleDeps } = await import(`${R}/mcp-registry/dist/tools/modules.js`);
const [tasksFile, indexFile] = process.argv.slice(2);
const { tasks } = await import(new URL(tasksFile, `file://${process.cwd()}/`).href);
const index = parseModuleIndex(JSON.parse(readFileSync(indexFile, "utf8")));
const prompt = (t) =>
  `${t.spec}\n\nWrite it to \`solution.ts\` in this directory. The file must be self-contained: it may not import anything, so any code it uses must be in the file.`;
// Raw BM25 per entry, as bm25Rank scores it (k1 1.2, b 0.75), without its cut.
const tok = (s) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
function bm25(texts, q) {
  const docs = texts.map(tok),
    n = docs.length,
    df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const avg = docs.reduce((s, d) => s + d.length, 0) / n;
  return docs.map((d) => {
    let s = 0;
    for (const term of new Set(tok(q))) {
      const tf = d.filter((t) => t === term).length;
      if (!tf) continue;
      const dfT = df.get(term) ?? 0;
      s +=
        Math.log(1 + (n - dfT + 0.5) / (dfT + 0.5)) *
        ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.length) / avg)));
    }
    return s;
  });
}
const out = {};
for (const t of tasks) {
  const p = prompt(t);
  const q = (await defaultModuleDeps.embed(p)).vector;
  const hits = searchModules(index, q, p, { k: 3 });
  const pos = new Map(index.entries.map((e, i) => [e.id, i]));
  const b = bm25(
    index.entries.map((e) => e.text),
    p,
  );
  const cards = hits.map((h) => {
    const i = pos.get(h.entry.id),
      v = index.vectors[i];
    let dot = 0;
    for (let j = 0; j < q.length; j++) dot += q[j] * v[j];
    return { id: h.entry.id, dot: +dot.toFixed(4), bm25: +b[i].toFixed(3) };
  });
  out[t.id] = {
    class: t.class,
    shape: t.shape ?? null,
    size: t.size ?? null,
    cards,
    maxDot: Math.max(...cards.map((c) => c.dot)),
    maxBm25: Math.max(...cards.map((c) => c.bm25)),
  };
}
console.log(JSON.stringify(out, null, 1));
