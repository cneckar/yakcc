const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const intAtLeast = (n: number, min: number) => {
  if (!Number.isInteger(n) || n < min) throw new RangeError("bad number");
};

export function nextPoll(
  state: { intervalSec: number; failures: number },
  outcome: { kind: "updated" } | { kind: "unchanged" } | { kind: "error"; retryAfterSec?: number },
  now: number,
  config: { minSec: number; maxSec: number },
) {
  const { minSec, maxSec } = config;
  if (minSec <= 0 || minSec > maxSec) throw new RangeError("bad config");
  const clamp = (n: number) => Math.min(maxSec, Math.max(minSec, n));
  if (outcome.kind === "error") {
    const failures = state.failures + 1;
    const delay = Math.max(clamp(state.intervalSec * 2 ** failures), outcome.retryAfterSec ?? 0);
    return { intervalSec: state.intervalSec, failures, nextPollAt: now + delay };
  }
  const factor = outcome.kind === "updated" ? 0.5 : 1.5;
  const intervalSec = clamp(Math.floor(state.intervalSec * factor));
  return { intervalSec, failures: 0, nextPollAt: now + intervalSec };
}

export function selectDueFeeds(
  feeds: { id: string; url: string; nextPollAt: number; priority: number }[],
  now: number,
  options: { limit: number; perHost: number },
): string[] {
  intAtLeast(options.limit, 0);
  intAtLeast(options.perHost, 1);
  const due = feeds
    .filter((f) => f.nextPollAt <= now)
    .sort((a, b) => b.priority - a.priority || a.nextPollAt - b.nextPollAt || cmp(a.id, b.id));
  const hosts = new Map<string, number>();
  const out: string[] = [];
  for (const f of due) {
    if (out.length >= options.limit) break;
    let host: string;
    try {
      host = new URL(f.url).hostname.toLowerCase();
    } catch {
      continue;
    }
    const n = hosts.get(host) ?? 0;
    if (n >= options.perHost) continue;
    hosts.set(host, n + 1);
    out.push(f.id);
  }
  return out;
}

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const blocks = /^(p|br|div|li|ul|ol|h[1-6]|blockquote|tr)$/i;

export function makeExcerpt(html: string, maxLength: number): string {
  intAtLeast(maxLength, 1);
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)(?=[\s/>])[\s\S]*?(<\/\1\s*>|$)/gi, "")
    .replace(/<[A-Za-z\/!][^>]*>/g, (tag) => {
      const name = /^<\/?([A-Za-z0-9]+)/.exec(tag)?.[1] ?? "";
      return blocks.test(name) ? " " : "";
    })
    .replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/g, (whole: string, body: string) => {
      if (body[0] !== "#") return named[body];
      const n = /x/i.test(body[1]) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return whole;
      return String.fromCodePoint(n);
    })
    .replace(/\s+/g, " ")
    .trim();
  const points = Array.from(text);
  if (points.length <= maxLength) return text;
  let cut = points.slice(0, maxLength - 1).join("");
  if (points[maxLength - 1] !== " " && cut.includes(" ")) cut = cut.slice(0, cut.lastIndexOf(" "));
  return cut.replace(/[ ,;:.\-]+$/, "") + "…";
}

type Incoming = { id: string; title: string; content: string; publishedAt: number | null };
type Stored = Incoming & { firstSeenAt: number; updatedAt: number; revision: number; read: boolean };

export function mergeArticles(existing: Stored[], incoming: Incoming[], now: number) {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const latest = new Map<string, Incoming>();
  for (const a of incoming) latest.set(a.id, a);
  const byId = new Map(existing.map((a) => [a.id, { ...a }]));
  const added: string[] = [];
  const updated: string[] = [];
  for (const a of latest.values()) {
    const old = byId.get(a.id);
    if (!old) {
      const { id, title, content, publishedAt } = a;
      byId.set(id, { id, title, content, publishedAt, firstSeenAt: now, updatedAt: now, revision: 1, read: false });
      added.push(id);
      continue;
    }
    old.publishedAt ??= a.publishedAt;
    const titleChanged = norm(old.title) !== norm(a.title);
    if (titleChanged || norm(old.content) !== norm(a.content)) {
      old.title = a.title;
      old.content = a.content;
      old.updatedAt = now;
      old.revision += 1;
      if (titleChanged) old.read = false;
      updated.push(a.id);
    }
  }
  return { articles: [...byId.values()], added, updated };
}

export function pruneArticles<
  T extends { id: string; feedId: string; publishedAt: number | null; firstSeenAt: number; read: boolean; starred: boolean },
>(articles: T[], now: number, policy: { maxAgeSec: number; maxPerFeed: number }): T[] {
  if (policy.maxAgeSec < 0) throw new RangeError("bad age");
  intAtLeast(policy.maxPerFeed, 0);
  const date = (a: T) => (a.publishedAt === null || a.publishedAt > now ? a.firstSeenAt : a.publishedAt);
  const survivors = articles
    .filter((a) => !a.starred && now - date(a) <= policy.maxAgeSec * (a.read ? 1 : 2))
    .sort((a, b) => date(b) - date(a) || cmp(a.id, b.id));
  const counts = new Map<string, number>();
  const keep = new Set<T>(articles.filter((a) => a.starred));
  for (const a of survivors) {
    const n = counts.get(a.feedId) ?? 0;
    if (n < policy.maxPerFeed) keep.add(a);
    counts.set(a.feedId, n + 1);
  }
  return articles.filter((a) => keep.has(a));
}

const newest = (a: { id: string; publishedAt: number }, b: { id: string; publishedAt: number }) =>
  b.publishedAt - a.publishedAt || cmp(a.id, b.id);

export function buildTimeline<T extends { id: string; feedId: string; publishedAt: number }>(
  articles: T[],
  options: { maxConsecutive: number },
): T[] {
  const max = options.maxConsecutive;
  intAtLeast(max, 1);
  const left = [...articles].sort(newest);
  const out: T[] = [];
  let run = 0;
  while (left.length) {
    const last = out[out.length - 1]?.feedId;
    const i = Math.max(0, left.findIndex((a) => a.feedId !== last || run < max));
    const [a] = left.splice(i, 1);
    run = a.feedId === last ? run + 1 : 1;
    out.push(a);
  }
  return out;
}

export function pageAfter(articles: { id: string; publishedAt: number }[], cursor: string | null, limit: number) {
  intAtLeast(limit, 1);
  let rest = [...articles].sort(newest);
  if (cursor !== null) {
    const m = /^([0-9]+):([\s\S]+)$/.exec(cursor);
    if (!m) throw new Error("bad cursor");
    const mark = { publishedAt: Number(m[1]), id: m[2] };
    rest = rest.filter((a) => newest(mark, a) < 0);
  }
  const page = rest.slice(0, limit);
  const last = page[page.length - 1];
  return {
    ids: page.map((a) => a.id),
    nextCursor: rest.length > page.length ? `${last.publishedAt}:${last.id}` : null,
  };
}
