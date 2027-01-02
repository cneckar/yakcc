export type Command =
  | { type: "assign"; userId: string }
  | { type: "priority"; level: number }
  | { type: "snooze"; minutes: number }
  | { type: "resolve"; note: string };
export interface Hours { utcOffsetMinutes: number; openMinute: number; closeMinute: number; workDays: number[]; holidays: string[] }
export interface Rotation { members: string[]; startAt: number; shiftMinutes: number; overrides: { userId: string; from: number; to: number }[]; unavailable: string[] }
export interface Ticket { status: "new" | "open" | "pending" | "resolved"; assigneeId: string | null; firstResponseAt: number | null; lastActivityAt: number; reopenCount: number }
export type TicketEvent =
  | { type: "assign" | "staff_reply"; userId: string; at: number }
  | { type: "customer_reply" | "resolve"; at: number };
export interface Request { requesterId: string; channelId: string; text: string; createdAt: number }
export type Existing = Request & { id: string; resolved: boolean };
export interface DigestItem { id: string; priority: 1 | 2 | 3 | 4; assigneeId: string | null; title: string; lastActivityAt: number }

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };

export function cleanSlackText(text: string): string {
  return text
    .replace(/<([^<>]+)>/g, (_, body: string) => {
      const bar = body.indexOf("|");
      let target = bar < 0 ? body : body.slice(0, bar);
      const label = bar < 0 ? "" : body.slice(bar + 1);
      if (target[0] === "@" || target[0] === "#") return target[0] + (label || target.slice(1));
      if (target[0] === "!") {
        const name = target.slice(1);
        return ["here", "channel", "everyone"].includes(name) ? "@" + name : label || "@" + name;
      }
      target = target.replace(/^mailto:/, "");
      return label && label !== target ? `${label} (${target})` : target;
    })
    .replace(/&(lt|gt|amp);/g, (m) => ENTITIES[m])
    .replace(/\s+/g, " ")
    .trim();
}

export function parseTriageCommand(input: string, callerId: string): Command {
  const [head = "", ...args] = input.trim().split(/\s+/);
  const cmd = head.toLowerCase();
  const bad = () => new Error(`Invalid command: ${input}`);
  if (cmd === "resolve") return { type: "resolve", note: args.join(" ") };
  if (args.length !== 1) throw bad();
  const arg = args[0];
  if (cmd === "assign") {
    if (arg.toLowerCase() === "me") return { type: "assign", userId: callerId };
    const m = /^<@([UW][A-Z0-9]+)(\|[^<>]*)?>$/.exec(arg);
    if (m) return { type: "assign", userId: m[1] };
  } else if (cmd === "priority") {
    const m = /^p([1-4])$/i.exec(arg);
    if (m) return { type: "priority", level: Number(m[1]) };
  } else if (cmd === "snooze") {
    const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/i.exec(arg);
    const minutes = m ? Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
    if (minutes > 0) return { type: "snooze", minutes };
  }
  throw bad();
}

export function businessMinutesBetween(start: number, end: number, h: Hours): number {
  if (!(h.openMinute >= 0 && h.openMinute < h.closeMinute && h.closeMinute <= 1440)) throw new RangeError("bad hours");
  if (end <= start) return 0;
  const DAY = 86400000;
  const s = start + h.utcOffsetMinutes * 60000;
  const e = end + h.utcOffsetMinutes * 60000;
  let total = 0;
  for (let d = Math.floor(s / DAY) * DAY; d < e; d += DAY) {
    const date = new Date(d);
    if (!h.workDays.includes(date.getUTCDay()) || h.holidays.includes(date.toISOString().slice(0, 10))) continue;
    total += Math.max(0, Math.min(e, d + h.closeMinute * 60000) - Math.max(s, d + h.openMinute * 60000));
  }
  return Math.floor(total / 60000);
}

export function onCallAt(r: Rotation, at: number): string | null {
  if (r.shiftMinutes <= 0) throw new RangeError("bad shift");
  const ok = (u: string) => !r.unavailable.includes(u);
  const over = r.overrides.filter((o) => o.from <= at && at < o.to && ok(o.userId)).pop();
  if (over) return over.userId;
  const n = r.members.length;
  if (!n) return null;
  const first = ((Math.floor((at - r.startAt) / (r.shiftMinutes * 60000)) % n) + n) % n;
  for (let i = 0; i < n; i++) {
    const u = r.members[(first + i) % n];
    if (ok(u)) return u;
  }
  return null;
}

export function applyEvent(ticket: Ticket, event: TicketEvent): Ticket {
  const t = { ...ticket, lastActivityAt: Math.max(ticket.lastActivityAt, event.at) };
  const done = ticket.status === "resolved";
  switch (event.type) {
    case "assign":
      if (done) throw new Error("resolved");
      t.assigneeId = event.userId;
      if (t.status === "new") t.status = "open";
      break;
    case "staff_reply":
      t.firstResponseAt ??= event.at;
      if (!done) {
        t.status = "pending";
        t.assigneeId ??= event.userId;
      }
      break;
    case "customer_reply":
      if (done) {
        t.status = t.assigneeId === null ? "new" : "open";
        t.reopenCount++;
      } else if (t.status === "pending") t.status = "open";
      break;
    case "resolve":
      if (done) throw new Error("resolved");
      t.status = "resolved";
  }
  return t;
}

const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3));
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function findDuplicate(incoming: Request, existing: Existing[], options: { windowMs: number; threshold: number }): string | null {
  const mine = words(incoming.text);
  const found = existing.flatMap((c) => {
    const age = incoming.createdAt - c.createdAt;
    if (c.resolved || (c.channelId !== incoming.channelId && c.requesterId !== incoming.requesterId)) return [];
    if (age < 0 || age > options.windowMs) return [];
    const theirs = words(c.text);
    if (!mine.size || !theirs.size) return [];
    const shared = [...mine].filter((w) => theirs.has(w)).length;
    const score = shared / (mine.size + theirs.size - shared);
    return score >= options.threshold ? [{ c, score }] : [];
  });
  found.sort((a, b) => b.score - a.score || b.c.createdAt - a.c.createdAt || order(a.c.id, b.c.id));
  return found[0]?.c.id ?? null;
}

export function formatDigest(items: DigestItem[], now: number, limit: number): string {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("bad limit");
  if (!items.length) return "No stale requests.";
  const sorted = [...items].sort((a, b) => a.priority - b.priority || a.lastActivityAt - b.lastActivityAt || order(a.id, b.id));
  const lines = sorted.slice(0, limit).map((i) => {
    const total = Math.max(0, Math.floor((now - i.lastActivityAt) / 60000));
    const parts: [number, string][] = [[Math.floor(total / 1440), "d"], [Math.floor(total / 60) % 24, "h"], [total % 60, "m"]];
    const age = parts.filter(([n]) => n).map(([n, u]) => `${n}${u}`).join(" ") || "0m";
    const short = i.title.length > 40 ? i.title.slice(0, 39) + "…" : i.title;
    const title = short.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const owner = i.assigneeId === null ? "unassigned" : `<@${i.assigneeId}>`;
    return `[P${i.priority}] ${i.id} ${title} — ${owner} (idle ${age})`;
  });
  if (sorted.length > limit) lines.push(`…and ${sorted.length - limit} more`);
  return lines.join("\n");
}
