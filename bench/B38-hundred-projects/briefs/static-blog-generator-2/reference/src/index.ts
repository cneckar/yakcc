type Dated = { slug: string; date: string };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const newest = (a: Dated, b: Dated) => cmp(b.date, a.date) || cmp(a.slug, b.slug);

function checkDate(s: string): void {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const y = +m[1], mo = +m[2], d = +m[3];
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const len = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
    if (len && d >= 1 && d <= len) return;
  }
  throw new RangeError("bad date " + s);
}

export function selectPublished<T extends Dated & { draft?: boolean }>(
  posts: T[], now: string, options: { includeDrafts?: boolean; includeFuture?: boolean } = {},
): T[] {
  checkDate(now);
  posts.forEach((p) => checkDate(p.date));
  return posts
    .filter((p) => (options.includeDrafts || p.draft !== true) && (options.includeFuture || p.date <= now))
    .sort(newest);
}

export function assignPermalinks(posts: Dated[], pattern: string): string[] {
  const tokens: string[] = pattern.match(/:[a-z_]+/g) ?? [];
  if (!tokens.includes(":slug") || tokens.some((t) => ![":year", ":month", ":day", ":slug"].includes(t)))
    throw new Error("bad pattern");
  const taken = new Set<string>();
  const out = new Array<string>(posts.length);
  posts.map((p, i) => ({ p, i })).sort((a, b) => cmp(a.p.date, b.p.date) || a.i - b.i).forEach(({ p, i }) => {
    const [year, month, day] = p.date.split("-");
    const v: Record<string, string> = { year, month, day, slug: p.slug };
    const path = `/${pattern.replace(/:([a-z_]+)/g, (_, k) => v[k])}/`.replace(/\/+/g, "/");
    let url = path;
    for (let n = 2; taken.has(url); n++) url = `${path.slice(0, -1)}-${n}/`;
    taken.add(url);
    out[i] = url;
  });
  return out;
}

type Month = { month: number; count: number; slugs: string[] };
type Year = { year: number; count: number; months: Month[] };
export function buildArchive(posts: Dated[]): Year[] {
  const years: Year[] = [];
  for (const p of [...posts].sort(newest)) {
    const year = +p.date.slice(0, 4), month = +p.date.slice(5, 7);
    let y = years.at(-1);
    if (!y || y.year !== year) years.push((y = { year, count: 0, months: [] }));
    let m = y.months.at(-1);
    if (!m || m.month !== month) y.months.push((m = { month, count: 0, slugs: [] }));
    y.count++;
    m.count++;
    m.slugs.push(p.slug);
  }
  return years;
}

export function relatedPosts(posts: (Dated & { tags: string[] })[], slug: string, limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("bad limit");
  const norm = (tags: string[]) => new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const target = posts.find((p) => p.slug === slug);
  if (!target) throw new Error("unknown slug");
  const counts = new Map<string, number>();
  for (const p of posts) for (const t of norm(p.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
  const mine = norm(target.tags);
  return posts
    .filter((p) => p !== target)
    .map((p) => {
      const shared = [...norm(p.tags)].filter((t) => mine.has(t));
      return { p, n: shared.length, rare: Math.min(...shared.map((t) => counts.get(t)!)) };
    })
    .filter((c) => c.n > 0)
    .sort((a, b) => b.n - a.n || a.rare - b.rare || newest(a.p, b.p))
    .slice(0, limit)
    .map((c) => c.p.slug);
}

export type TocItem = { level: number; text: string; anchor: string; children: TocItem[] };
export function buildToc(markdown: string, options: { minLevel?: number; maxLevel?: number } = {}): TocItem[] {
  const { minLevel = 2, maxLevel = 3 } = options;
  const ok = (n: number) => Number.isInteger(n) && n >= 1 && n <= 6;
  if (!ok(minLevel) || !ok(maxLevel) || minLevel > maxLevel) throw new RangeError("bad levels");
  const root: TocItem[] = [];
  const stack: TocItem[] = [];
  const used = new Set<string>();
  let fence = "";
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (line.startsWith(fence)) fence = "";
      continue;
    }
    const f = /^(```|~~~)/.exec(line);
    if (f) { fence = f[1]; continue; }
    const h = /^(#{1,6})[ \t]+(.*)$/.exec(line);
    if (!h) continue;
    const text = h[2].trim().replace(/[ \t]+#+$/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "").trim();
    if (!text) continue;
    const base = text.toLowerCase().replace(/[^\p{L}\p{N} \t_-]/gu, "").replace(/[ \t-]+/g, "-").replace(/^-|-$/g, "") || "section";
    let anchor = base;
    for (let n = 1; used.has(anchor); n++) anchor = `${base}-${n}`;
    used.add(anchor);
    const level = h[1].length;
    if (level < minLevel || level > maxLevel) continue;
    const item: TocItem = { level, text, anchor, children: [] };
    while (stack.length && stack.at(-1)!.level >= level) stack.pop();
    (stack.at(-1)?.children ?? root).push(item);
    stack.push(item);
  }
  return root;
}

export function absolutizeUrls(html: string, siteUrl: string, pagePath: string): string {
  if (!/^https?:\/\//.test(siteUrl) || !pagePath.startsWith("/")) throw new Error("bad url");
  const site = siteUrl.replace(/\/+$/, "");
  const fix = (v: string): string => {
    if (v === "" || v.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
    if (v.startsWith("#") || v.startsWith("?")) return site + pagePath + v;
    if (v.startsWith("/")) return site + v;
    const [, path, rest] = /^([^?#]*)(.*)$/s.exec(v)!;
    const segs = pagePath.slice(0, pagePath.lastIndexOf("/") + 1).split("/").slice(1, -1);
    const parts = path.split("/");
    for (const s of parts) {
      if (s === "..") segs.pop();
      else if (s !== "." && s !== "") segs.push(s);
    }
    const dir = ["", ".", ".."].includes(parts.at(-1)!);
    return site + "/" + segs.join("/") + (dir && segs.length ? "/" : "") + rest;
  };
  return html.replace(/(\s(?:href|src)=")([^"]*)"/g, (_, a, v) => `${a}${fix(v)}"`);
}
