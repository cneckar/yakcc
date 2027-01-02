const isByte = (n: number) => Number.isInteger(n) && n >= 0 && n <= 255;

export function encodeFrame(type: number, seq: number, payload: number[]): number[] {
  if (payload.length > 255 || ![type, seq, ...payload].every(isByte)) throw new RangeError("bad frame");
  const body = [payload.length, type, seq, ...payload];
  return [0xaa, ...body, body.reduce((a, b) => a + b, 0) % 256];
}

export function decodeFrames(bytes: number[]) {
  const frames: { type: number; seq: number; payload: number[] }[] = [];
  let i = 0;
  let dropped = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 0xaa) { i++; dropped++; continue; }
    const len = bytes[i + 1];
    if (len === undefined || i + len + 5 > bytes.length) break;
    const sum = bytes.slice(i + 1, i + len + 4).reduce((a, b) => a + b, 0) % 256;
    if (sum !== bytes[i + len + 4]) { i++; dropped++; continue; }
    frames.push({ type: bytes[i + 2]!, seq: bytes[i + 3]!, payload: bytes.slice(i + 4, i + 4 + len) });
    i += len + 5;
  }
  return { frames, rest: bytes.slice(i), dropped };
}

export function trackSequence(seqs: number[]) {
  if (!seqs.every(isByte)) throw new RangeError("bad sequence number");
  const missing = new Set<number>();
  let high: number | null = null;
  let received = 0, duplicates = 0, late = 0;
  for (const s of seqs) {
    if (high === null) { high = s; received++; continue; }
    const d: number = (s - (high % 256) + 256) % 256;
    if (d === 0) duplicates++;
    else if (d < 128) {
      for (let p = high + 1; p < high + d; p++) missing.add(p);
      high += d;
      received++;
    } else if (missing.delete(high - (256 - d))) { late++; received++; }
    else duplicates++;
  }
  const lost = missing.size;
  return { received, lost, duplicates, late, lossRatio: received ? lost / (received + lost) : 0 };
}

export function linkStatus(
  heartbeats: number[], now: number,
  o: { degradedAfterMs: number; lostAfterMs: number; recoveryCount: number },
) {
  if (!(o.degradedAfterMs > 0 && o.degradedAfterMs < o.lostAfterMs) || !Number.isInteger(o.recoveryCount) || o.recoveryCount < 1)
    throw new RangeError("bad options");
  const times = heartbeats.filter((t) => t <= now).sort((a, b) => a - b);
  if (!times.length) return { status: "never", ageMs: null };
  const ageMs = now - times[times.length - 1]!;
  let since: number | null = null;
  for (let i = 1; i < times.length; i++) {
    if (times[i]! - times[i - 1]! >= o.lostAfterMs) since = 1;
    else if (since !== null) since++;
  }
  const status = ageMs >= o.lostAfterMs ? "lost"
    : ageMs >= o.degradedAfterMs || (since !== null && since < o.recoveryCount) ? "degraded" : "ok";
  return { status, ageMs };
}

type Cmd = { id: string; sentAt: number; attempts: number };

export function stepCommands(
  pending: Cmd[],
  event: { type: "send"; id: string; now: number } | { type: "ack"; id: string } | { type: "tick"; now: number },
  config: { timeoutMs: number; maxAttempts: number },
) {
  const transmit: string[] = [];
  const failed: string[] = [];
  let next: Cmd[] = [];
  if (event.type === "send") {
    if (pending.some((c) => c.id === event.id)) throw new Error("already pending");
    next = [...pending, { id: event.id, sentAt: event.now, attempts: 1 }];
    transmit.push(event.id);
  } else if (event.type === "ack") {
    next = pending.filter((c) => c.id !== event.id);
  } else {
    for (const c of pending) {
      if (event.now - c.sentAt < config.timeoutMs * 2 ** (c.attempts - 1)) next.push({ ...c });
      else if (c.attempts < config.maxAttempts) {
        next.push({ id: c.id, sentAt: event.now, attempts: c.attempts + 1 });
        transmit.push(c.id);
      } else failed.push(c.id);
    }
  }
  return { pending: next, transmit, failed };
}

export function evaluateAlarm(
  samples: { t: number; value: number }[],
  rule: { direction: "above" | "below"; trigger: number; clear: number; holdMs: number },
) {
  const sign = rule.direction === "above" ? 1 : -1;
  if (rule.holdMs < 0 || sign * rule.clear > sign * rule.trigger) throw new RangeError("bad rule");
  const out: { t: number; active: boolean }[] = [];
  let active = false;
  let start: number | null = null;
  for (const { t, value } of samples) {
    if (!Number.isFinite(value)) continue;
    if (active) {
      if (sign * value < sign * rule.clear) { active = false; out.push({ t, active }); }
    } else if (sign * value >= sign * rule.trigger) {
      start ??= t;
      if (t - start >= rule.holdMs) { active = true; start = null; out.push({ t, active }); }
    } else start = null;
  }
  return out;
}

export function resolveControl(
  events: { t: number; operator: string; action: "claim" | "release" | "input"; priority?: number }[],
  now: number, idleTimeoutMs: number,
) {
  if (!(idleTimeoutMs > 0)) throw new RangeError("bad timeout");
  type Holder = { name: string; priority: number; last: number };
  let holder = null as Holder | null;
  const rejected: number[] = [];
  const expire = (t: number) => { if (holder && t - holder.last >= idleTimeoutMs) holder = null; };
  events.forEach((e, i) => {
    if (e.t > now) return;
    expire(e.t);
    const own = holder?.name === e.operator;
    if (e.action === "claim") {
      if (!holder || own || e.priority! > holder.priority) holder = { name: e.operator, priority: e.priority!, last: e.t };
      else rejected.push(i);
    } else if (!own) rejected.push(i);
    else if (e.action === "release") holder = null;
    else holder!.last = e.t;
  });
  expire(now);
  return { holder: holder?.name ?? null, rejected };
}
