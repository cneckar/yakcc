type Currency = "USD" | "EUR" | "GBP";
const MARKERS: Record<string, Currency> = { $: "USD", USD: "USD", "€": "EUR", EUR: "EUR", "£": "GBP", GBP: "GBP" };

export function parsePrice(text: string, decimal: "." | ",") {
  let s = text.trim();
  let currency: Currency | null = null;
  const before = /^(\$|€|£|USD|EUR|GBP)\s*/.exec(s);
  const marker = before ?? /\s*(\$|€|£|USD|EUR|GBP)$/.exec(s);
  if (marker) {
    currency = MARKERS[marker[1]];
    s = before ? s.slice(marker[0].length) : s.slice(0, marker.index);
  }
  const t = decimal === "." ? "," : "\\.";
  const d = decimal === "." ? "\\." : ",";
  const n = new RegExp(`^(\\d{1,3}(?:${t}\\d{3})+|\\d+)(?:${d}(\\d{1,2}))?$`).exec(s);
  if (!n) return null;
  return { minor: Number(n[1].replace(/[.,]/g, "")) * 100 + Number((n[2] ?? "").padEnd(2, "0")), currency };
}

export function extractPrice(html: string): string | null {
  const found: (string | undefined)[] = [];
  for (const [, name, body] of html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<([a-zA-Z][^\s/<>]*)([^<>]*)>/g)) {
    const a = new Map<string, string>();
    for (const m of body.matchAll(/([^\s=/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a.set(m[1].toLowerCase(), m[2] ?? m[3]);
    const values = [
      name.toLowerCase() === "meta" && a.get("property") === "product:price:amount" ? a.get("content") : undefined,
      a.get("itemprop") === "price" ? a.get("content") : undefined,
      a.get("data-price"),
    ];
    values.forEach((v, i) => { if (v?.trim()) found[i] ??= v.trim(); });
  }
  return found[0] ?? found[1] ?? found[2] ?? null;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function normalizeUrl(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new TypeError("unsupported protocol");
  const name = (p: string) => p.split("=")[0];
  const q = u.search.slice(1).split("&")
    .filter((p) => p && !name(p).startsWith("utm_") && !["gclid", "fbclid"].includes(name(p)))
    .sort((a, b) => cmp(name(a), name(b)));
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "") || "/"}${q.length ? "?" + q.join("&") : ""}`;
}

type Observation = { minor: number | null; currency: string };

export function detectChange(previous: Observation | null, current: Observation) {
  const none = (kind: string) => ({ kind, delta: null, percent: null });
  if (!previous) return none("first");
  if (previous.minor === null) return none(current.minor === null ? "unchanged" : "available");
  if (current.minor === null) return none("unavailable");
  if (previous.currency !== current.currency) return none("currency");
  const delta = current.minor - previous.minor;
  const percent = previous.minor === 0 ? null
    : (Math.sign(delta) * Math.round((Math.abs(delta) * 10000) / previous.minor)) / 100 || 0;
  return { kind: delta > 0 ? "increase" : delta < 0 ? "decrease" : "unchanged", delta, percent };
}

type Entry = Observation & { firstSeenAt: number; lastSeenAt: number };

export function recordObservation(history: Entry[], o: Observation & { at: number }): Entry[] {
  const last = history.at(-1);
  if (last && o.at < last.lastSeenAt) throw new RangeError("out of order");
  if (last && last.minor === o.minor && last.currency === o.currency)
    return [...history.slice(0, -1), { ...last, lastSeenAt: o.at }];
  return [...history, { minor: o.minor, currency: o.currency, firstSeenAt: o.at, lastSeenAt: o.at }];
}

type Schedule = { lastRunAt: number | null; intervalMs: number; failures: number; maxBackoffMs: number };
const positive = (n: number) => Number.isInteger(n) && n > 0;

export function nextRunAt(job: Schedule, now: number): number {
  const { lastRunAt, intervalMs, failures, maxBackoffMs } = job;
  if (!positive(intervalMs) || !positive(maxBackoffMs) || !Number.isInteger(failures) || failures < 0)
    throw new RangeError("invalid schedule");
  if (lastRunAt === null) return now;
  return lastRunAt + Math.min(intervalMs * 2 ** failures, Math.max(maxBackoffMs, intervalMs));
}

export function selectDueJobs(jobs: (Schedule & { id: string; url: string })[], now: number, limit: number, maxPerHost: number): string[] {
  if (!positive(limit) || !positive(maxPerHost)) throw new RangeError("invalid limit");
  const ran = (j: Schedule) => Number(j.lastRunAt !== null);
  const due = jobs.map((j) => ({ j, at: nextRunAt(j, now) })).filter((x) => x.at <= now)
    .sort((a, b) => ran(a.j) - ran(b.j) || a.at - b.at || cmp(a.j.id, b.j.id));
  const counts = new Map<string, number>();
  const out: string[] = [];
  for (const { j } of due) {
    if (out.length === limit) break;
    const host = new URL(j.url).host;
    const c = counts.get(host) ?? 0;
    if (c >= maxPerHost) continue;
    counts.set(host, c + 1);
    out.push(j.id);
  }
  return out;
}
