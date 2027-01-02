export function checkAlias(alias: string, taken: string[]): "ok" | "length" | "chars" | "separator" | "reserved" | "taken" {
  if (alias.length < 3 || alias.length > 30) return "length";
  if (!/^[A-Za-z0-9_-]+$/.test(alias)) return "chars";
  if (/^[-_]|[-_]$|[-_]{2}/.test(alias)) return "separator";
  if (["api", "admin", "login", "static", "health"].includes(alias.toLowerCase())) return "reserved";
  const key = (s: string) => s.toLowerCase().replace(/[-_]/g, "");
  return taken.some((t) => key(t) === key(alias)) ? "taken" : "ok";
}

export function isBlockedHost(host: string, blocklist: string[]): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\.$/, "");
  const h = norm(host);
  return blocklist.some((raw) => {
    const e = norm(raw);
    if (e.startsWith("*.")) return h.endsWith(e.slice(1));
    return h === e || h.endsWith("." + e);
  });
}

export function mergeQuery(destination: string, incoming: string): string {
  const hash = destination.indexOf("#");
  const frag = hash < 0 ? "" : destination.slice(hash);
  const rest = hash < 0 ? destination : destination.slice(0, hash);
  const q = rest.indexOf("?");
  const base = q < 0 ? rest : rest.slice(0, q);
  const split = (s: string) => s.split("&").filter(Boolean);
  const key = (s: string) => s.split("=")[0];
  const own = split(q < 0 ? "" : rest.slice(q + 1));
  const keys = new Set(own.map(key));
  const all = [...own, ...split(incoming.replace(/^\?/, "")).filter((s) => !keys.has(key(s)))];
  return base + (all.length ? "?" + all.join("&") : "") + frag;
}

export function classifyUserAgent(ua: string): "bot" | "tablet" | "mobile" | "desktop" {
  const s = ua.toLowerCase();
  if (!s.trim() || /bot|crawler|spider|preview/.test(s)) return "bot";
  if (/ipad|tablet/.test(s) || (s.includes("android") && !s.includes("mobi"))) return "tablet";
  return /mobi|iphone/.test(s) ? "mobile" : "desktop";
}

export function referrerSource(referrer: string): string {
  const m = /^https?:\/\/([^/?#]*)/i.exec(referrer);
  if (!m) return "direct";
  const host = m[1].slice(m[1].lastIndexOf("@") + 1).split(":")[0].toLowerCase().replace(/^www\./, "");
  if (!host) return "direct";
  if (["t.co", "twitter.com", "x.com"].includes(host)) return "twitter";
  if (["facebook.com", "m.facebook.com", "l.facebook.com"].includes(host)) return "facebook";
  return host.startsWith("google.") ? "google" : host;
}

export function countUniqueClicks(clicks: { visitor: string; at: number }[], windowMs: number): number {
  const last = new Map<string, number>();
  let n = 0;
  for (const c of [...clicks].sort((a, b) => a.at - b.at)) {
    const p = last.get(c.visitor);
    if (p === undefined || c.at - p >= windowMs) {
      last.set(c.visitor, c.at);
      n++;
    }
  }
  return n;
}

export function checkRateLimit(history: number[], now: number, limit: number, windowMs: number): { allowed: boolean; remaining: number; retryAfterMs: number } {
  const active = history.filter((t) => now - t < windowMs).sort((a, b) => a - b);
  if (active.length < limit) return { allowed: true, remaining: limit - active.length - 1, retryAfterMs: 0 };
  return { allowed: false, remaining: 0, retryAfterMs: active[active.length - limit] + windowMs - now };
}
