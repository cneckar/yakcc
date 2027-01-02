export type TypeDecl = { name: string; extends?: string; members: { name: string; doc?: string }[] };
export type Member = { name: string; doc: string; declaredIn: string; overrides: string | null };
export type SidebarSymbol = { name: string; kind: "class" | "interface" | "function" | "type" | "variable"; deprecated?: boolean };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function assignAnchors(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    const base = n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "symbol";
    let a = base;
    for (let i = 2; used.has(a); i++) a = `${base}-${i}`;
    used.add(a);
    return a;
  });
}

export function resolveReference(target: string, scope: string, symbols: string[]): string | null {
  const t = target.trim().replace(/\(\)$/, "");
  if (!t) return null;
  const parts = scope ? scope.split(".") : [];
  for (let i = parts.length; i >= 0; i--) {
    const c = [...parts.slice(0, i), t].join(".");
    if (symbols.includes(c)) return c;
  }
  return null;
}

export function renderLinks(text: string, scope: string, symbols: string[]): { text: string; broken: string[] } {
  const anchors = assignAnchors(symbols);
  const broken: string[] = [];
  const out = text.replace(/\{@(link|linkcode)\s([^}]*)\}/g, (all, tag: string, raw: string) => {
    const c = raw.trim();
    const bar = c.indexOf("|");
    const ws = c.search(/\s/);
    const cut = bar >= 0 ? bar : ws >= 0 ? ws : c.length;
    const target = c.slice(0, cut).trim();
    if (!target) return all;
    let label = c.slice(cut + 1).trim() || target;
    if (tag === "linkcode") label = `\`${label}\``;
    if (/^https?:\/\//.test(target)) return `[${label}](${target})`;
    const found = resolveReference(target, scope, symbols);
    if (found === null) {
      broken.push(target);
      return label;
    }
    return `[${label}](#${anchors[symbols.indexOf(found)]})`;
  });
  return { text: out, broken };
}

export function listMembers(types: TypeDecl[], typeName: string): Member[] {
  const byName = new Map(types.map((t) => [t.name, t]));
  let cur = byName.get(typeName);
  if (!cur) throw new Error(`unknown type ${typeName}`);
  const seen = new Set<TypeDecl>();
  const out = new Map<string, Member>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const own = new Set<string>();
    for (const m of cur.members) {
      if (own.has(m.name)) continue;
      own.add(m.name);
      const doc = m.doc?.trim() ? m.doc : "";
      const e = out.get(m.name);
      if (!e) out.set(m.name, { name: m.name, doc, declaredIn: cur.name, overrides: null });
      else {
        e.overrides ??= cur.name;
        e.doc ||= doc;
      }
    }
    cur = cur.extends === undefined ? undefined : byName.get(cur.extends);
  }
  return [...out.values()];
}

export function buildSidebar(symbols: SidebarSymbol[]): { title: string; items: string[] }[] {
  const groups = [["class", "Classes"], ["interface", "Interfaces"], ["function", "Functions"], ["type", "Types"], ["variable", "Variables"]];
  return groups.flatMap(([kind, title]) => {
    const dep = new Map<string, boolean>();
    for (const s of symbols) if (s.kind === kind) dep.set(s.name, (dep.get(s.name) ?? true) && s.deprecated === true);
    const items = [...dep.keys()].sort(
      (a, b) => Number(dep.get(a)) - Number(dep.get(b)) || cmp(a.toLowerCase(), b.toLowerCase()) || cmp(a, b),
    );
    return items.length ? [{ title, items }] : [];
  });
}

export function searchSymbols(names: string[], query: string, limit = 10): string[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("bad limit");
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (n: string) => {
    const short = n.slice(n.lastIndexOf(".") + 1);
    const low = short.toLowerCase();
    if (low === q) return 1;
    if (low.startsWith(q)) return 2;
    if ((short.slice(0, 1) + short.slice(1).replace(/[^A-Z]/g, "")).toLowerCase().startsWith(q)) return 3;
    return n.toLowerCase().includes(q) ? 4 : 0;
  };
  return [...new Set(names)]
    .map((n) => ({ n, r: rank(n) }))
    .filter((x) => x.r)
    .sort((a, b) => a.r - b.r || a.n.length - b.n.length || cmp(a.n, b.n))
    .slice(0, limit)
    .map((x) => x.n);
}
