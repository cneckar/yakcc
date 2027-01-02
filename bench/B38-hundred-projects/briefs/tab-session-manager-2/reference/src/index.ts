export interface Tab { id: string; url: string; title: string; pinned: boolean }
export interface ClosedEntry { windowId: string; tabs: Tab[] }
export interface RestoreStep { id: string; url: string; pinned: boolean; active: boolean; suspended: boolean }
export interface Group { name: string; tabs: { url: string; title: string }[] }
export interface Backup { id: string; createdAt: number }

const count = (n: number) => {
  if (!Number.isInteger(n) || n < 0) throw new RangeError("expected a non-negative integer");
};

export function moveTabs(tabs: Tab[], ids: string[], toIndex: number): Tab[] {
  if (!Number.isInteger(toIndex)) throw new RangeError("toIndex must be an integer");
  const set = new Set(ids);
  const moved = tabs.filter((t) => set.has(t.id));
  const rest = tabs.filter((t) => !set.has(t.id));
  const k = rest.filter((t) => t.pinned).length;
  const pi = Math.min(Math.max(toIndex, 0), k);
  const ui = Math.min(Math.max(toIndex, k), rest.length);
  return [
    ...rest.slice(0, pi), ...moved.filter((t) => t.pinned),
    ...rest.slice(pi, ui), ...moved.filter((t) => !t.pinned),
    ...rest.slice(ui),
  ];
}

export function pushClosed(stack: ClosedEntry[], windowId: string, tabs: Tab[], limit: number): ClosedEntry[] {
  count(limit);
  const kept = tabs.filter((t) => t.url !== "about:blank" && t.url !== "about:newtab");
  const all = kept.length ? [{ windowId, tabs: kept }, ...stack] : stack;
  const out: ClosedEntry[] = [];
  let total = 0;
  for (const e of all) {
    total += e.tabs.length;
    if (total > limit) break;
    out.push(e);
  }
  return out;
}

export function reopenClosed(stack: ClosedEntry[], index = 0) {
  if (!Number.isInteger(index) || index < 0 || index >= stack.length) return null;
  return { entry: stack[index], stack: stack.filter((_, i) => i !== index) };
}

export function diffSessions(before: Tab[], after: Tab[]) {
  const old = new Map(before.map((t) => [t.id, t]));
  const now = new Set(after.map((t) => t.id));
  const common = after.filter((t) => old.has(t.id));
  const prior = before.filter((t) => now.has(t.id));
  return {
    added: after.filter((t) => !old.has(t.id)).map((t) => t.id),
    removed: before.filter((t) => !now.has(t.id)).map((t) => t.id),
    updated: common.filter((t) => {
      const o = old.get(t.id)!;
      return o.url !== t.url || o.title !== t.title || o.pinned !== t.pinned;
    }).map((t) => t.id),
    moved: common.filter((t, i) => prior[i].id !== t.id).map((t) => t.id),
  };
}

export function planRestore(saved: Tab[], openUrls: string[], options: { eagerLimit: number; activeId?: string }) {
  count(options.eagerLimit);
  const open = [...openUrls];
  const skipped: string[] = [];
  const alreadyOpen: string[] = [];
  const todo: Tab[] = [];
  for (const t of saved) {
    if (!/^(https?|file):/i.test(t.url)) { skipped.push(t.id); continue; }
    const i = open.indexOf(t.url);
    if (i >= 0) { open.splice(i, 1); alreadyOpen.push(t.id); } else todo.push(t);
  }
  const ordered = [...todo.filter((t) => t.pinned), ...todo.filter((t) => !t.pinned)];
  const active = ordered.find((t) => t.id === options.activeId) ?? ordered[0];
  let slots = options.eagerLimit - 1;
  const steps: RestoreStep[] = ordered.map((t) => {
    const isActive = t === active;
    return { id: t.id, url: t.url, pinned: t.pinned, active: isActive, suspended: !(isActive || slots-- > 0) };
  });
  return { steps, skipped, alreadyOpen };
}

const clean = (s: string) => s.replace(/\r\n|\r|\n/g, " ").trim();

export function exportText(groups: Group[]): string {
  return groups.filter((g) => g.tabs.length).map((g) => [
    `# ${clean(g.name) || "Untitled"}`,
    ...g.tabs.map((t) => {
      const title = clean(t.title);
      return !title || title === t.url ? t.url : `${t.url} | ${title}`;
    }),
  ].join("\n")).join("\n\n");
}

export function importText(text: string): Group[] {
  const groups: Group[] = [];
  let cur: Group | undefined;
  text.split(/\r?\n/).forEach((raw, n) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith("#")) {
      cur = { name: line.slice(1).trim() || "Untitled", tabs: [] };
      groups.push(cur);
      return;
    }
    const i = line.indexOf(" | ");
    const url = (i < 0 ? line : line.slice(0, i)).trim();
    const title = i < 0 ? "" : line.slice(i + 3).trim();
    if (/\s/.test(url) || !url.includes(":")) throw new SyntaxError(`Invalid url on line ${n + 1}`);
    if (!cur) { cur = { name: "Untitled", tabs: [] }; groups.push(cur); }
    cur.tabs.push({ url, title: title || url });
  });
  return groups.filter((g) => g.tabs.length);
}

export function pruneBackups(backups: Backup[], now: number, policy: { keepLast: number; daily: number; weekly: number }) {
  const { keepLast, daily, weekly } = policy;
  [keepLast, daily, weekly].forEach(count);
  const day = (ms: number) => Math.floor(ms / 86_400_000);
  // epoch day 0 was a Thursday
  const week = (ms: number) => Math.floor((day(ms) + 3) / 7);
  const sorted = [...backups].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const past = sorted.filter((b) => b.createdAt <= now);
  const keep = new Set<Backup>([...sorted.filter((b) => b.createdAt > now), ...past.slice(0, keepLast)]);
  for (const [unit, span] of [[day, daily], [week, weekly]] as const) {
    const seen = new Set<number>();
    for (const b of past) {
      const u = unit(b.createdAt);
      if (!seen.has(u) && unit(now) - u < span) keep.add(b);
      seen.add(u);
    }
  }
  return {
    keep: sorted.filter((b) => keep.has(b)).map((b) => b.id),
    drop: sorted.filter((b) => !keep.has(b)).map((b) => b.id),
  };
}
