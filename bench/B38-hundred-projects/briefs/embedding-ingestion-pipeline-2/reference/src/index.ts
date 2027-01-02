export type ChunkRecord = { id: string; documentId: string; contentHash: string; metadataHash: string };

export function planSync(existing: ChunkRecord[], incoming: ChunkRecord[], removedDocumentIds: string[] = []) {
  const old = new Map(existing.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const docs = new Set(removedDocumentIds);
  const out = { embed: [] as string[], updateMetadata: [] as string[], remove: [] as string[], unchanged: [] as string[] };
  for (const r of incoming) {
    if (seen.has(r.id)) throw new Error(`duplicate id ${r.id}`);
    seen.add(r.id);
    docs.add(r.documentId);
    const prev = old.get(r.id);
    if (!prev || prev.contentHash !== r.contentHash) out.embed.push(r.id);
    else if (prev.metadataHash !== r.metadataHash) out.updateMetadata.push(r.id);
    else out.unchanged.push(r.id);
  }
  out.remove = existing.filter((r) => !seen.has(r.id) && docs.has(r.documentId)).map((r) => r.id);
  return out;
}

export function dedupeTexts(texts: string[]) {
  const index = new Map<string, number>();
  const positions = texts.map((t) => {
    if (!index.has(t)) index.set(t, index.size);
    return index.get(t)!;
  });
  return { unique: [...index.keys()], positions };
}

export function expandVectors(vectors: number[][], positions: number[]): number[][] {
  return positions.map((p) => {
    if (!Number.isInteger(p) || p < 0 || p >= vectors.length) throw new RangeError("bad position");
    return [...vectors[p]];
  });
}

export function packBatches<T extends { tokens: number }>(items: T[], limits: { maxItems: number; maxTokens: number }): T[][] {
  const { maxItems, maxTokens } = limits;
  for (const n of [maxItems, maxTokens]) if (!Number.isInteger(n) || n <= 0) throw new RangeError("bad limit");
  const batches: T[][] = [];
  let total = 0;
  for (const item of items) {
    if (!Number.isInteger(item.tokens) || item.tokens < 0 || item.tokens > maxTokens) throw new RangeError("bad tokens");
    const last = batches[batches.length - 1];
    if (last && last.length < maxItems && total + item.tokens <= maxTokens) {
      last.push(item);
      total += item.tokens;
    } else {
      batches.push([item]);
      total = item.tokens;
    }
  }
  return batches;
}

export function retryDelay(
  attempt: number,
  policy: { baseMs: number; maxMs: number; maxAttempts: number },
  context: { random: number; retryAfterMs?: number },
): number | null {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("bad attempt");
  if (attempt >= policy.maxAttempts) return null;
  const ceiling = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
  const delay = Math.floor(ceiling / 2 + (context.random * ceiling) / 2);
  return Math.max(delay, context.retryAfterMs ?? 0);
}

export function prepareVector(vector: number[], dimension: number): number[] {
  if (vector.length !== dimension || !vector.every((x) => Number.isFinite(x))) throw new RangeError("bad vector");
  const norm = Math.hypot(...vector);
  if (norm === 0) throw new RangeError("zero vector");
  return vector.map((x) => x / norm);
}

type Value = string | number | boolean | string[];

export function flattenMetadata(metadata: Record<string, unknown>): Record<string, Value> {
  const out = new Map<string, Value>();
  const put = (key: string, value: Value) => {
    if (out.has(key)) throw new Error(`key collision ${key}`);
    out.set(key, value);
  };
  const visit = (key: string, v: unknown) => {
    if (v === null || v === undefined) return;
    if (typeof v === "string" || typeof v === "boolean") put(key, v);
    else if (typeof v === "number") {
      if (Number.isFinite(v)) put(key, v);
    } else if (v instanceof Date) {
      if (!Number.isNaN(v.getTime())) put(key, v.toISOString());
    } else if (Array.isArray(v)) {
      if (!Array.from(v).every((x) => typeof x === "string")) throw new TypeError("bad array");
      put(key, [...v]);
    } else if (typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v))) {
      for (const [k, child] of Object.entries(v)) visit(`${key}.${k}`, child);
    } else throw new TypeError("unsupported value");
  };
  for (const [k, v] of Object.entries(metadata)) visit(k, v);
  return Object.fromEntries(out);
}
