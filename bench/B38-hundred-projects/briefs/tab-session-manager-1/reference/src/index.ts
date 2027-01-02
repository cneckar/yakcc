export interface Tab {
  id: number; windowId: number; index: number; url: string; title: string;
  pinned: boolean; active: boolean; audible: boolean; suspended: boolean; lastAccessed: number;
}
export interface SessionTab { url: string; title: string; pinned: boolean }
export interface Session { version: 1; name: string; savedAt: number; windows: { tabs: SessionTab[] }[] }

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function web(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}
const bare = (h: string) => h.replace(/^www\./, "");

export function normalizeUrl(url: string): string {
  const text = url.trim();
  const u = web(text);
  if (!u) return text;
  const name = (p: string) => p.split("=")[0];
  const query = u.search.slice(1).split("&")
    .filter((p) => p !== "" && !/^(utm_.*|fbclid|gclid)$/i.test(name(p)))
    .sort((a, b) => cmp(name(a), name(b)))
    .join("&");
  const port = u.port ? `:${u.port}` : "";
  return `${u.protocol}//${bare(u.hostname)}${port}${u.pathname.replace(/\/+$/, "")}${query ? `?${query}` : ""}`;
}

export function findDuplicates(tabs: Tab[]) {
  const sets = new Map<string, Tab[]>();
  for (const t of tabs) {
    const key = normalizeUrl(t.url);
    sets.set(key, [...(sets.get(key) ?? []), t]);
  }
  return [...sets].flatMap(([url, set]) => {
    const keep = [...set].sort((a, b) =>
      Number(b.pinned) - Number(a.pinned) || Number(b.active) - Number(a.active) ||
      b.lastAccessed - a.lastAccessed || a.id - b.id)[0];
    const closeIds = set.filter((t) => t !== keep && !t.pinned).map((t) => t.id);
    return closeIds.length ? [{ url, keepId: keep.id, closeIds }] : [];
  });
}

export function groupByDomain(tabs: Tab[]) {
  const groups = new Map<string, number[]>();
  for (const t of [...tabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index)) {
    const u = web(t.url);
    const domain = u ? bare(u.hostname) : "other";
    groups.set(domain, [...(groups.get(domain) ?? []), t.id]);
  }
  return [...groups].map(([domain, tabIds]) => ({ domain, tabIds })).sort((a, b) =>
    Number(a.domain === "other") - Number(b.domain === "other") ||
    b.tabIds.length - a.tabIds.length || cmp(a.domain, b.domain));
}

function termScore(title: string, url: string, term: string): number {
  for (let i = title.indexOf(term); i !== -1; i = title.indexOf(term, i + 1)) {
    if (i === 0 || !/[a-z0-9]/.test(title[i - 1])) return 3;
  }
  return title.includes(term) ? 2 : url.includes(term) ? 1 : 0;
}

export function searchTabs(tabs: Tab[], query: string, limit?: number): Tab[] {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new RangeError("bad limit");
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t !== "" && t !== "-");
  const found: { tab: Tab; score: number }[] = [];
  for (const tab of tabs) {
    const title = tab.title.toLowerCase();
    const url = tab.url.toLowerCase();
    let score = 0;
    const ok = terms.every((term) => {
      if (term.startsWith("-")) return !title.includes(term.slice(1)) && !url.includes(term.slice(1));
      const s = termScore(title, url, term);
      score += s;
      return s > 0;
    });
    if (ok) found.push({ tab, score });
  }
  found.sort((a, b) => b.score - a.score || b.tab.lastAccessed - a.tab.lastAccessed || a.tab.id - b.tab.id);
  return found.slice(0, limit).map((f) => f.tab);
}

export function selectTabsToSuspend(tabs: Tab[], options: { now: number; idleMs: number; whitelist?: string[] }): number[] {
  const { now, idleMs, whitelist = [] } = options;
  if (!Number.isFinite(idleMs) || idleMs < 0) throw new RangeError("bad idleMs");
  const allowed = whitelist.map((w) => w.trim().toLowerCase()).filter(Boolean);
  return tabs.filter((t) => {
    const u = web(t.url);
    if (!u || t.suspended || t.active || t.pinned || t.audible) return false;
    if (allowed.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))) return false;
    return now - t.lastAccessed >= idleMs;
  }).sort((a, b) => a.lastAccessed - b.lastAccessed || a.id - b.id).map((t) => t.id);
}

export function serializeSession(name: string, tabs: Tab[], savedAt: number): string {
  if (!name.trim()) throw new Error("empty name");
  const ids = [...new Set(tabs.map((t) => t.windowId))].sort((a, b) => a - b);
  const windows = ids.map((id) => ({
    tabs: tabs.filter((t) => t.windowId === id).sort((a, b) => a.index - b.index)
      .map(({ url, title, pinned }) => ({ url, title, pinned })),
  }));
  return JSON.stringify({ version: 1, name: name.trim(), savedAt, windows });
}

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error("invalid session");
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseSession(text: string): Session {
  const data: unknown = JSON.parse(text);
  check(isObject(data));
  const { version, name, savedAt, windows } = data;
  check(version === 1);
  check(typeof name === "string" && name.trim() !== "");
  check(typeof savedAt === "number" && Number.isFinite(savedAt));
  check(Array.isArray(windows));
  return {
    version: 1, name: name.trim(), savedAt,
    windows: windows.map((w: unknown) => {
      check(isObject(w) && Array.isArray(w.tabs));
      return {
        tabs: (w.tabs as unknown[]).map((t) => {
          check(isObject(t));
          const { url, title = url, pinned = false } = t;
          check(typeof url === "string" && url !== "");
          check(typeof title === "string");
          check(typeof pinned === "boolean");
          return { url, title, pinned };
        }),
      };
    }),
  };
}

export function planRestore(session: Session, openUrls: string[], options: { skipOpen?: boolean } = {}) {
  const open = new Set(options.skipOpen ? openUrls.map(normalizeUrl) : []);
  let skipped = 0;
  const windows = session.windows.flatMap((w) => {
    const kept = w.tabs.filter((t) => !open.has(normalizeUrl(t.url)));
    skipped += w.tabs.length - kept.length;
    const tabs = kept.sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((t, i) => ({
      url: t.url, title: t.title, pinned: t.pinned, active: i === 0, suspended: i > 0 && web(t.url) !== null,
    }));
    return tabs.length ? [{ tabs }] : [];
  });
  return { windows, skipped };
}
