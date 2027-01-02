export type Article = { id: string; url: string; title: string; publishedAt: number | null; sources: string[] };
export type Rule = { category: string; keywords: string[] };
export type PollInput = { previousIntervalSec: number; outcome: "new" | "unchanged" | "error"; consecutiveErrors: number; retryAfterSec?: number };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function canonicalizeUrl(url: string): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\./, "");
  const port = u.port && u.port !== "80" && u.port !== "443" ? `:${u.port}` : "";
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const name = (p: string) => p.split("=")[0];
  const query = u.search.slice(1).split("&")
    .filter((p) => p && !/^(utm_.*|fbclid|gclid)$/i.test(name(p)))
    .sort((a, b) => cmp(name(a), name(b)));
  return `https://${host}${port}${path}${query.length ? "?" + query.join("&") : ""}`;
}

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

export function cleanText(input: string): string {
  return input
    .replace(/<[A-Za-z\/!][^>]*>/g, " ")
    .replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d+)|#[xX]([0-9a-fA-F]+));/g, (m, n, d, h) => {
      if (n) return named[n];
      const c = d ? parseInt(d, 10) : parseInt(h, 16);
      return c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) ? m : String.fromCodePoint(c);
    })
    .replace(/\s+/g, " ")
    .trim();
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const zones: Record<string, number> = { GMT: 0, UT: 0, UTC: 0, Z: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7 };

function offset(z: string | undefined): number | null {
  if (!z) return 0;
  if (z in zones) return zones[z] * 60;
  const m = /^([+-])(\d\d):?(\d\d)$/.exec(z);
  if (!m || +m[2] > 23 || +m[3] > 59) return null;
  return (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]);
}

function build(y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number, z?: string): number | null {
  const off = offset(z);
  if (off === null || h > 23 || mi > 59 || s > 59) return null;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) - off * 60000;
}

const iso = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(Z|[+-]\d\d:?\d\d)?)?$/;
const rss = /^(?:(?:mon|tue|wed|thu|fri|sat|sun),\s*)?(\d\d?)\s+([a-z]{3})\s+(\d{4})\s+(\d\d):(\d\d)(?::(\d\d))?\s+([a-z]+|[+-]\d{4})$/i;

export function parseDate(value: string): number | null {
  const v = value.trim();
  let m = iso.exec(v);
  if (m) return build(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), +(m[7] ?? "").padEnd(3, "0").slice(0, 3), m[8]);
  m = rss.exec(v);
  if (!m) return null;
  const mo = months.indexOf(m[2].toLowerCase()) + 1;
  return mo ? build(+m[3], mo, +m[1], +m[4], +m[5], +(m[6] ?? 0), 0, m[7]) : null;
}

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export function dedupeArticles(articles: Article[]): Article[] {
  const info = articles.map((a) => ({ url: canonicalizeUrl(a.url), key: words(a.title).join(" "), t: a.publishedAt }));
  const group = articles.map((_, i) => i);
  for (let i = 0; i < info.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = info[i], b = info[j];
      const same = (a.url !== null && a.url === b.url) ||
        (a.key !== "" && a.key === b.key && a.t !== null && b.t !== null && Math.abs(a.t - b.t) <= 172800000);
      if (same && group[i] !== group[j]) {
        const from = group[i], to = group[j];
        group.forEach((g, k) => { if (g === from) group[k] = to; });
      }
    }
  }
  const groups = new Map<number, Article[]>();
  articles.forEach((a, i) => groups.set(group[i], [...(groups.get(group[i]) ?? []), a]));
  return [...groups.values()].map((g) => {
    const time = (a: Article) => a.publishedAt ?? Infinity;
    const rep = g.reduce((best, a) => (time(a) < time(best) ? a : best));
    return { ...rep, sources: [...new Set(g.flatMap((a) => a.sources))].sort() };
  });
}

export function categorize(article: { title: string; summary: string }, rules: Rule[], options: { maxCategories?: number } = {}): string[] {
  const max = options.maxCategories ?? 3;
  if (!Number.isInteger(max) || max < 1) throw new RangeError("maxCategories");
  const fields: [string[], number][] = [[words(article.title), 3], [words(article.summary), 1]];
  const scored = rules.map((r) => {
    let score = 0;
    for (const k of new Set(r.keywords.map((k) => words(k).join(" ")))) {
      if (!k) continue;
      const kw = k.split(" ");
      for (const [f, weight] of fields)
        for (let i = 0; i < f.length; i++) if (kw.every((w, j) => f[i + j] === w)) score += weight;
    }
    return { category: r.category, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return scored.length ? scored.slice(0, max).map((x) => x.category) : ["uncategorized"];
}

export function nextPollDelay(input: PollInput, bounds: { minSec: number; maxSec: number }): number {
  const { minSec, maxSec } = bounds;
  const { previousIntervalSec: prev, outcome, consecutiveErrors: errors, retryAfterSec } = input;
  if (!(minSec > 0) || maxSec < minSec || (outcome === "error" && errors < 1)) throw new RangeError("invalid input");
  const raw = outcome === "new" ? Math.floor(prev / 2) : outcome === "unchanged" ? Math.floor(prev * 1.5) : minSec * 2 ** errors;
  const delay = Math.min(maxSec, Math.max(minSec, raw));
  return retryAfterSec !== undefined && retryAfterSec > delay ? retryAfterSec : delay;
}
