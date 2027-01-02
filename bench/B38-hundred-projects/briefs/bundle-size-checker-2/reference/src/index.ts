const UNITS: Record<string, number> = { b: 1, kb: 1000, kib: 1024, mb: 1e6, mib: 1048576 };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function parseSize(text: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|kib|mb|mib)?$/i.exec(text.trim());
  if (!m) throw new Error(`Invalid size: ${text}`);
  return Math.round(Number(m[1]) * UNITS[(m[2] ?? "b").toLowerCase()]);
}

export function normalizeFileName(path: string): string {
  const cut = path.lastIndexOf("/") + 1;
  const name = path.slice(cut);
  const dot = name.lastIndexOf(".");
  const stem = dot < 0 ? name : name.slice(0, dot);
  const parts = stem.split(/([.-])/);
  let out = parts[0];
  for (let i = 1; i < parts.length; i += 2) {
    const t = parts[i + 1];
    if (!(/^[0-9a-f]{8,}$/i.test(t) && /\d/.test(t))) out += parts[i] + t;
  }
  return path.slice(0, cut) + out + (dot < 0 ? "" : name.slice(dot));
}

export function matchGlob(pattern: string, path: string): boolean {
  const p = pattern.split("/");
  const s = path.split("/");
  const seg = (g: string) =>
    new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]") + "$");
  const go = (i: number, j: number): boolean => {
    if (i === p.length) return j === s.length;
    if (p[i] === "**") return go(i + 1, j) || (j < s.length && go(i, j + 1));
    return j < s.length && seg(p[i]).test(s[j]) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

type Asset = { path: string; size: number };
type Group = { name: string; include: string[]; exclude?: string[]; limit?: string };

export function groupAssets(assets: Asset[], groups: Group[]) {
  if (new Set(groups.map((g) => g.name)).size !== groups.length) throw new Error("Duplicate group name");
  const used = new Set<string>();
  const result = groups.map((g) => {
    const hit = assets.filter(
      (a) => g.include.some((p) => matchGlob(p, a.path)) && !(g.exclude ?? []).some((p) => matchGlob(p, a.path)),
    );
    hit.forEach((a) => used.add(a.path));
    const size = hit.reduce((n, a) => n + a.size, 0);
    const limit = g.limit === undefined ? null : parseSize(g.limit);
    return { name: g.name, files: hit.map((a) => a.path).sort(cmp), size, limit, over: limit !== null && size > limit };
  });
  return { groups: result, ungrouped: assets.map((a) => a.path).filter((p) => !used.has(p)).sort(cmp) };
}

export function attributePackages(modules: Asset[]) {
  const totals = new Map<string, number>();
  for (const m of modules) {
    const s = m.path.replace(/\\/g, "/").split("/");
    const i = s.lastIndexOf("node_modules");
    const name = i < 0 ? "(app)" : s[i + 1].startsWith("@") ? `${s[i + 1]}/${s[i + 2]}` : s[i + 1];
    totals.set(name, (totals.get(name) ?? 0) + m.size);
  }
  return [...totals].map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size || cmp(a.name, b.name));
}

type Snapshot = { commit: string; createdAt: number; status: "success" | "failed" };

export function selectBaseline(history: string[], snapshots: Snapshot[], options: { maxDepth?: number } = {}) {
  const max = options.maxDepth ?? 50;
  for (let depth = 0; depth < history.length && depth <= max; depth++) {
    let best: Snapshot | undefined;
    for (const s of snapshots) {
      if (s.commit === history[depth] && s.status === "success" && (!best || s.createdAt > best.createdAt)) best = s;
    }
    if (best) return { commit: best.commit, createdAt: best.createdAt, depth };
  }
  return null;
}

type Comment = { id: number; author: string; body: string };
type Plan = { action: "create" | "update" | "skip"; id: number | null; body: string | null; deleteIds: number[] };

export function planComment(
  existing: Comment[],
  report: string,
  options: { key: string; botLogin: string; hasChanges: boolean; onlyWhenChanged?: boolean },
): Plan {
  if (!/^[A-Za-z0-9_-]+$/.test(options.key)) throw new Error("Invalid key");
  const lf = (t: string) => t.replace(/\r\n/g, "\n");
  const marker = `<!-- bundle-size:${options.key} -->`;
  const body = lf(`${marker}\n${report}`);
  const ours = existing
    .filter((c) => c.author === options.botLogin && lf(c.body).split("\n")[0] === marker)
    .sort((a, b) => a.id - b.id);
  const deleteIds = ours.slice(1).map((c) => c.id);
  const keep = ours[0];
  if (!keep) {
    if (options.onlyWhenChanged && !options.hasChanges) return { action: "skip", id: null, body: null, deleteIds };
    return { action: "create", id: null, body, deleteIds };
  }
  if (lf(keep.body) === body) return { action: "skip", id: keep.id, body: null, deleteIds };
  return { action: "update", id: keep.id, body, deleteIds };
}
