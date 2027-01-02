export type Segment = { price: number | null; firstSeen: number; lastSeen: number };
export type Change =
  | { kind: "first" }
  | { kind: "drop" | "rise"; from: number; to: number }
  | { kind: "sold-out"; from: number }
  | { kind: "restocked"; to: number };
export type Job = { id: string; url: string; dueAt: number; priority: number };
export type State = { intervalMs: number; failures: number };
export type Config = { minIntervalMs: number; maxIntervalMs: number; retryBaseMs: number; maxFailures: number };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function canonicalizeUrl(input: string, dropParams: string[]): string {
  const url = new URL(input);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError("unsupported scheme");
  const drop = new Set(dropParams.map((p) => p.toLowerCase()));
  const kept = [...url.searchParams].filter(([k]) => !k.toLowerCase().startsWith("utm_") && !drop.has(k.toLowerCase()));
  kept.sort((a, b) => cmp(a[0], b[0]));
  const query = new URLSearchParams(kept).toString();
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return `${url.protocol}//${url.host}${path}${query ? "?" + query : ""}`;
}

export function isPathAllowed(robotsTxt: string, userAgent: string, path: string): boolean {
  type Rule = { allow: boolean; value: string };
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let open = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.split("#")[0]!;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const field = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (field === "user-agent") {
      if (!open) groups.push({ agents: [], rules: [] });
      open = true;
      groups.at(-1)!.agents.push(value.toLowerCase());
    } else if (field === "allow" || field === "disallow") {
      open = false;
      groups.at(-1)?.rules.push({ allow: field === "allow", value });
    }
  }
  let chosen = groups.filter((g) => g.agents.includes(userAgent.toLowerCase()));
  if (!chosen.length) chosen = groups.filter((g) => g.agents.includes("*"));
  const matches = chosen.flatMap((g) => g.rules).filter((r) => r.value && toRegex(r.value).test(path));
  matches.sort((a, b) => b.value.length - a.value.length || Number(b.allow) - Number(a.allow));
  return matches[0]?.allow ?? true;
}

function toRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s\\S]*");
  return new RegExp("^" + body + (anchored ? "$" : ""));
}

export function scheduleNext(state: State, result: "changed" | "unchanged" | "error", now: number, config: Config) {
  const { minIntervalMs: min, maxIntervalMs: max } = config;
  if (min > max) throw new RangeError("min exceeds max");
  if (result === "error") {
    const failures = state.failures + 1;
    const nextRunAt = failures >= config.maxFailures ? null : now + Math.min(max, config.retryBaseMs * 2 ** (failures - 1));
    return { intervalMs: state.intervalMs, failures, nextRunAt };
  }
  const scaled = Math.floor(result === "changed" ? state.intervalMs / 2 : state.intervalMs * 1.5);
  const intervalMs = Math.min(max, Math.max(min, scaled));
  return { intervalMs, failures: 0, nextRunAt: now + intervalMs };
}

export function planBatch(
  jobs: Job[],
  lastStartByHost: Record<string, number>,
  now: number,
  options: { perHostDelayMs: number; limit: number },
): { id: string; startAt: number }[] {
  const last = new Map(Object.entries(lastStartByHost));
  return jobs
    .filter((j) => j.dueAt <= now)
    .sort((a, b) => b.priority - a.priority || a.dueAt - b.dueAt || cmp(a.id, b.id))
    .slice(0, options.limit)
    .map((j) => {
      const host = new URL(j.url).host;
      const prev = last.get(host);
      const startAt = prev === undefined ? now : Math.max(now, prev + options.perHostDelayMs);
      last.set(host, startAt);
      return { id: j.id, startAt };
    })
    .sort((a, b) => a.startAt - b.startAt);
}

export function recordPrice(history: Segment[], observation: { price: number | null; at: number }): { history: Segment[]; change: Change | null } {
  const { price, at } = observation;
  const next = history.map((s) => ({ ...s }));
  const fresh = { price, firstSeen: at, lastSeen: at };
  const last = next.at(-1);
  if (!last) return { history: [fresh], change: { kind: "first" } };
  if (at <= last.lastSeen) return { history: next, change: null };
  if (price === last.price) {
    last.lastSeen = at;
    return { history: next, change: null };
  }
  next.push(fresh);
  const from = last.price;
  let change: Change;
  if (from === null) change = { kind: "restocked", to: price! };
  else if (price === null) change = { kind: "sold-out", from };
  else change = { kind: price < from ? "drop" : "rise", from, to: price };
  return { history: next, change };
}

export function summarizeWindow(history: Segment[], from: number, to: number): { min: number; max: number; average: number } | null {
  if (to <= from) throw new RangeError("empty window");
  let min = Infinity, max = -Infinity, sum = 0, total = 0;
  history.forEach((s, i) => {
    const end = history[i + 1]?.firstSeen ?? s.lastSeen;
    const duration = Math.min(to, end) - Math.max(from, s.firstSeen);
    if (s.price === null || duration <= 0) return;
    min = Math.min(min, s.price);
    max = Math.max(max, s.price);
    sum += s.price * duration;
    total += duration;
  });
  return total ? { min, max, average: Math.round(sum / total) } : null;
}
