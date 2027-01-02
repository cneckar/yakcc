export function normalizeUrl(input: string, ownHost: string): string {
  let text = input.trim();
  if (!text) throw new Error("empty");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported_scheme");
  if (url.username || url.password) throw new Error("credentials");
  const host = url.hostname;
  if (!host.slice(0, -1).includes(".")) throw new Error("invalid_host");
  if (host === ownHost || host.endsWith("." + ownHost)) throw new Error("self_reference");
  if (url.href.length > 2048) throw new Error("too_long");
  return url.href;
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function encodeCode(id: number, minLength = 1): string {
  if (!Number.isSafeInteger(id) || id < 0) throw new RangeError("invalid id");
  let out = "";
  let n = id;
  do {
    out = DIGITS[n % 62] + out;
    n = Math.floor(n / 62);
  } while (n > 0);
  return out.padStart(minLength, "0");
}

export function decodeCode(code: string): number {
  if (!/^[0-9A-Za-z]+$/.test(code)) throw new RangeError("invalid code");
  let n = 0n;
  for (const c of code) n = n * 62n + BigInt(DIGITS.indexOf(c));
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("code too large");
  return Number(n);
}

export type AliasError = "too_short" | "too_long" | "bad_characters" | "bad_edge" | "reserved" | "taken";
const RESERVED = ["api", "admin", "login", "logout", "stats", "health", "static"];

export function validateAlias(
  alias: string,
  existing: readonly string[],
): { ok: true; alias: string } | { ok: false; reason: AliasError } {
  const a = alias.trim();
  const fail = (reason: AliasError) => ({ ok: false as const, reason });
  if (a.length < 3) return fail("too_short");
  if (a.length > 32) return fail("too_long");
  if (!/^[A-Za-z0-9_-]+$/.test(a)) return fail("bad_characters");
  if (/^[-_]|[-_]$/.test(a)) return fail("bad_edge");
  const lower = a.toLowerCase();
  if (RESERVED.includes(lower)) return fail("reserved");
  if (existing.some((e) => e.toLowerCase() === lower)) return fail("taken");
  return { ok: true, alias: a };
}

export type Link = {
  url: string;
  expiresAt: number | null;
  maxClicks: number | null;
  clicks: number;
  disabled: boolean;
  permanent: boolean;
};
export type Resolution = { status: 301 | 302; location: string } | { status: 404 | 410 };

export function resolveLink(link: Link | undefined, now: number): Resolution {
  if (!link || link.disabled) return { status: 404 };
  if (link.expiresAt !== null && now >= link.expiresAt) return { status: 410 };
  if (link.maxClicks !== null && link.clicks >= link.maxClicks) return { status: 410 };
  const permanent = link.permanent && link.expiresAt === null && link.maxClicks === null;
  return { status: permanent ? 301 : 302, location: link.url };
}

export function classifyUserAgent(userAgent: string | undefined): "bot" | "tablet" | "mobile" | "desktop" | "unknown" {
  const ua = (userAgent ?? "").toLowerCase();
  const has = (...words: string[]) => words.some((w) => ua.includes(w));
  if (has("bot", "crawler", "spider", "curl", "wget")) return "bot";
  if (has("ipad", "tablet") || (has("android") && !has("mobi"))) return "tablet";
  if (has("mobi", "iphone", "android")) return "mobile";
  if (has("windows", "macintosh", "linux", "cros")) return "desktop";
  return "unknown";
}

export type Click = { timestamp: number; visitorId: string; referrer: string | null };

function referrerName(referrer: string | null): string {
  try {
    const url = new URL(referrer ?? "");
    if (url.protocol !== "http:" && url.protocol !== "https:") return "direct";
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "direct";
  }
}

export function summarizeClicks(clicks: readonly Click[], topN = 5) {
  const DAY = 86_400_000;
  const days = new Map<number, number>();
  const refs = new Map<string, number>();
  for (const c of clicks) {
    const day = Math.floor(c.timestamp / DAY);
    days.set(day, (days.get(day) ?? 0) + 1);
    const name = referrerName(c.referrer);
    refs.set(name, (refs.get(name) ?? 0) + 1);
  }
  const byDay: { date: string; count: number }[] = [];
  const keys = [...days.keys()].sort((a, b) => a - b);
  for (let d = keys[0]; d <= keys[keys.length - 1]; d++) {
    byDay.push({ date: new Date(d * DAY).toISOString().slice(0, 10), count: days.get(d) ?? 0 });
  }
  const topReferrers = [...refs]
    .map(([referrer, count]) => ({ referrer, count }))
    .sort((a, b) => b.count - a.count || (a.referrer < b.referrer ? -1 : 1))
    .slice(0, topN);
  return { total: clicks.length, uniqueVisitors: new Set(clicks.map((c) => c.visitorId)).size, byDay, topReferrers };
}

export function checkRateLimit(history: readonly number[], now: number, limit: number, windowMs: number) {
  const live = history.filter((t) => now - t < windowMs).sort((a, b) => a - b);
  if (live.length < limit) {
    live.push(now);
    return { allowed: true, remaining: limit - live.length, retryAfterMs: 0, history: live };
  }
  return { allowed: false, remaining: 0, retryAfterMs: live[live.length - limit] + windowMs - now, history: live };
}
