export type CronFields = { minutes: number[]; hours: number[]; daysOfMonth: number[]; months: number[]; daysOfWeek: number[] };

function field(text: string, min: number, max: number): number[] {
  const out = new Set<number>();
  for (const item of text.split(",")) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw new RangeError("bad cron item");
    const [, star, a, b, s] = m;
    if (s !== undefined && !star && b === undefined) throw new RangeError("step on number");
    const lo = star ? min : Number(a);
    const hi = star ? max : b === undefined ? lo : Number(b);
    const step = s === undefined ? 1 : Number(s);
    if (lo < min || hi > max || lo > hi || step < 1) throw new RangeError("out of range");
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}

export function parseCron(expr: string): CronFields {
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5) throw new RangeError("need five fields");
  return {
    minutes: field(p[0], 0, 59), hours: field(p[1], 0, 23), daysOfMonth: field(p[2], 1, 31),
    months: field(p[3], 1, 12), daysOfWeek: field(p[4], 0, 6),
  };
}

export function nextCronTime(expr: string, after: number): number | null {
  const f = parseCron(expr);
  const p = expr.trim().split(/\s+/);
  const either = p[2] !== "*" && p[4] !== "*";
  const start = (Math.floor(after / 60000) + 1) * 60000;
  let day = Math.floor(start / 86400000) * 86400000;
  for (let i = 0; i < 366 * 30; i++, day += 86400000) {
    const d = new Date(day);
    const dom = f.daysOfMonth.includes(d.getUTCDate());
    const dow = f.daysOfWeek.includes(d.getUTCDay());
    if (!f.months.includes(d.getUTCMonth() + 1) || !(either ? dom || dow : dom && dow)) continue;
    for (const h of f.hours) for (const m of f.minutes) {
      const t = day + h * 3600000 + m * 60000;
      if (t >= start) return t;
    }
  }
  return null;
}

export function dueRuns(o: { anchor: number; every: number; lastRun: number | null; now: number; policy: "all" | "latest" | "none"; maxRuns?: number }) {
  const { anchor, every, lastRun, now, policy, maxRuns } = o;
  if (!Number.isInteger(every) || every <= 0) throw new RangeError("every");
  if (maxRuns !== undefined && (!Number.isInteger(maxRuns) || maxRuns < 0)) throw new RangeError("maxRuns");
  const first = lastRun === null ? 0 : Math.max(0, Math.floor((lastRun - anchor) / every) + 1);
  const last = Math.floor((now - anchor) / every);
  const due = Math.max(0, last - first + 1);
  const n = policy === "none" ? 0 : policy === "latest" ? Math.min(1, due) : Math.min(due, maxRuns ?? due);
  const run = Array.from({ length: n }, (_, i) => anchor + (last - n + 1 + i) * every);
  return { run, skipped: due - n, nextAt: anchor + Math.max(0, last + 1) * every };
}

type LeaseJob = { id: string; state: "waiting" | "active" | "completed" | "failed"; stalls: number; leaseExpiresAt?: number; error?: string };

export function recoverStalled(jobs: LeaseJob[], now: number, maxStalls: number) {
  const requeued: string[] = [], failed: string[] = [];
  const out = jobs.map((j): LeaseJob => {
    if (j.state !== "active" || j.leaseExpiresAt! > now) return { ...j };
    const { leaseExpiresAt: _, ...rest } = j;
    const stalls = j.stalls + 1;
    if (stalls > maxStalls) { failed.push(j.id); return { ...rest, stalls, state: "failed", error: "stalled" }; }
    requeued.push(j.id);
    return { ...rest, stalls, state: "waiting" };
  });
  return { jobs: out, requeued, failed };
}

type Incoming = { id: string; key?: string; runAt: number; payload: unknown };
type UniqueJob = Incoming & { state: "delayed" | "waiting" | "active" | "completed" | "failed" };

