export type Parsed =
  | { kind: "ignore" }
  | { kind: "question"; question: string }
  | { kind: "command"; name: string; args: string };

export function parseMessage(message: { text: string; isDirect: boolean }, botId: string): Parsed {
  const mention = `<@${botId}>`;
  if (!message.isDirect && !message.text.includes(mention)) return { kind: "ignore" };
  const text = message.text.split(mention).join(" ").replace(/\s+/g, " ").trim();
  if (!text) return { kind: "command", name: "help", args: "" };
  if (!/^\/[a-zA-Z]/.test(text)) return { kind: "question", question: text };
  const [head, ...rest] = text.slice(1).split(" ");
  return { kind: "command", name: head!.toLowerCase(), args: rest.join(" ") };
}

export interface Doc {
  id: string; visibility: "public" | "restricted";
  allowedUsers: string[]; allowedGroups: string[]; archived: boolean;
}
export interface User { id: string; groups: string[]; isGuest: boolean }

export function filterAccessible<T extends Doc>(documents: T[], user: User): T[] {
  return documents.filter((d) => {
    if (d.archived) return false;
    const listed = d.allowedUsers.includes(user.id);
    if (user.isGuest) return listed;
    return d.visibility === "public" || listed || d.allowedGroups.some((g) => user.groups.includes(g));
  });
}

export function checkRateLimit(timestamps: number[], now: number, limit: number, windowMs: number) {
  if (!Number.isInteger(limit) || limit <= 0) throw new RangeError("limit");
  if (!(windowMs > 0)) throw new RangeError("windowMs");
  const history = timestamps.filter((t) => t > now - windowMs && t <= now).sort((a, b) => a - b);
  if (history.length < limit) return { allowed: true, history: [...history, now], retryAfterMs: 0 };
  return { allowed: false, history, retryAfterMs: history[history.length - limit]! + windowMs - now };
}

export interface Turn { role: "user" | "bot"; text: string; at: number }

export function selectHistory(turns: Turn[], now: number, options: { maxAgeMs: number; maxChars: number }): Turn[] {
  let start = 0;
  turns.forEach((t, i) => {
    if (t.role === "user" && t.text.trim().toLowerCase() === "/reset") start = i + 1;
  });
  const usable = turns.slice(start).filter((t) => now - t.at <= options.maxAgeMs && t.text.trim() !== "");
  let total = 0;
  let first = usable.length;
  while (first > 0 && total + usable[first - 1]!.text.length <= options.maxChars) {
    total += usable[--first]!.text.length;
  }
  while (first < usable.length && usable[first]!.role === "bot") first++;
  return usable.slice(first);
}

export function cacheKey(question: string, documentIds: string[]): string {
  const q = question.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  return `${q}|${[...new Set(documentIds)].sort().join(",")}`;
}

export interface CacheEntry {
  key: string; answer: string; createdAt: number; sources: { id: string; version: number }[];
}

export function findCached(
  entries: CacheEntry[], key: string, currentVersions: Record<string, number>, now: number, ttlMs: number,
): string | null {
  let best: CacheEntry | undefined;
  for (const e of entries) {
    if (e.key !== key || now - e.createdAt >= ttlMs) continue;
    if (!e.sources.every((s) => Object.hasOwn(currentVersions, s.id) && currentVersions[s.id] === s.version)) continue;
    if (!best || e.createdAt >= best.createdAt) best = e;
  }
  return best ? best.answer : null;
}

export function splitReply(text: string, maxLength: number): string[] {
  if (!Number.isInteger(maxLength) || maxLength <= 0) throw new RangeError("maxLength");
  let rest = text.trim();
  const out: string[] = [];
  while (rest.length > maxLength) {
    let i = rest.lastIndexOf("\n\n", maxLength);
    if (i < 1) i = rest.lastIndexOf("\n", maxLength);
    if (i < 1) i = rest.lastIndexOf(" ", maxLength);
    if (i < 1) i = maxLength;
    out.push(rest.slice(0, i).trimEnd());
    rest = rest.slice(i).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

export interface Feedback { answerId: string; userId: string; vote: "up" | "down" | "none"; at: number }

export function summarizeFeedback(events: Feedback[], options: { minVotes: number; minUpRatio: number }) {
  const latest = new Map<string, Feedback>();
  for (const e of events) {
    const k = JSON.stringify([e.answerId, e.userId]);
    const prev = latest.get(k);
    if (!prev || e.at >= prev.at) latest.set(k, e);
  }
  const tally = new Map<string, { up: number; down: number }>();
  for (const e of latest.values()) {
    if (e.vote === "none") continue;
    const t = tally.get(e.answerId) ?? { up: 0, down: 0 };
    t[e.vote]++;
    tally.set(e.answerId, t);
  }
  return [...tally]
    .map(([answerId, { up, down }]) => ({
      answerId, up, down,
      needsReview: up + down >= options.minVotes && up / (up + down) < options.minUpRatio,
    }))
    .sort((a, b) =>
      Number(b.needsReview) - Number(a.needsReview) || b.down - a.down || (a.answerId < b.answerId ? -1 : 1));
}
