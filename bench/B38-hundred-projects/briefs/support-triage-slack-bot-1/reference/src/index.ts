export type Priority = "low" | "normal" | "high" | "urgent";
const LEVELS: Priority[] = ["low", "normal", "high", "urgent"];
export interface Rule { category: string; keywords: string[]; priority: Priority }
export interface Classification { category: string; priority: Priority; matched: string[] }
export interface Agent { id: string; skills: string[]; openTickets: number; capacity: number; available: boolean; lastAssignedAt: number | null }
export interface Ticket { id: string; priority: Priority; status: "open" | "pending" | "resolved"; createdAt: number; lastResponseAt: number | null; escalationLevel: number }
export interface Policy { thresholdMinutes: Record<Priority, number>; maxLevel: number }
export interface Escalation { id: string; level: number; idleMinutes: number }
export type Command =
  | { type: "help" }
  | { type: "assign"; ticketId: string; userId: string }
  | { type: "resolve"; ticketId: string }
  | { type: "snooze"; ticketId: string; minutes: number }
  | { type: "list"; priority: Priority | null };
export interface DigestItem { id: string; priority: Priority; title: string; ownerId: string | null; idleMinutes: number }

export function cleanSlackText(raw: string): string {
  const entities: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };
  return raw
    .replace(/<([^<>]*)>/g, (_, body: string) => {
      if (body.startsWith("@") || body.startsWith("!")) return " ";
      const bar = body.indexOf("|");
      const target = bar < 0 ? body : body.slice(0, bar);
      const label = bar < 0 ? "" : body.slice(bar + 1);
      if (body.startsWith("#")) return label ? `#${label}` : " ";
      return label || target;
    })
    .replace(/&(lt|gt|amp);/g, (m) => entities[m])
    .replace(/\s+/g, " ")
    .trim();
}

function found(text: string, keyword: string): boolean {
  const body = keyword.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, "i").test(text);
}

export function classifyRequest(text: string, rules: Rule[]): Classification {
  let best: Classification = { category: "general", priority: "normal", matched: [] };
  for (const rule of rules) {
    const seen = new Set<string>();
    const matched = rule.keywords.filter((k) => {
      const key = k.toLowerCase();
      if (seen.has(key) || !found(text, k)) return false;
      seen.add(key);
      return true;
    });
    if (matched.length > best.matched.length) best = { category: rule.category, priority: rule.priority, matched };
  }
  if (["urgent", "asap", "outage"].some((w) => found(text, w))) {
    best.priority = LEVELS[Math.min(LEVELS.indexOf(best.priority) + 1, 3)];
  }
  return best;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function assignOwner(category: string, agents: Agent[]): string | null {
  const eligible = agents.filter((a) => a.available && a.openTickets < a.capacity);
  let pool = eligible.filter((a) => a.skills.includes(category));
  if (!pool.length) pool = eligible.filter((a) => a.skills.includes("*"));
  const last = (a: Agent) => a.lastAssignedAt ?? -Number.MAX_VALUE;
  pool.sort((a, b) => a.openTickets - b.openTickets || (last(a) < last(b) ? -1 : last(a) > last(b) ? 1 : 0) || cmp(a.id, b.id));
  return pool[0]?.id ?? null;
}

export function findEscalations(tickets: Ticket[], now: number, policy: Policy): Escalation[] {
  if (LEVELS.some((p) => !(policy.thresholdMinutes[p] > 0))) throw new RangeError("thresholds must be positive");
  return tickets
    .filter((t) => t.status === "open")
    .map((t) => {
      const idleMinutes = Math.floor((now - (t.lastResponseAt ?? t.createdAt)) / 60000);
      const level = Math.min(Math.floor(idleMinutes / policy.thresholdMinutes[t.priority]), policy.maxLevel);
      return { t, level, idleMinutes };
    })
    .filter((x) => x.level > x.t.escalationLevel)
    .sort((a, b) => LEVELS.indexOf(b.t.priority) - LEVELS.indexOf(a.t.priority) || b.idleMinutes - a.idleMinutes || cmp(a.t.id, b.t.id))
    .map(({ t, level, idleMinutes }) => ({ id: t.id, level, idleMinutes }));
}

export function parseCommand(input: string): Command {
  const words = input.trim().split(/\s+/).filter(Boolean);
  const fail = (): never => { throw new Error(`Invalid command: ${input}`); };
  const name = (words[0] ?? "help").toLowerCase();
  const args = words.slice(1);
  const arity = (n: number) => { if (args.length !== n) fail(); };
  const ticket = (s: string) => (/^t-\d+$/i.test(s) ? s.toUpperCase() : fail());
  switch (name) {
    case "help":
      arity(0);
      return { type: "help" };
    case "assign": {
      arity(2);
      const m = /^<@([UW][A-Z0-9]+)(\|[^<>]*)?>$/.exec(args[1]) ?? fail();
      return { type: "assign", ticketId: ticket(args[0]), userId: m[1] };
    }
    case "resolve":
      arity(1);
      return { type: "resolve", ticketId: ticket(args[0]) };
    case "snooze": {
      arity(2);
      const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/i.exec(args[1]) ?? fail();
      const minutes = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
      if (minutes <= 0) fail();
      return { type: "snooze", ticketId: ticket(args[0]), minutes };
    }
    case "list": {
      if (args.length > 1) fail();
      if (!args.length) return { type: "list", priority: null };
      const p = args[0].toLowerCase() as Priority;
      if (!LEVELS.includes(p)) fail();
      return { type: "list", priority: p };
    }
    default:
      return fail();
  }
}

function duration(total: number): string {
  const parts = [[Math.floor(total / 1440), "d"], [Math.floor((total % 1440) / 60), "h"], [total % 60, "m"]] as const;
  return parts.filter(([n]) => n > 0).map(([n, u]) => `${n}${u}`).join(" ") || "0m";
}

export function formatDigest(items: DigestItem[], maxItems: number): string {
  if (!Number.isInteger(maxItems) || maxItems < 1) throw new RangeError("maxItems must be a positive integer");
  if (!items.length) return "No stale tickets.";
  const lines = [`*${items.length} stale ticket${items.length === 1 ? "" : "s"}*`];
  for (const i of items.slice(0, maxItems)) {
    const cut = i.title.length > 40 ? `${i.title.slice(0, 39)}…` : i.title;
    const title = cut.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const owner = i.ownerId === null ? "unassigned" : `<@${i.ownerId}>`;
    lines.push(`• [${i.priority.toUpperCase()}] ${i.id} ${title} — ${owner} (idle ${duration(i.idleMinutes)})`);
  }
  if (items.length > maxItems) lines.push(`…and ${items.length - maxItems} more`);
  return lines.join("\n");
}
