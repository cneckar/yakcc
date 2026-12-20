// Shared: recompute the prompt hook's search offline, with the product's own built code.
// The hook: contextForPrompt(prompt) -> search(prompt.trim(), PROMPT_CANDIDATES=3) ->
// searchForPrompt -> yakcc_find_modules handler({need, k:3}) -> searchModules(index, embed(need), need, {k:3}).
// Registries are read READ-ONLY (better-sqlite3 readonly); nothing writes them.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";

export const REPO = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const require = createRequire(`${REPO}/packages/registry/package.json`);
const Database = require("better-sqlite3");

const ds = await import(`${REPO}/packages/discovery-search/dist/modules.js`);
const mods = await import(`${REPO}/packages/mcp-registry/dist/tools/modules.js`);
const ps = await import(`${REPO}/packages/mcp-registry/dist/tools/prompt-search.js`);
const hb = await import(`${REPO}/packages/hooks-base/dist/prompt-context.js`).catch(() =>
  import(`${REPO}/packages/hooks-base/dist/index.js`),
);
export const PROMPT_CANDIDATES = hb.PROMPT_CANDIDATES;
export const PROMPT_MIN_WORDS = hb.PROMPT_MIN_WORDS;
export const { searchModules, bm25Rank, denseRank, tokenize, namedBy, parseModuleIndex } = ds;
export const { indexFromRoots, makeFindModulesTool, defaultModuleDeps } = mods;
export const { catalogKey, readCachedIndex } = ps;

/** The registry's root catalog exactly as prompt-search's catalog() builds it, read-only. */
export function readCatalog(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare("SELECT * FROM root_names ORDER BY exported DESC, closure_chars DESC, pkg, id")
      .all();
    const hasSources = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='shaved_sources'")
      .get();
    const cols = hasSources ? db.prepare("PRAGMA table_info(shaved_sources)").all().map((c) => c.name) : [];
    const lic = new Map();
    if (cols.includes("licence"))
      for (const s of db.prepare("SELECT pkg, licence FROM shaved_sources ORDER BY pkg, file").all())
        if (s.licence && !lic.has(s.pkg)) lic.set(s.pkg, s.licence);
    return rows.map((r) => {
      let closure = [];
      try {
        closure = JSON.parse(r.record).closureKeys ?? [];
      } catch {}
      return {
        pkg: r.pkg,
        id: r.id,
        name: r.name,
        file: r.file,
        exported: r.exported === 1,
        graphRoot: r.graph_root,
        closureSize: r.closure_size,
        closureChars: r.closure_chars,
        version: r.version,
        rendered: r.rendered,
        closure,
        source: r.source,
        ...(lic.has(r.pkg) ? { licence: lic.get(r.pkg) } : {}),
      };
    });
  } finally {
    db.close();
  }
}

export const embed = (t) => defaultModuleDeps.embed(t);

/** Raw BM25 scores, the same formula as bm25Rank (k1 1.2, b 0.75), before its 20% floor. */
export function bm25Scores(texts, query) {
  const docs = texts.map(tokenize);
  const n = docs.length;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const avgdl = n === 0 ? 0 : docs.reduce((s, d) => s + d.length, 0) / n;
  const terms = [...new Set(tokenize(query))];
  return docs.map((d) => {
    let s = 0;
    for (const term of terms) {
      const tf = d.filter((t) => t === term).length;
      if (tf === 0) continue;
      const dfT = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - dfT + 0.5) / (dfT + 0.5));
      s += idf * ((tf * 2.2) / (tf + 1.2 * (1 - 0.75 + (0.75 * d.length) / (avgdl || 1))));
    }
    return s;
  });
}

const dot = (a, b) => {
  let s = 0;
  for (let j = 0; j < a.length; j++) s += a[j] * b[j];
  return s;
};

/**
 * Everything the hook's search knows about a prompt, as numbers. `tool` (optional) is the real
 * find_modules handler, run to check that our top-3 equals what the hook would show.
 */
