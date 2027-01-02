export type ChangeEvent = { id: string; type: "upsert" | "delete"; version: number; content?: string };
export type SourceEntry = { id: string; hash: string };
export type SyncPlan = { add: string[]; update: string[]; remove: string[]; unchanged: number };
export type IndexOperation =
  | { type: "upsert"; id: string; tokens: string[] }
  | { type: "delete"; id: string };
export type SearchIndex = Record<string, Record<string, number>>;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " };

export function extractText(html: string): string {
  return html
    .replace(
      /<!--[\s\S]*?(?:-->|$)|<(script|style)(?=[\s/>])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
      "",
    )
    .replace(/<(?=[A-Za-z\/!])[^>]*>/g, (tag) =>
      /^<\/?(p|div|br|li|tr|h[1-6])(?=[\s/>])/i.test(tag) ? " " : "",
    )
    .replace(/&(?:(amp|lt|gt|quot|nbsp)|#(\d+));/g, (all, name, num) => {
      if (name) return ENTITIES[name]!;
      const code = Number(num);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/\s+/g, " ")
    .trim();
}

const normalize = (s: string) =>
  s.normalize("NFKD").replace(/[\p{M}'’]/gu, "").toLowerCase();

export function tokenize(text: string, stopWords: string[] = []): string[] {
  const stop = new Set(stopWords.map(normalize));
  return (normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (t) => ([...t].length >= 2 || /^\p{N}+$/u.test(t)) && !stop.has(t),
  );
}

export function chunkText(text: string, size: number, overlap: number) {
  if (!Number.isInteger(size) || size < 1) throw new RangeError("size");
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= size) throw new RangeError("overlap");
  const words = text.split(/\s+/).filter(Boolean);
  const out: { index: number; start: number; text: string }[] = [];
  for (let start = 0; start < words.length; start += size - overlap) {
    out.push({ index: out.length, start, text: words.slice(start, start + size).join(" ") });
    if (start + size >= words.length) break;
  }
  return out;
}

export function coalesceChanges(events: ChangeEvent[]): ChangeEvent[] {
  const latest = new Map<string, ChangeEvent>();
  for (const e of events) {
    const seen = latest.get(e.id);
    if (!seen || e.version >= seen.version) latest.set(e.id, e);
  }
  return [...latest.values()];
}

export function planSync(indexed: Record<string, string>, source: SourceEntry[]): SyncPlan {
  const plan: SyncPlan = { add: [], update: [], remove: [], unchanged: 0 };
  const seen = new Set<string>();
  for (const { id, hash } of source) {
    if (seen.has(id)) throw new Error(`duplicate id: ${id}`);
    seen.add(id);
    if (!Object.hasOwn(indexed, id)) plan.add.push(id);
    else if (indexed[id] !== hash) plan.update.push(id);
    else plan.unchanged++;
  }
  plan.remove = Object.keys(indexed).filter((id) => !seen.has(id));
  plan.add.sort();
  plan.update.sort();
  plan.remove.sort();
  return plan;
}

export function batchOperations<T>(operations: T[], limits: { maxCount: number; maxBytes: number }) {
  for (const n of [limits.maxCount, limits.maxBytes]) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError("limit");
  }
  const batches: T[][] = [];
  const rejected: T[] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const op of operations) {
    const size = new TextEncoder().encode(JSON.stringify(op)).length;
    if (size > limits.maxBytes) {
      rejected.push(op);
      continue;
    }
    if (current.length === limits.maxCount || bytes + size > limits.maxBytes) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(op);
    bytes += size;
  }
  if (current.length) batches.push(current);
  return { batches, rejected };
}

export function applyToIndex(index: SearchIndex, operations: IndexOperation[]): SearchIndex {
  const terms = new Map(
    Object.entries(index).map(([t, docs]) => [t, new Map(Object.entries(docs))]),
  );
  for (const op of operations) {
    for (const docs of terms.values()) docs.delete(op.id);
    if (op.type !== "upsert") continue;
    for (const t of op.tokens) {
      const docs = terms.get(t) ?? new Map<string, number>();
      docs.set(op.id, (docs.get(op.id) ?? 0) + 1);
      terms.set(t, docs);
    }
  }
  return Object.fromEntries(
    [...terms].filter(([, d]) => d.size > 0).map(([t, d]) => [t, Object.fromEntries(d)]),
  );
}

export function search(index: SearchIndex, terms: string[], limit: number) {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("limit");
  const wanted = [...new Set(terms)];
  if (wanted.length === 0) return [];
  const postings = wanted.map((t) => new Map(Object.hasOwn(index, t) ? Object.entries(index[t]!) : []));
  return [...postings[0]!.keys()]
    .filter((id) => postings.every((p) => p.has(id)))
    .map((id) => ({ id, score: postings.reduce((sum, p) => sum + p.get(id)!, 0) }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, limit);
}
