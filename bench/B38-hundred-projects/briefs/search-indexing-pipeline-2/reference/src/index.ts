export type Doc = Record<string, unknown>;
export type ChangeEvent = { id: string; op: "upsert" | "delete"; version: number; doc?: Doc };
export type Op = { id: string; op: "upsert" | "delete"; doc?: Doc };

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const positive = (n: number) => Number.isInteger(n) && n > 0;

export function coalesceChanges(events: ChangeEvent[]): ChangeEvent[] {
  const winners = new Map<string, ChangeEvent>();
  for (const e of events) {
    const cur = winners.get(e.id);
    if (!cur || e.version >= cur.version) winners.set(e.id, e);
  }
  return [...winners.values()];
}

export function canonicalize(value: unknown, ignoreKeys: string[] = []): string {
  const ignored = new Set(ignoreKeys);
  const write = (v: unknown): string => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
    if (typeof v === "number" && Number.isFinite(v)) return JSON.stringify(v);
    if (Array.isArray(v)) {
      return `[${Array.from(v, (x) => (x === undefined ? "null" : write(x))).join(",")}]`;
    }
    if (typeof v === "object") {
      const o = v as Doc;
      const parts = Object.keys(o)
        .filter((k) => !ignored.has(k) && o[k] !== undefined)
        .sort(byCode)
        .map((k) => `${JSON.stringify(k)}:${write(o[k])}`);
      return `{${parts.join(",")}}`;
    }
    throw new TypeError("unsupported value");
  };
  return write(value);
}

export function planSync(
  source: { id: string; doc: Doc }[],
  indexed: { id: string; fingerprint: string }[],
  ignoreKeys: string[] = [],
) {
  const unique = <T extends { id: string }>(list: T[]) => {
    const map = new Map<string, T>();
    for (const item of list) {
      if (map.has(item.id)) throw new Error(`duplicate id ${item.id}`);
      map.set(item.id, item);
    }
    return map;
  };
  const src = unique(source);
  const idx = unique(indexed);
  const plan = { create: [] as string[], update: [] as string[], delete: [] as string[], unchanged: [] as string[] };
  for (const [id, { doc }] of src) {
    const old = idx.get(id);
    if (!old) plan.create.push(id);
    else if (old.fingerprint === canonicalize(doc, ignoreKeys)) plan.unchanged.push(id);
    else plan.update.push(id);
  }
  for (const id of idx.keys()) if (!src.has(id)) plan.delete.push(id);
  for (const list of Object.values(plan)) list.sort(byCode);
  return plan;
}

export function chunkText(text: string, { maxWords, overlap }: { maxWords: number; overlap: number }) {
  if (!positive(maxWords) || !Number.isInteger(overlap) || overlap < 0 || overlap >= maxWords) {
    throw new RangeError("invalid chunk options");
  }
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: { index: number; text: string; startWord: number; endWord: number }[] = [];
  for (let start = 0; start < words.length; start += maxWords - overlap) {
    const end = Math.min(words.length, start + maxWords);
    chunks.push({ index: chunks.length, text: words.slice(start, end).join(" "), startWord: start, endWord: end });
    if (end === words.length) break;
  }
  return chunks;
}

export function buildBatches(ops: Op[], { maxOps, maxBytes }: { maxOps: number; maxBytes: number }) {
  if (!positive(maxOps) || !positive(maxBytes)) throw new RangeError("invalid limits");
  const batches: Op[][] = [];
  const rejected: string[] = [];
  let current: Op[] = [];
  let bytes = 0;
  for (const op of ops) {
    const size = new TextEncoder().encode(JSON.stringify(op)).length + 1;
    if (size > maxBytes) {
      rejected.push(op.id);
      continue;
    }
    if (current.length >= maxOps || bytes + size > maxBytes) {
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

export function classifyBulkResults(
  results: { id: string; op: "upsert" | "delete"; status: number }[],
  attempts: Record<string, number>,
  policy: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number },
) {
  const out = {
    succeeded: [] as string[],
    superseded: [] as string[],
    retry: [] as { id: string; attempt: number; delayMs: number }[],
    failed: [] as { id: string; status: number; reason: "rejected" | "exhausted" }[],
  };
  for (const { id, op, status } of results) {
    if ((status >= 200 && status <= 299) || (status === 404 && op === "delete")) out.succeeded.push(id);
    else if (status === 409) out.superseded.push(id);
    else if (status === 429 || (status >= 500 && status <= 599)) {
      const n = (Object.hasOwn(attempts, id) ? attempts[id]! : 0) + 1;
      if (n < policy.maxAttempts) {
        const delayMs = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (n - 1));
        out.retry.push({ id, attempt: n + 1, delayMs });
      } else out.failed.push({ id, status, reason: "exhausted" });
    } else out.failed.push({ id, status, reason: "rejected" });
  }
  return out;
}

export function advanceCheckpoint(state: { committed: number; done: number[] }, acked: number[]) {
  if (acked.some((n) => !Number.isInteger(n) || n < 0)) throw new RangeError("invalid offset");
  const pending = new Set([...state.done, ...acked]);
  let committed = state.committed;
  while (pending.has(committed + 1)) committed++;
  return { committed, done: [...pending].filter((n) => n > committed).sort((a, b) => a - b) };
}
