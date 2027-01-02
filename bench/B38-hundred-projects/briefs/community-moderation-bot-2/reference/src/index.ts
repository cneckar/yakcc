export function parseDuration(text: string): number | null {
  const m = /^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(text);
  if (!m) return null;
  const sizes = [604800, 86400, 3600, 60, 1];
  const total = sizes.reduce((sum, size, i) => sum + size * Number(m[i + 1] ?? 0), 0);
  return total > 0 ? total : null;
}

export function parseModCommand(input: string) {
  const [cmd = "", target = "", ...rest] = input.trim().split(/\s+/);
  const c = /^!(warn|mute|kick|ban|unban)$/i.exec(cmd);
  if (!c) return { ok: false as const, error: "unknown_command" };
  const action = c[1]!.toLowerCase();
  const t = /^(?:(\d+)|<@(\d+)>)$/.exec(target);
  if (!t) return { ok: false as const, error: "invalid_target" };
  let durationSeconds: number | null = null;
  if (action === "mute" || action === "ban") {
    durationSeconds = parseDuration(rest[0] ?? "");
    if (durationSeconds !== null) rest.shift();
    else if (action === "mute") return { ok: false as const, error: "missing_duration" };
  }
  return { ok: true as const, action, targetId: (t[1] ?? t[2])!, durationSeconds, reason: rest.join(" ") || "No reason given" };
}

type Member = { id: string; roleIds: string[] };
type Server = { ownerId: string; roles: Record<string, { rank: number; permissions: string[] }> };

export function checkModeration(actor: Member, target: Member, action: string, server: Server) {
  if (actor.id === target.id) return "self";
  if (target.id === server.ownerId) return "target_is_owner";
  if (actor.id === server.ownerId) return "ok";
  const known = (m: Member) => m.roleIds.filter((r) => Object.hasOwn(server.roles, r)).map((r) => server.roles[r]!);
  const rank = (m: Member) => Math.max(0, ...known(m).map((r) => r.rank));
  if (!known(actor).some((r) => r.permissions.includes(action) || r.permissions.includes("admin"))) return "missing_permission";
  return rank(actor) > rank(target) ? "ok" : "hierarchy";
}

type Action = { userId: string; type: "mute" | "ban" | "unmute" | "unban"; at: number; durationSeconds: number | null };
type Sanction = { userId: string; type: "mute" | "ban"; expiresAt: number | null };

export function activeSanctions(actions: Action[], now: number): Sanction[] {
  const state = new Map<string, Sanction>();
  for (const a of actions.filter((x) => x.at <= now).sort((x, y) => x.at - y.at)) {
    const type = a.type === "mute" || a.type === "unmute" ? "mute" : "ban";
    const key = JSON.stringify([a.userId, type]);
    if (a.type.startsWith("un")) state.delete(key);
    else state.set(key, { userId: a.userId, type, expiresAt: a.durationSeconds === null ? null : a.at + a.durationSeconds });
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...state.values()]
    .filter((s) => s.expiresAt === null || s.expiresAt > now)
    .sort((a, b) => cmp(a.userId, b.userId) || cmp(a.type, b.type));
}

type Message = { id: string; authorId: string; content: string; sentAt: number; pinned: boolean };
type Criteria = { limit: number; authorId?: string; contains?: string; maxAgeSeconds?: number };

export function selectForPurge(messages: Message[], criteria: Criteria, now: number): string[] {
  const { limit, authorId, contains, maxAgeSeconds } = criteria;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit");
  return messages
    .filter((m) => !m.pinned
      && (authorId === undefined || m.authorId === authorId)
      && (contains === undefined || m.content.toLowerCase().includes(contains.toLowerCase()))
      && (maxAgeSeconds === undefined || now - m.sentAt <= maxAgeSeconds))
    .sort((a, b) => b.sentAt - a.sentAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, limit)
    .map((m) => m.id);
}

export function detectRaids(joins: { userId: string; at: number }[], options: { windowSeconds: number; threshold: number }) {
  const { windowSeconds, threshold } = options;
  if (!Number.isInteger(threshold) || threshold < 2 || !(windowSeconds > 0)) throw new RangeError("options");
  const sorted = [...joins].sort((a, b) => a.at - b.at);
  const spans: [number, number][] = [];
  for (let i = 0; i + threshold - 1 < sorted.length; i++) {
    const j = i + threshold - 1;
    if (sorted[j]!.at - sorted[i]!.at > windowSeconds) continue;
    const last = spans[spans.length - 1];
    if (last && i <= last[1]) last[1] = j;
    else spans.push([i, j]);
  }
  return spans.map(([i, j]) => ({
    start: sorted[i]!.at,
    end: sorted[j]!.at,
    userIds: [...new Set(sorted.slice(i, j + 1).map((x) => x.userId))],
  }));
}