export function enqueueUnique(jobs: UniqueJob[], incoming: Incoming, mode: "ignore" | "replace" | "debounce", now: number) {
  if (jobs.some((j) => j.id === incoming.id)) throw new Error("duplicate id");
  const state = (runAt: number) => (runAt > now ? "delayed" as const : "waiting" as const);
  const match = incoming.key === undefined ? undefined
    : jobs.find((j) => j.key === incoming.key && (j.state === "delayed" || j.state === "waiting" || j.state === "active"));
  if (!match) return { jobs: [...jobs, { ...incoming, state: state(incoming.runAt) }], outcome: "added" as const, id: incoming.id };
  if (mode === "ignore" || match.state === "active") return { jobs: [...jobs], outcome: "ignored" as const, id: match.id };
  const runAt = mode === "replace" ? incoming.runAt : Math.max(match.runAt, incoming.runAt);
  const next: UniqueJob = { ...match, payload: incoming.payload, runAt, state: state(runAt) };
  return { jobs: jobs.map((j) => (j === match ? next : j)), outcome: mode === "replace" ? "replaced" as const : "debounced" as const, id: match.id };
}

type DepJob = { id: string; dependsOn: string[]; state: "blocked" | "waiting" | "active" | "completed" | "failed" | "cancelled" };

export function resolveDependencies(jobs: DepJob[]) {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const doomed = new Set<string>();
  const inCycle = (start: DepJob) => {
    const seen = new Set<string>();
    const stack = [...start.dependsOn];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === start.id) return true;
      const j = byId.get(id);
      if (!j || j.state !== "blocked" || seen.has(id)) continue;
      seen.add(id);
      stack.push(...j.dependsOn);
    }
    return false;
  };
  for (const j of jobs) if (j.state === "blocked" && inCycle(j)) doomed.add(j.id);
  for (let changed = true; changed;) {
    changed = false;
    for (const j of jobs) {
      if (j.state !== "blocked" || doomed.has(j.id)) continue;
      if (j.dependsOn.some((id) => { const d = byId.get(id); return !d || d.state === "failed" || d.state === "cancelled" || doomed.has(id); })) {
        doomed.add(j.id);
        changed = true;
      }
    }
  }
  const unblocked: string[] = [], cancelled: string[] = [];
  const out = jobs.map((j): DepJob => {
    if (j.state !== "blocked") return { ...j };
    if (doomed.has(j.id)) { cancelled.push(j.id); return { ...j, state: "cancelled" }; }
    if (j.dependsOn.every((id) => byId.get(id)!.state === "completed")) { unblocked.push(j.id); return { ...j, state: "waiting" }; }
    return { ...j };
  });
  return { jobs: out, unblocked, cancelled };
}

type ReportJob = { state: "delayed" | "waiting" | "active" | "completed" | "failed"; enqueuedAt: number; startedAt?: number; finishedAt?: number };

export function queueReport(jobs: ReportJob[], now: number, windowMs: number) {
  const counts = { delayed: 0, waiting: 0, active: 0, completed: 0, failed: 0 };
  let oldestWaitingAge: number | null = null;
  let done = 0, bad = 0;
  const durations: number[] = [];
  for (const j of jobs) {
    counts[j.state]++;
    if (j.state === "waiting") oldestWaitingAge = Math.max(oldestWaitingAge ?? -Infinity, now - j.enqueuedAt);
    if ((j.state === "completed" || j.state === "failed") && j.finishedAt! > now - windowMs && j.finishedAt! <= now) {
      done++;
      if (j.state === "failed") bad++;
      else durations.push(j.finishedAt! - j.startedAt!);
    }
  }
  durations.sort((a, b) => a - b);
  return {
    counts, oldestWaitingAge,
    failureRate: done ? Math.round((bad / done) * 10000) / 10000 : null,
    p95Duration: durations.length ? durations[Math.ceil((95 * durations.length) / 100) - 1] : null,
  };
}
