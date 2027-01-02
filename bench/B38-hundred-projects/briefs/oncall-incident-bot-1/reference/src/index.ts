export type Severity = "info" | "warning" | "error" | "critical";
export interface Schedule { start: number; shiftMs: number; users: string[]; overrides: { user: string; start: number; end: number }[] }
export interface Alert { key: string; severity: Severity; at: number }
export interface Group { key: string; severity: Severity; firstAt: number; lastAt: number; count: number }
export interface Policy { levels: { targets: string[]; waitMs: number }[]; repeat: number }
export interface Page { level: number; target: string; at: number }
export interface Event { type: "ack" | "resolve" | "reopen" | "note"; at: number; by: string; text?: string }
export interface Incident { status: "triggered" | "acknowledged" | "resolved"; assignee: string | null; ackedAt: number | null; resolvedAt: number | null; timeline: Event[] }
export interface Times { triggeredAt: number; ackedAt: number | null; resolvedAt: number | null }
export interface Command { action: Event["type"]; id: number; text?: string }

export function onCallAt(s: Schedule, at: number): string | null {
  if (s.users.length === 0 || s.shiftMs <= 0) throw new Error("bad schedule");
  const o = s.overrides.filter((o) => o.start <= at && at < o.end).at(-1);
  if (o) return o.user;
  if (at < s.start) return null;
  return s.users[Math.floor((at - s.start) / s.shiftMs) % s.users.length];
}

const ranks: Severity[] = ["info", "warning", "error", "critical"];

export function groupAlerts(alerts: Alert[], windowMs: number): Group[] {
  if (windowMs < 0) throw new Error("bad window");
  const groups: Group[] = [];
  const latest = new Map<string, Group>();
  for (const a of [...alerts].sort((x, y) => x.at - y.at)) {
    const g = latest.get(a.key);
    if (g && a.at - g.lastAt <= windowMs) {
      g.lastAt = a.at;
      g.count++;
      if (ranks.indexOf(a.severity) > ranks.indexOf(g.severity)) g.severity = a.severity;
    } else {
      const n = { key: a.key, severity: a.severity, firstAt: a.at, lastAt: a.at, count: 1 };
      groups.push(n);
      latest.set(a.key, n);
    }
  }
  return groups.sort((x, y) => x.firstAt - y.firstAt || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

export function duePages(p: Policy, triggeredAt: number, ackedAt: number | null, now: number): Page[] {
  if (!p.levels.length || p.levels.some((l) => l.waitMs <= 0) || !Number.isInteger(p.repeat) || p.repeat < 0) {
    throw new Error("bad policy");
  }
  const pages: Page[] = [];
  let at = triggeredAt;
  for (let pass = 0; pass <= p.repeat; pass++) {
    for (const [i, l] of p.levels.entries()) {
      if (at > now || (ackedAt !== null && at >= ackedAt)) return pages;
      for (const target of new Set(l.targets)) pages.push({ level: i + 1, target, at });
      at += l.waitMs;
    }
  }
  return pages;
}

export function replayIncident(triggeredAt: number, events: Event[]): Incident {
  if (events.some((e) => e.at < triggeredAt)) throw new Error("event before trigger");
  const s: Incident = { status: "triggered", assignee: null, ackedAt: null, resolvedAt: null, timeline: [] };
  for (const { type, at, by, text } of [...events].sort((a, b) => a.at - b.at)) {
    if (type === "note") {
      const t = text?.trim();
      if (t) s.timeline.push({ type, at, by, text: t });
      continue;
    }
    if (type === "ack") {
      if (s.status === "resolved" || (s.status === "acknowledged" && s.assignee === by)) continue;
      s.status = "acknowledged";
      s.assignee = by;
      s.ackedAt ??= at;
    } else if (type === "resolve") {
      if (s.status === "resolved") continue;
      s.status = "resolved";
      s.resolvedAt = at;
    } else {
      if (s.status !== "resolved") continue;
      Object.assign(s, { status: "triggered", assignee: null, ackedAt: null, resolvedAt: null });
    }
    s.timeline.push({ type, at, by });
  }
  return s;
}

function mean(v: number[]): number | null {
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
}

export function incidentStats(list: Times[]) {
  return {
    total: list.length,
    open: list.filter((i) => i.resolvedAt === null).length,
    mttaMs: mean(list.flatMap((i) => (i.ackedAt === null ? [] : [i.ackedAt - i.triggeredAt]))),
    mttrMs: mean(list.flatMap((i) => (i.resolvedAt === null ? [] : [i.resolvedAt - i.triggeredAt]))),
  };
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) throw new Error("bad duration");
  const s = Math.floor(ms / 1000);
  const parts: [number, string][] = [
    [Math.floor(s / 86400), "d"],
    [Math.floor(s / 3600) % 24, "h"],
    [Math.floor(s / 60) % 60, "m"],
    [s % 60, "s"],
  ];
  const i = parts.findIndex(([n]) => n > 0);
  if (i < 0) return "0s";
  return parts.slice(i, i + 2).filter(([n]) => n > 0).map(([n, u]) => n + u).join(" ");
}

export function parseCommand(text: string): Command | null {
  const m = /^(?:\/incident\s+)?(ack|acknowledge|resolve|reopen|note)\s+(?:inc-)?(\d+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const action = (verb === "acknowledge" ? "ack" : verb) as Command["action"];
  const id = Number(m[2]);
  const rest = m[3]?.trim();
  if (id === 0 || (action === "note") !== Boolean(rest)) return null;
  return rest ? { action, id, text: rest } : { action, id };
}
