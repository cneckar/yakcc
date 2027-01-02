export type Schedule = { startDate?: string; endDate?: string; days?: number[]; startTime?: string; endTime?: string };
export type Item = { assetId: string; durationMs: number; schedule?: Schedule };
export type Playlist = { id: string; priority: number; schedule?: Schedule; items: Item[] };
export type Asset = { id: string; hash: string; size: number };
export type CachedAsset = Asset & { lastUsed: number };

const previousDate = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

export function isScheduled(schedule: Schedule, now: string): boolean {
  const [today, time] = now.split("T");
  const { startTime = "00:00", endTime = "24:00" } = schedule;
  if (startTime === endTime) return false;
  let date = today;
  if (startTime < endTime) {
    if (time < startTime || time >= endTime) return false;
  } else if (time < endTime) date = previousDate(today);
  else if (time < startTime) return false;
  if (schedule.startDate && date < schedule.startDate) return false;
  if (schedule.endDate && date > schedule.endDate) return false;
  return !schedule.days || schedule.days.includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

const active = (s: Schedule | undefined, now: string) => !s || isScheduled(s, now);

export function selectPlaylist(playlists: Playlist[], now: string): Playlist | null {
  const found = playlists
    .filter((p) => p.items.length > 0 && active(p.schedule, now))
    .sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return found[0] ?? null;
}

export function playableItems(items: Item[], cachedAssetIds: string[], now: string): Item[] {
  const cached = new Set(cachedAssetIds);
  return items.filter((i) => cached.has(i.assetId) && i.durationMs > 0 && active(i.schedule, now));
}

export function positionAt(items: Item[], elapsedMs: number) {
  const total = items.reduce((sum, i) => sum + Math.max(0, i.durationMs), 0);
  if (total === 0) return null;
  let rest = ((elapsedMs % total) + total) % total;
  for (const [index, { durationMs }] of items.entries()) {
    if (durationMs <= 0) continue;
    if (rest < durationMs) return { index, offsetMs: rest, remainingMs: durationMs - rest };
    rest -= durationMs;
  }
  return null;
}

export function planSync(manifest: Asset[], cached: CachedAsset[], capacityBytes: number) {
  if (capacityBytes < 0) throw new RangeError("capacity");
  const wanted = new Map<string, Asset>();
  for (const a of manifest) if (!wanted.has(a.id)) wanted.set(a.id, a);
  const current = new Map<string, CachedAsset>();
  const remove: string[] = [];
  const unused: CachedAsset[] = [];
  for (const c of cached) {
    const w = wanted.get(c.id);
    if (!w) unused.push(c);
    else if (w.hash === c.hash) current.set(c.id, c);
    else remove.push(c.id);
  }
  let used = [...current.values()].reduce((s, c) => s + c.size, 0);
  const download: string[] = [];
  for (const a of wanted.values()) {
    if (current.has(a.id) || a.size > capacityBytes - used) continue;
    download.push(a.id);
    used += a.size;
  }
  unused.sort((a, b) => a.lastUsed - b.lastUsed || (a.id < b.id ? -1 : 1));
  let total = used + unused.reduce((s, c) => s + c.size, 0);
  for (const c of unused) {
    if (total <= capacityBytes) break;
    remove.push(c.id);
    total -= c.size;
  }
  return { download, remove };
}

export function retryDelay(attempt: number, options: { baseMs: number; maxMs: number }, random: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt");
  if (!(random >= 0 && random < 1)) throw new RangeError("random");
  const ceiling = Math.min(options.maxMs, options.baseMs * 2 ** (attempt - 1));
  return Math.floor(ceiling / 2 + (random * ceiling) / 2);
}
