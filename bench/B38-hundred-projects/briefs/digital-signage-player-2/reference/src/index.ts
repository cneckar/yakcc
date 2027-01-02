type Asset = { id: string; hash: string; size: number };
type Range = { start: number; end: number };
type Size = { width: number; height: number };
type Item = { assetId: string; type: "image" | "video" | "web"; durationMs: number };
type Play = { assetId: string; startedAt: number; endedAt: number; completed: boolean };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function planSync(manifest: Asset[], cache: (Asset & { complete: boolean })[]) {
  const wanted = new Map<string, Asset>();
  for (const a of manifest) {
    const p = wanted.get(a.id);
    if (p && (p.hash !== a.hash || p.size !== a.size)) throw new Error(`conflict: ${a.id}`);
    wanted.set(a.id, a);
  }
  const have = new Map(cache.map((c) => [c.id, c]));
  const download: string[] = [];
  const keep: string[] = [];
  let bytesToDownload = 0;
  for (const a of wanted.values()) {
    const c = have.get(a.id);
    if (c && c.complete && c.hash === a.hash && c.size === a.size) keep.push(a.id);
    else {
      download.push(a.id);
      bytesToDownload += a.size;
    }
  }
  const remove = cache.filter((c) => !wanted.has(c.id)).map((c) => c.id);
  return { download, keep, remove, bytesToDownload };
}

export function planEviction(
  entries: { id: string; size: number; lastUsed: number; pinned: boolean }[],
  capacity: number,
  incoming: number,
): string[] | null {
  if (capacity < 0 || incoming < 0) throw new RangeError("negative");
  let used = entries.reduce((s, e) => s + e.size, incoming);
  const out: string[] = [];
  const order = entries
    .filter((e) => !e.pinned)
    .sort((a, b) => a.lastUsed - b.lastUsed || b.size - a.size || cmp(a.id, b.id));
  for (const e of order) {
    if (used <= capacity) break;
    out.push(e.id);
    used -= e.size;
  }
  return used <= capacity ? out : null;
}

export function retryDelay(attempt: number, options: { baseMs: number; maxMs: number; retryAfterSeconds?: number }) {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt");
  const { baseMs, maxMs, retryAfterSeconds = 0 } = options;
  const backoff = baseMs === 0 ? 0 : Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.max(backoff, retryAfterSeconds * 1000);
}

export function missingRanges(totalSize: number, received: Range[], maxChunk: number): Range[] {
  if (!Number.isInteger(maxChunk) || maxChunk < 1) throw new RangeError("maxChunk");
  const out: Range[] = [];
  let pos = 0;
  const fill = (to: number) => {
    for (let s = pos; s < to; s += maxChunk) out.push({ start: s, end: Math.min(to, s + maxChunk) });
  };
  for (const r of received.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start)) {
    fill(Math.min(r.start, totalSize));
    pos = Math.max(pos, r.end);
  }
  fill(totalSize);
  return out;
}

export function fitMedia(media: Size, screen: Size, mode: "contain" | "cover" | "stretch" | "none") {
  if ([media.width, media.height, screen.width, screen.height].some((n) => !(n > 0))) throw new RangeError("size");
  let { width, height } = mode === "stretch" ? screen : media;
  if (mode === "contain" || mode === "cover") {
    const pick = mode === "contain" ? Math.min : Math.max;
    const scale = pick(screen.width / media.width, screen.height / media.height);
    width = Math.round(media.width * scale);
    height = Math.round(media.height * scale);
  }
  return {
    x: Math.floor((screen.width - width) / 2),
    y: Math.floor((screen.height - height) / 2),
    width,
    height,
  };
}

export function summarizePlays(events: Play[], from: number, to: number) {
  if (to <= from) throw new RangeError("window");
  const unique = new Map<string, Play>();
  for (const e of events) {
    const key = JSON.stringify([e.assetId, e.startedAt]);
    const p = unique.get(key);
    if (!p || e.endedAt > p.endedAt || (e.endedAt === p.endedAt && e.completed)) unique.set(key, e);
  }
  const rows = new Map<string, { assetId: string; plays: number; completed: number; totalMs: number }>();
  for (const e of unique.values()) {
    const ms = Math.min(e.endedAt, to) - Math.max(e.startedAt, from);
    if (ms <= 0) continue;
    const row = rows.get(e.assetId) ?? { assetId: e.assetId, plays: 0, completed: 0, totalMs: 0 };
    row.plays++;
    row.totalMs += ms;
    if (e.completed && e.endedAt <= to) row.completed++;
    rows.set(e.assetId, row);
  }
  return [...rows.values()].sort((a, b) => b.totalMs - a.totalMs || cmp(a.assetId, b.assetId));
}

export function selectPlayable(
  items: Item[],
  cachedIds: string[],
  options: { online: boolean; supportedTypes: Item["type"][]; fallback: Item | null },
): Item[] {
  const cached = new Set(cachedIds);
  const out = items.filter(
    (i) =>
      options.supportedTypes.includes(i.type) &&
      i.durationMs > 0 &&
      (i.type === "web" ? options.online : cached.has(i.assetId)),
  );
  if (out.length) return out;
  return options.fallback ? [options.fallback] : [];
}
