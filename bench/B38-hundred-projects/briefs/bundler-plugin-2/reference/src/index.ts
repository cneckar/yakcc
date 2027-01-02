export interface Plugin { name: string; enforce?: "pre" | "post"; apply?: "build" | "serve"; after?: string[] }
export interface Edit { start: number; end: number; content: string }
export interface ModuleNode { importers: string[]; selfAccepts?: boolean; acceptedDeps?: string[] }
export interface Chunk { file: string; css?: string[]; assets?: string[]; imports?: string[]; dynamicImports?: string[] }

export function orderPlugins(plugins: Plugin[], command: "build" | "serve"): string[] {
  const active = plugins.filter((p) => !p.apply || p.apply === command);
  if (new Set(active.map((p) => p.name)).size !== active.length) throw new Error("duplicate plugin");
  const out: string[] = [];
  for (const group of ["pre", undefined, "post"]) {
    const pending = active.filter((p) => p.enforce === group);
    const names = new Set(pending.map((p) => p.name));
    const placed = new Set<string>();
    while (pending.length) {
      const i = pending.findIndex((p) => (p.after ?? []).every((n) => !names.has(n) || placed.has(n)));
      if (i < 0) throw new Error("plugin cycle");
      const [p] = pending.splice(i, 1);
      placed.add(p!.name);
      out.push(p!.name);
    }
  }
  return out;
}

function segments(source: string, edits: Edit[]) {
  for (const { start, end } of edits) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > source.length || start > end)
      throw new RangeError("bad edit range");
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || Number(a.end > a.start) - Number(b.end > b.start));
  const out: { text: string; from: number; edited: boolean }[] = [];
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) throw new Error("conflicting edits");
    out.push({ text: source.slice(pos, e.start), from: pos, edited: false });
    out.push({ text: e.content, from: e.start, edited: true });
    pos = e.end;
  }
  out.push({ text: source.slice(pos), from: pos, edited: false });
  return out;
}

export function applyEdits(source: string, edits: Edit[]): string {
  return segments(source, edits).map((s) => s.text).join("");
}

export function originalOffset(source: string, edits: Edit[], offset: number): { offset: number; edited: boolean } {
  const segs = segments(source, edits);
  const length = segs.reduce((n, s) => n + s.text.length, 0);
  if (!Number.isInteger(offset) || offset < 0 || offset > length) throw new RangeError("bad offset");
  let rest = offset;
  for (const s of segs) {
    if (rest < s.text.length) return { offset: s.edited ? s.from : s.from + rest, edited: s.edited };
    rest -= s.text.length;
  }
  return { offset: source.length, edited: false };
}

export function computeHmrUpdate(
  graph: Record<string, ModuleNode>,
  changed: string[],
): { type: "full-reload" } | { type: "update"; boundaries: { boundary: string; via: string }[] } {
  const found = new Map<string, { boundary: string; via: string }>();
  const add = (boundary: string, via: string) => found.set(JSON.stringify([boundary, via]), { boundary, via });
  const path = new Set<string>();
  const walk = (id: string): boolean => {
    const m = graph[id]!;
    if (m.selfAccepts) {
      add(id, id);
      return true;
    }
    if (!m.importers.length) return false;
    path.add(id);
    for (const p of m.importers) {
      if (graph[p]!.acceptedDeps?.includes(id)) add(p, id);
      else if (path.has(p) || !walk(p)) return false;
    }
    path.delete(id);
    return true;
  };
  for (const id of changed) {
    if (!Object.hasOwn(graph, id)) continue;
    path.clear();
    if (!walk(id)) return { type: "full-reload" };
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    type: "update",
    boundaries: [...found.values()].sort((a, b) => cmp(a.boundary, b.boundary) || cmp(a.via, b.via)),
  };
}

export function collectEntryAssets(manifest: Record<string, Chunk>, entry: string) {
  const seen = new Set<string>();
  const order: Chunk[] = [];
  const visit = (key: string) => {
    if (seen.has(key)) return;
    if (!Object.hasOwn(manifest, key)) throw new Error(`unknown chunk ${key}`);
    seen.add(key);
    const chunk = manifest[key]!;
    chunk.imports?.forEach(visit);
    order.push(chunk);
  };
  visit(entry);
  const js = manifest[entry]!.file;
  return {
    js,
    preload: [...new Set(order.map((c) => c.file))].filter((f) => f !== js),
    css: [...new Set(order.flatMap((c) => c.css ?? []))],
    assets: [...new Set(order.flatMap((c) => c.assets ?? []))],
  };
}

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1048576 };

function parseSize(max: number | string): number {
  if (typeof max === "number") {
    if (Number.isInteger(max) && max >= 0) return max;
  } else {
    const m = /^(\d+(?:\.\d+)?) *(b|kb|mb)$/i.exec(max);
    if (m) return Math.floor(Number(m[1]) * UNITS[m[2]!.toLowerCase()]!);
  }
  throw new Error("invalid maxSize");
}

export function checkSizeBudgets(
  files: { name: string; size: number }[],
  budgets: { pattern: string; maxSize: number | string }[],
) {
  return budgets.map(({ pattern, maxSize }) => {
    const limit = parseSize(maxSize);
    const source = pattern
      .split(/(\*\*|\*)/)
      .map((t) => (t === "**" ? "[\\s\\S]*" : t === "*" ? "[^/]*" : t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("");
    const re = new RegExp(`^${source}$`);
    const total = files.filter((f) => re.test(f.name)).reduce((n, f) => n + f.size, 0);
    return { pattern, total, limit, exceededBy: Math.max(0, total - limit), ok: total <= limit };
  });
}
