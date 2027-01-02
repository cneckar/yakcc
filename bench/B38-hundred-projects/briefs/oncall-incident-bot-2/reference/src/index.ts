export type Severity = 1 | 2 | 3 | 4;
export type Status = "triggered" | "acknowledged" | "resolved";
export type Incident = {
  id: string; status: Status; severity: Severity;
  assignee: string | null; ackedAt: number | null; resolvedAt: number | null;
};
export type Event = { at: number; by: string } & (
  | { type: "ack" | "resolve" | "reopen" }
  | { type: "severity"; severity: Severity }
  | { type: "assign"; to: string }
  | { type: "note"; text: string }
);

export function parseCommand(text: string) {
  const [head, rawAction, rawId, ...args] = text.trim().split(/\s+/);
  if (head.toLowerCase() !== "/incident") throw new Error("not a command");
  const action = (rawAction ?? "").toLowerCase();
  if (!["ack", "resolve", "note", "severity", "assign"].includes(action)) throw new Error("unknown action");
  if (!/^inc-\d+$/i.test(rawId ?? "")) throw new Error("bad incident id");
  const id = rawId.toUpperCase();
  const message = args.join(" ");
  if (action === "ack" && args.length === 0) return { action, id };
  if (action === "resolve") return { action, id, message: message || null };
  if (action === "note" && message) return { action, id, message };
  if (action === "severity" && args.length === 1 && /^sev[1-4]$/i.test(args[0]))
    return { action, id, severity: Number(args[0].slice(3)) };
  if (action === "assign" && args.length === 1 && /^@[A-Za-z0-9._-]+$/.test(args[0]))
    return { action, id, assignee: args[0].slice(1) };
  throw new Error("bad arguments");
}

export function classifySeverity(
  labels: Record<string, string>,
  rules: { match: Record<string, string>; severity: Severity }[],
  fallback: Severity,
): Severity {
  const hits = rules.filter((r) =>
    Object.entries(r.match).every(([k, p]) =>
      Object.hasOwn(labels, k) && (p.endsWith("*") ? labels[k].startsWith(p.slice(0, -1)) : labels[k] === p)));
  return hits.length ? (Math.min(...hits.map((r) => r.severity)) as Severity) : fallback;
}

export function applyEvent(incident: Incident, event: Event): Incident {
  const next = { ...incident };
  if (event.type === "note") return next;
  if ((incident.status === "resolved") !== (event.type === "reopen")) throw new Error("invalid transition");
  if (event.type === "ack" && next.status === "triggered") {
    next.status = "acknowledged";
    next.ackedAt = event.at;
    next.assignee ??= event.by;
  } else if (event.type === "resolve") {
    next.status = "resolved";
    next.resolvedAt = event.at;
  } else if (event.type === "reopen") {
    next.status = "triggered";
    next.ackedAt = next.resolvedAt = null;
  } else if (event.type === "severity") next.severity = event.severity;
  else if (event.type === "assign") next.assignee = event.to;
  return next;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError("bad duration");
  let s = Math.floor(ms / 1000);
  const parts: string[] = [];
  for (const [unit, size] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]] as const) {
    const n = Math.floor(s / size);
    s %= size;
    if (n) parts.push(n + unit);
  }
  return parts.slice(0, 2).join(" ") || "0s";
}

function describe(e: Event): string {
  switch (e.type) {
    case "ack": return "acknowledged";
    case "resolve": return "resolved";
    case "reopen": return "reopened";
    case "severity": return `set severity to SEV${e.severity}`;
    case "assign": return `assigned to ${e.to}`;
    case "note": return `noted: ${e.text}`;
  }
}

export function buildTimeline(events: (Event & { id: string })[], startedAt: number): string[] {
  const seen = new Set<string>();
  return events
    .filter((e) => !seen.has(e.id) && seen.add(e.id))
    .sort((a, b) => a.at - b.at)
    .map((e) => `[${e.at < startedAt ? "-" : "+"}${formatDuration(Math.abs(e.at - startedAt))}] ${e.by} ${describe(e)}`);
}

export function computeMetrics(
  incidents: { startedAt: number; ackedAt: number | null; resolvedAt: number | null }[],
) {
  const mean = (a: number[]) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const a = incidents.flatMap((i) => (i.ackedAt === null ? [] : [i.ackedAt - i.startedAt]));
  const r = incidents.flatMap((i) => (i.resolvedAt === null ? [] : [i.resolvedAt - i.startedAt]));
  return { count: incidents.length, acked: a.length, resolved: r.length, mttaMs: mean(a), mttrMs: mean(r) };
}

export function renderPage(
  page: { id: string; severity: Severity; service: string; title: string },
  maxLength: number,
): string {
  const prefix = `[SEV${page.severity}] ${page.id} ${page.service}: `;
  const full = prefix + (page.title.replace(/\s+/g, " ").trim() || "(no title)");
  if (full.length <= maxLength) return full;
  if (maxLength < prefix.length + 3) throw new RangeError("maxLength too small");
  return full.slice(0, maxLength - 3) + "...";
}
