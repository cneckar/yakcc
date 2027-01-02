export type Role = "member" | "moderator" | "admin" | "owner";
export type Action = "warn" | "mute" | "kick" | "ban" | "unban";
export type Member = { id: string; role: Role };
export type ChatMessage = { userId: string; content: string; timestamp: number };
export type SpamLimits = { windowMs: number; maxMessages: number; maxDuplicates: number };
export type Warning = { issuedAt: number; revoked?: boolean };
export type Step = { count: number; action: "mute" | "kick" | "ban"; durationSeconds?: number };
export type Policy = { expiryMs: number; steps: Step[] };
export type LogEntry = {
  timestamp: number;
  action: Action;
  moderatorId: string;
  targetId: string;
  durationSeconds: number | null;
  reason: string;
};
export type ParseResult =
  | { ok: true; command: "warn" | "mute" | "ban" | "unban"; targetId: string; durationSeconds: number | null; reason: string }
  | { ok: false; error: "missing-target" | "invalid-target" | "missing-duration" };

const UNITS: [string, number][] = [["w", 604800], ["d", 86400], ["h", 3600], ["m", 60], ["s", 1]];
const words = (s: string) => s.split(/\s+/).filter(Boolean);

export function parseDuration(text: string): number | null {
  const m = /^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(text);
  if (!m) return null;
  const total = UNITS.reduce((sum, [, size], i) => sum + Number(m[i + 1] ?? 0) * size, 0);
  return total > 0 ? total : null;
}

export function formatDuration(seconds: number): string {
  if (!Number.isInteger(seconds) || seconds <= 0) throw new RangeError("invalid duration");
  let rest = seconds;
  let out = "";
  for (const [unit, size] of UNITS) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n) out += `${n}${unit}`;
  }
  return out;
}

export function parseCommand(message: string, prefix: string): ParseResult | null {
  const text = message.trim();
  if (!text.startsWith(prefix)) return null;
  const body = text.slice(prefix.length);
  if (/^\s/.test(body)) return null;
  const [name = "", target, ...rest] = words(body);
  const command = name.toLowerCase();
  if (command !== "warn" && command !== "mute" && command !== "ban" && command !== "unban") return null;
  if (target === undefined) return { ok: false, error: "missing-target" };
  const m = /^(?:(\d+)|<@(\d+)>)$/.exec(target);
  if (!m) return { ok: false, error: "invalid-target" };
  let durationSeconds: number | null = null;
  if (command === "mute" || command === "ban") {
    durationSeconds = parseDuration(rest[0] ?? "");
    if (durationSeconds !== null) rest.shift();
    else if (command === "mute") return { ok: false, error: "missing-duration" };
  }
  return { ok: true, command, targetId: (m[1] ?? m[2])!, durationSeconds, reason: rest.join(" ") };
}

const SUBS: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };
const normWord = (w: string) => w.toLowerCase().replace(/[013457@$]/g, (c) => SUBS[c]!);

export function findBannedWords(message: string, banned: string[]): string[] {
  const found = new Set((message.match(/[a-zA-Z0-9@$]+/g) ?? []).map(normWord));
  return [...new Set(banned)].filter((b) => found.has(normWord(b)));
}

export function findBlockedLinks(message: string, allowedDomains: string[]): string[] {
  const out = new Set<string>();
  for (const token of words(message)) {
    if (!/^(https?:\/\/|www\.)/i.test(token)) continue;
    const host = token
      .replace(/^https?:\/\//i, "")
      .split(/[/?#]/)[0]!
      .replace(/^.*@/, "")
      .replace(/[.,!?;:)]+$/, "")
      .replace(/:\d+$/, "")
      .replace(/\.+$/, "")
      .toLowerCase();
    if (!host) continue;
    const ok = allowedDomains.some((d) => host === d.toLowerCase() || host.endsWith("." + d.toLowerCase()));
    if (!ok) out.add(host);
  }
  return [...out];
}

export function detectSpam(history: ChatMessage[], incoming: ChatMessage, limits: SpamLimits): "duplicate" | "rate" | null {
  const norm = (s: string) => words(s.toLowerCase()).join(" ");
  const recent = history.filter((m) => {
    const age = incoming.timestamp - m.timestamp;
    return m.userId === incoming.userId && age >= 0 && age < limits.windowMs;
  });
  const same = recent.filter((m) => norm(m.content) === norm(incoming.content)).length + 1;
  if (same > limits.maxDuplicates) return "duplicate";
  return recent.length + 1 > limits.maxMessages ? "rate" : null;
}

export function nextSanction(warnings: Warning[], now: number, policy: Policy) {
  const activeCount = warnings.filter((w) => !w.revoked && now - w.issuedAt < policy.expiryMs).length + 1;
  const step = policy.steps.filter((s) => s.count <= activeCount).sort((a, b) => b.count - a.count)[0];
  return { activeCount, action: step?.action ?? ("none" as const), durationSeconds: step?.durationSeconds ?? null };
}

const RANK: Record<Role, number> = { member: 0, moderator: 1, admin: 2, owner: 3 };

export function checkPermission(actor: Member, target: Member, action: Action) {
  if (actor.id === target.id) return "self";
  if (RANK[actor.role] < (action === "ban" || action === "unban" ? 2 : 1)) return "insufficient-role";
  return RANK[target.role] >= RANK[actor.role] ? "target-protected" : "ok";
}

export function formatLogEntry(e: LogEntry): string {
  const time = new Date(e.timestamp).toISOString().slice(0, 19) + "Z";
  let reason = words(e.reason).join(" ") || "no reason given";
  if (reason.length > 100) reason = reason.slice(0, 97) + "...";
  const duration = e.durationSeconds === null ? "" : `duration=${formatDuration(e.durationSeconds)} `;
  return `[${time}] ${e.action.toUpperCase()} target=<@${e.targetId}> by=<@${e.moderatorId}> ${duration}reason: ${reason}`;
}