export async function hookScores(index, prompt, { tool, bm25Cache } = {}) {
  const need = prompt.trim();
  const words = need.split(/\s+/).filter(Boolean).length;
  const q = await embed(need);
  const k = PROMPT_CANDIDATES;
  const hits = searchModules(index, q.vector, need, { k });
  const exported = index.entries.map((e, i) => (e.inner === true ? -1 : i)).filter((i) => i >= 0);
  const cos = index.vectors.map((v) => dot(q.vector, v));
  const bm = bm25Scores(bm25Cache ?? index.entries.map((e) => e.text), need);
  const denseOrder = denseRank(q.vector, index.vectors).slice(0, 200);
  const lexOrder = bm25Rank(index.entries.map((e) => e.text), need).slice(0, 200);
  const idxOf = new Map(index.entries.map((e, i) => [e.id, i]));
  const bmMax = Math.max(0, ...exported.map((i) => bm[i]));
  const card = (h) => {
    const i = idxOf.get(h.entry.id);
    return {
      id: h.entry.id,
      rrf: h.score,
      channels: h.channels,
      cos: cos[i],
      bm25: bm[i],
      denseRank: denseOrder.indexOf(i) + 1 || null,
      lexRank: lexOrder.indexOf(i) + 1 || null,
    };
  };
  const top = hits.map(card);
  const named = namedBy(hits.map((h) => h.entry), need).length;
  let toolIds = null;
  if (tool) {
    const [c] = await tool.handler({ need, k }, undefined);
    const r = JSON.parse(c.text);
    toolIds = (r.candidates ?? []).map((x) => x.id);
  }
  return {
    words,
    hookSearches: words >= PROMPT_MIN_WORDS,
    entries: index.entries.length,
    exportedEntries: exported.length,
    // The best candidate the hook shows (search order), and the shown set.
    top1_rrf: top[0]?.rrf ?? null,
    top1_cos: top[0]?.cos ?? null,
    top1_bm25: top[0]?.bm25 ?? null,
    top1_bm25_rel: top[0] && bmMax > 0 ? top[0].bm25 / bmMax : null,
    top1_both: top[0] ? top[0].channels.length === 2 : null,
    top1_denseRank: top[0]?.denseRank ?? null,
    top1_lexRank: top[0]?.lexRank ?? null,
    // Best over all exported entries, per channel.
    max_cos: Math.max(...exported.map((i) => cos[i])),
    max_bm25: bmMax,
    shown_max_cos: top.length ? Math.max(...top.map((t) => t.cos)) : null,
    gap_rrf_1_2: top.length > 1 ? top[0].rrf - top[1].rrf : null,
    namedInShown: named,
    shown: top,
    toolIds,
    // The card the hook puts first (the tool's order: trust, then entry points first).
    card1_rrf: toolIds ? top.find((t) => t.id === toolIds[0])?.rrf ?? null : null,
    card1_cos: toolIds ? top.find((t) => t.id === toolIds[0])?.cos ?? null : null,
    toolSameSet: toolIds === null ? null : JSON.stringify([...toolIds].sort()) === JSON.stringify(top.map((t) => t.id).sort()),
    toolAgrees: toolIds === null ? null : JSON.stringify(toolIds) === JSON.stringify(top.map((t) => t.id)),
  };
}

/** AUROC: P(score of a positive > score of a negative), ties 1/2. */
export function auroc(pos, neg) {
  if (pos.length === 0 || neg.length === 0) return null;
  let s = 0;
  for (const p of pos) for (const n of neg) s += p > n ? 1 : p === n ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

export function quantiles(xs) {
  const v = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const q = (p) => {
    const h = (v.length - 1) * p;
    const lo = Math.floor(h);
    return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (h - lo);
  };
  return { n: v.length, min: v[0], p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), max: v[v.length - 1] };
}

export function readJsonl(f) {
  return existsSync(f)
    ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
}
