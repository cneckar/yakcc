import { createHash } from "node:crypto";

const positive = (n: number) => Number.isInteger(n) && n > 0;

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+|[ \n]+$/g, "");
}

export function chunkText(text: string, { maxChars, overlap }: { maxChars: number; overlap: number }) {
  if (!positive(maxChars) || !Number.isInteger(overlap) || overlap < 0 || overlap >= maxChars) {
    throw new RangeError("invalid chunk options");
  }
  const chunks: { index: number; start: number; end: number; text: string }[] = [];
  const push = (start: number, end: number) =>
    chunks.push({ index: chunks.length, start, end, text: text.slice(start, end) });
  let start = 0;
  while (start < text.length) {
    if (text.length - start <= maxChars) {
      push(start, text.length);
      break;
    }
    const find = (ok: (e: number) => boolean) => {
      for (let e = start + maxChars; e > start + overlap; e--) if (ok(e)) return e;
      return undefined;
    };
    const end =
      find((e) => e >= 2 && text[e - 1] === "\n" && text[e - 2] === "\n") ??
      find((e) => text[e - 1] === " " || text[e - 1] === "\n") ??
      start + maxChars;
    push(start, end);
    start = end - overlap;
  }
  return chunks;
}

export function buildRecords(documentId: string, chunks: string[]) {
  if (documentId === "" || documentId.includes("#")) throw new Error("invalid document id");
  return chunks.map((text, index) => ({
    id: `${documentId}#${index}`,
    documentId,
    index,
    text,
    hash: createHash("sha256").update(text, "utf8").digest("hex"),
  }));
}

export function planSync<T extends { id: string; hash: string }>(
  existing: { id: string; hash: string }[],
  incoming: T[],
) {
  const stored = new Map(existing.map((r) => [r.id, r.hash]));
  const wanted = new Set(incoming.map((r) => r.id));
  if (stored.size !== existing.length || wanted.size !== incoming.length) throw new Error("duplicate id");
  return {
    upsert: incoming.filter((r) => stored.get(r.id) !== r.hash),
    remove: existing.map((r) => r.id).filter((id) => !wanted.has(id)).sort(),
    unchanged: incoming.filter((r) => stored.get(r.id) === r.hash).map((r) => r.id),
  };
}

export function batchTexts(texts: string[], { maxItems, maxTokens }: { maxItems: number; maxTokens: number }) {
  if (!positive(maxItems) || !positive(maxTokens)) throw new RangeError("invalid limits");
  const batches: string[][] = [];
  let used = 0;
  for (const text of texts) {
    const tokens = Math.ceil(text.length / 4);
    if (tokens > maxTokens) throw new RangeError("text too large");
    const current = batches.at(-1);
    if (current && current.length < maxItems && used + tokens <= maxTokens) {
      current.push(text);
      used += tokens;
    } else {
      batches.push([text]);
      used = tokens;
    }
  }
  return batches;
}

export function normalizeVector(vector: number[], dimension: number): number[] {
  if (vector.length !== dimension || !vector.every((x) => Number.isFinite(x))) {
    throw new RangeError("invalid vector");
  }
  const norm = Math.hypot(...vector);
  if (norm === 0) throw new RangeError("zero vector");
  return vector.map((x) => x / norm);
}

export function retryDelay(attempt: number, { baseMs, maxMs }: { baseMs: number; maxMs: number }, random: number) {
  if (!positive(attempt) || !(random >= 0 && random < 1)) throw new RangeError("invalid argument");
  const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.floor(ceiling * (0.5 + random / 2));
}
