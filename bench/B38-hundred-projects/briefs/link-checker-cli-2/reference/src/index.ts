export type BrokenLink = { source: string; target: string; status: number | null };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function isIgnored(url: string, patterns: string[]): boolean {
  let ignored = false;
  for (const raw of patterns) {
    let p = raw.trim();
    if (!p || p.startsWith("#")) continue;
    const neg = p.startsWith("!");
    if (neg) p = p.slice(1);
    const re = p
      .split(/(\*+)/)
      .map((t) => (t.startsWith("*") ? (t.length > 1 ? "[\\s\\S]*" : "[^/]*") : esc(t)))
      .join("");
    if (new RegExp(`^${re}$`).test(url)) ignored = !neg;
  }
  return ignored;
}

export function isAllowedByRobots(robotsTxt: string, userAgent: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; value: string }[]; closed: boolean }[] = [];
  for (const line of robotsTxt.split(/\r?\n/)) {
    const text = line.split("#")[0];
    const i = text.indexOf(":");
    if (i < 0) continue;
    const field = text.slice(0, i).trim().toLowerCase();
    const value = text.slice(i + 1).trim();
    let g = groups[groups.length - 1];
    if (field === "user-agent") {
      if (!g || g.closed) groups.push((g = { agents: [], rules: [], closed: false }));
      g.agents.push(value.toLowerCase());
    } else if ((field === "allow" || field === "disallow") && g) {
      g.closed = true;
      if (value) g.rules.push({ allow: field === "allow", value });
    }
  }
  let applying = groups.filter((g) => g.agents.includes(userAgent.toLowerCase()));
  if (!applying.length) applying = groups.filter((g) => g.agents.includes("*"));
  let best: { allow: boolean; value: string } | undefined;
  for (const r of applying.flatMap((g) => g.rules)) {
    const end = r.value.endsWith("$");
    const body = end ? r.value.slice(0, -1) : r.value;
    const re = new RegExp("^" + body.split("*").map(esc).join("[\\s\\S]*") + (end ? "$" : ""));
    if (!re.test(path)) continue;
    if (!best || r.value.length > best.value.length || (r.value.length === best.value.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

export function traceRedirects(
  start: string,
  responses: Record<string, { status: number; location?: string }>,
  maxRedirects: number,
) {
  const chain = [start];
  let url = start;
  for (;;) {
    const res = Object.hasOwn(responses, url) ? responses[url] : undefined;
    const done = (outcome: "ok" | "broken" | "loop" | "too-many", finalUrl = url) => ({
      outcome,
      finalUrl,
      status: res ? res.status : null,
      chain,
    });
    if (!res) return done("broken");
    if (res.status >= 200 && res.status < 300) return done("ok");
    if (![301, 302, 303, 307, 308].includes(res.status) || !res.location) return done("broken");
    const next = new URL(res.location, url);
    next.hash = "";
    if (chain.includes(next.href)) return done("loop", next.href);
    if (chain.length - 1 >= maxRedirects) return done("too-many");
    url = next.href;
    chain.push(url);
  }
}

export function retryDelay(
  a: { attempt: number; status: number | null; retryAfter?: string; now: number },
  options: { maxAttempts?: number; baseMs?: number; maxMs?: number } = {},
): number | null {
  const { maxAttempts = 3, baseMs = 500, maxMs = 30000 } = options;
  if (a.attempt >= maxAttempts) return null;
  if (a.status !== null && ![408, 429, 500, 502, 503, 504].includes(a.status)) return null;
  const h = a.retryAfter?.trim();
  let delay: number | undefined;
  if (h && /^\d+$/.test(h)) delay = Number(h) * 1000;
  else if (h && /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(h)) {
    const t = Date.parse(h);
    if (!Number.isNaN(t)) delay = Math.max(0, t - a.now);
  }
  if (delay !== undefined) return delay > maxMs ? null : delay;
  return Math.min(maxMs, baseMs * 2 ** (a.attempt - 1));
}

export function planCrawl(
  start: string,
  links: Record<string, string[]>,
  options: { maxDepth: number; maxPages: number },
) {
  const parse = (raw: string, base?: string) => {
    try {
      const u = new URL(raw, base);
      u.hash = "";
      return u.protocol === "http:" || u.protocol === "https:" ? u : null;
    } catch {
      return null;
    }
  };
  const first = parse(start)!;
  const visit = [{ url: first.href, depth: 0, internal: true }];
  const skipped: string[] = [];
  const seen = new Set([first.href]);
  for (let i = 0; i < visit.length; i++) {
    const page = visit[i];
    if (!page.internal || page.depth >= options.maxDepth || !Object.hasOwn(links, page.url)) continue;
    for (const raw of links[page.url]) {
      const u = parse(raw, page.url);
      if (!u || seen.has(u.href)) continue;
      seen.add(u.href);
      if (visit.length < options.maxPages) {
        visit.push({ url: u.href, depth: page.depth + 1, internal: u.origin === first.origin });
      } else skipped.push(u.href);
    }
  }
  return { visit, skipped };
}

export function compareReports(previous: BrokenLink[], current: BrokenLink[]) {
  const index = (list: BrokenLink[]) => {
    const m = new Map<string, BrokenLink>();
    for (const l of list) {
      const k = JSON.stringify([l.source, l.target]);
      if (!m.has(k)) m.set(k, l);
    }
    return m;
  };
  const p = index(previous);
  const c = index(current);
  const sort = (l: BrokenLink[]) => l.sort((a, b) => cmp(a.source, b.source) || cmp(a.target, b.target));
  return {
    added: sort([...c].filter(([k]) => !p.has(k)).map(([, v]) => v)),
    fixed: sort([...p].filter(([k]) => !c.has(k)).map(([, v]) => v)),
    remaining: sort([...c].filter(([k]) => p.has(k)).map(([, v]) => v)),
  };
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

export function suggestPath(missing: string, existing: string[], maxDistance = 2): string | null {
  if (existing.includes(missing)) return missing;
  const low = missing.toLowerCase();
  const sorted = [...existing].sort(cmp);
  const same = sorted.find((p) => p.toLowerCase() === low);
  if (same !== undefined) return same;
  const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const closest = (list: string[]) =>
    list.map((p) => ({ p, d: distance(low, p.toLowerCase()) })).sort((a, b) => a.d - b.d || cmp(a.p, b.p))[0];
  const moved = closest(sorted.filter((p) => name(p) === name(missing)));
  if (moved) return moved.p;
  const near = closest(sorted);
  return near && near.d <= maxDistance ? near.p : null;
}
