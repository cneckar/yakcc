export type Backoff = { type: "fixed" | "exponential"; baseMs: number; maxMs?: number; jitter?: number };
export type Job = {
  id: string; type: string; payload: unknown; priority: number;
  state: "pending" | "active" | "completed" | "failed";
  attempts: number; maxAttempts: number; backoff: Backoff;
  createdAt: number; runAt: number;
  startedAt: number | null; finishedAt: number | null; lastError: string | null;
};

const need = (ok: boolean, what: string) => { if (!ok) throw new RangeError(`invalid ${what}`); };
const int = (n: unknown, min: number) => Number.isInteger(n) && (n as number) >= min;

function checkBackoff(b: Backoff) {
  need(b.type === "fixed" || b.type === "exponential", "type");
  need(int(b.baseMs, 0), "baseMs");
  need(b.maxMs === undefined || int(b.maxMs, 0), "maxMs");
  need(b.jitter === undefined || (typeof b.jitter === "number" && b.jitter >= 0 && b.jitter <= 1), "jitter");
}

export function backoffDelay(backoff: Backoff, attempt: number, random?: number): number {
  checkBackoff(backoff);
  need(int(attempt, 1), "attempt");
  let d = backoff.baseMs;
  if (backoff.type === "exponential" && d > 0) d *= 2 ** (attempt - 1);
  if (backoff.maxMs !== undefined) d = Math.min(d, backoff.maxMs);
  const j = backoff.jitter ?? 0;
  if (j === 0) return d;
  need(typeof random === "number" && random >= 0 && random < 1, "random");
  return Math.floor(d - d * j * random!);
}

export function createJob(
  input: { id: string; type: string; payload?: unknown; priority?: number; maxAttempts?: number; backoff?: Backoff; delayMs?: number; runAt?: number },
  now: number,
): Job {
  const { id, type, delayMs, runAt } = input;
  const priority = input.priority === undefined ? 0 : input.priority;
  const maxAttempts = input.maxAttempts === undefined ? 3 : input.maxAttempts;
  const backoff: Backoff = input.backoff === undefined ? { type: "exponential", baseMs: 1000, maxMs: 60000 } : input.backoff;
  need(id.trim() !== "", "id");
  need(type.trim() !== "", "type");
  need(Number.isInteger(priority), "priority");
  need(int(maxAttempts, 1), "maxAttempts");
  need(delayMs === undefined || int(delayMs, 0), "delayMs");
  need(runAt === undefined || int(runAt, 0), "runAt");
  need(delayMs === undefined || runAt === undefined, "schedule");
  checkBackoff(backoff);
  return {
    id, type, payload: input.payload === undefined ? null : input.payload, priority,
    state: "pending", attempts: 0, maxAttempts, backoff,
    createdAt: now, runAt: runAt ?? now + (delayMs ?? 0),
    startedAt: null, finishedAt: null, lastError: null,
  };
}

const cmp = <T>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);

export function selectJobs(jobs: Job[], now: number, options: { concurrency: number; typeLimits?: Record<string, number> }) {
  const limits = new Map(Object.entries(options.typeLimits ?? {}));
  need(int(options.concurrency, 0), "concurrency");
  for (const v of limits.values()) need(int(v, 0), "typeLimits");
  const running = new Map<string, number>();
  let total = 0;
  for (const j of jobs) if (j.state === "active") { total++; running.set(j.type, (running.get(j.type) ?? 0) + 1); }
  const order = jobs.filter((j) => j.state === "pending" && j.runAt <= now).sort(
    (a, b) => b.priority - a.priority || a.runAt - b.runAt || a.createdAt - b.createdAt || cmp(a.id, b.id));
  const updated = new Map<Job, Job>();
  for (const j of order) {
    if (total >= options.concurrency) break;
    const n = running.get(j.type) ?? 0;
    if (n >= (limits.get(j.type) ?? Infinity)) continue;
    running.set(j.type, n + 1);
    total++;
    updated.set(j, { ...j, state: "active", attempts: j.attempts + 1, startedAt: now });
  }
  return { jobs: jobs.map((j) => updated.get(j) ?? j), claimed: [...updated.values()] };
}

export function failJob(job: Job, error: string, now: number, options: { random?: number; retryable?: boolean } = {}): Job {
  if (job.state !== "active") throw new Error("job is not active");
  if ((options.retryable ?? true) && job.attempts < job.maxAttempts) {
    const runAt = now + backoffDelay(job.backoff, job.attempts, options.random);
    return { ...job, state: "pending", runAt, startedAt: null, finishedAt: null, lastError: error };
  }
  return { ...job, state: "failed", finishedAt: now, lastError: error };
}

export function recoverStalled(jobs: Job[], now: number, timeoutMs: number) {
  need(int(timeoutMs, 1), "timeoutMs");
  const retriedIds: string[] = [];
  const failedIds: string[] = [];
  const out = jobs.map((j): Job => {
    if (j.state !== "active" || j.startedAt === null || now - j.startedAt < timeoutMs) return j;
    if (j.attempts < j.maxAttempts) {
      retriedIds.push(j.id);
      return { ...j, state: "pending", runAt: now, startedAt: null, lastError: "stalled" };
    }
    failedIds.push(j.id);
    return { ...j, state: "failed", finishedAt: now, lastError: "stalled" };
  });
  return { jobs: out, retriedIds, failedIds };
}

function parseField(field: string, max: number): Set<number> {
  const values = new Set<number>();
  for (const item of field.split(",")) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
    need(m !== null, "expression");
    const [, star, a, b, s] = m!;
    need(s === undefined || star !== undefined || b !== undefined, "step");
    const lo = star ? 0 : Number(a);
    const hi = star ? max : Number(b ?? a);
    const step = Number(s ?? 1);
    need(lo <= hi && hi <= max && step >= 1, "range");
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return values;
}

export function nextCronTime(expression: string, after: number): number {
  need(int(after, 0), "after");
  const fields = expression.trim().split(/\s+/);
  need(fields.length === 2, "expression");
  const minutes = parseField(fields[0], 59);
  const hours = parseField(fields[1], 23);
  let t = (Math.floor(after / 60000) + 1) * 60000;
  while (!minutes.has(Math.floor(t / 60000) % 60) || !hours.has(Math.floor(t / 3600000) % 24)) t += 60000;
  return t;
}

export function summarizeJobs(jobs: Job[], now: number) {
  const counts = { ready: 0, delayed: 0, active: 0, completed: 0, failed: 0 };
  let oldest: number | null = null;
  let nextRunAt: number | null = null;
  const types = new Map<string, number>();
  for (const j of jobs) {
    types.set(j.type, (types.get(j.type) ?? 0) + 1);
    if (j.state !== "pending") counts[j.state]++;
    else if (j.runAt <= now) { counts.ready++; oldest = Math.min(oldest ?? j.runAt, j.runAt); }
    else { counts.delayed++; nextRunAt = Math.min(nextRunAt ?? j.runAt, j.runAt); }
  }
  const done = counts.completed + counts.failed;
  return {
    total: jobs.length, counts,
    oldestReadyAgeMs: oldest === null ? null : now - oldest,
    nextRunAt,
    failureRate: done === 0 ? null : Math.round((counts.failed / done) * 10000) / 10000,
    byType: Object.fromEntries(types) as Record<string, number>,
  };
}
