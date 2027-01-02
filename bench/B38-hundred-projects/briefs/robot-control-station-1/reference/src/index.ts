export type Command =
  | { type: "move"; linear: number; angular: number }
  | { type: "stop" }
  | { type: "estop" };
export type Level = "normal" | "low" | "critical";
export type ParseResult =
  | { ok: true; telemetry: { seq: number; battery: number; heading: number; speed: number } }
  | { ok: false; error: "format" | "checksum" | "value" };
export interface Pending { seq: number; sentAtMs: number; attempts: number }

const zero = (n: number) => (n === 0 ? 0 : n);

export function mapJoystick(x: number, y: number, o: { deadzone: number; maxLinear: number; maxAngular: number }) {
  if (!(o.deadzone >= 0 && o.deadzone < 1)) throw new RangeError("deadzone");
  for (const m of [o.maxLinear, o.maxAngular]) if (!Number.isFinite(m) || m < 0) throw new RangeError("max");
  const axis = (v: number) => {
    if (!Number.isFinite(v)) return 0;
    const c = Math.max(-1, Math.min(1, v));
    return Math.abs(c) <= o.deadzone ? 0 : (Math.sign(c) * (Math.abs(c) - o.deadzone)) / (1 - o.deadzone);
  };
  const round = (n: number) => zero(Math.round(n * 1000) / 1000);
  return { linear: round(axis(y) * o.maxLinear), angular: round(-axis(x) * o.maxAngular) };
}

function checksum(body: string): string {
  let c = 0;
  for (let i = 0; i < body.length; i++) c ^= body.charCodeAt(i);
  return c.toString(16).toUpperCase().padStart(2, "0");
}

export function encodeCommand(seq: number, command: Command): string {
  if (!Number.isInteger(seq) || seq < 0 || seq > 65535) throw new RangeError("seq");
  let body = `CMD,${zero(seq)},${command.type.toUpperCase()}`;
  if (command.type === "move") {
    for (const v of [command.linear, command.angular]) {
      if (!Number.isFinite(v)) throw new RangeError("value");
      const s = v.toFixed(3);
      body += "," + (s === "-0.000" ? "0.000" : s);
    }
  }
  return `$${body}*${checksum(body)}`;
}

export function parseTelemetry(line: string): ParseResult {
  const m = /^\$([^$*]*)\*([0-9A-Fa-f]{2})$/.exec(line.replace(/[\r\n]+$/, ""));
  if (!m) return { ok: false, error: "format" };
  const body = m[1]!;
  if (checksum(body) !== m[2]!.toUpperCase()) return { ok: false, error: "checksum" };
  const f = body.split(",");
  if (f.length !== 5 || f[0] !== "TEL") return { ok: false, error: "format" };
  const num = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) ? zero(Number(s)) : NaN);
  const seq = /^\d+$/.test(f[1]!) ? Number(f[1]) : NaN;
  const battery = num(f[2]!), heading = num(f[3]!), speed = num(f[4]!);
  if (!(seq <= 65535 && battery >= 0 && battery <= 100 && heading >= 0 && heading < 360) || Number.isNaN(speed))
    return { ok: false, error: "value" };
  return { ok: true, telemetry: { seq, battery, heading, speed } };
}

export function linkStatus(last: number | null, now: number, t: { staleAfterMs: number; lostAfterMs: number }) {
  if (!(t.staleAfterMs > 0 && t.lostAfterMs > t.staleAfterMs)) throw new RangeError("thresholds");
  if (last === null) return "never";
  const age = Math.max(0, now - last);
  return age >= t.lostAfterMs ? "lost" : age >= t.staleAfterMs ? "stale" : "ok";
}

export function batteryAlarm(previous: Level, percent: number, c: { low: number; critical: number; hysteresis: number }): Level {
  if (!Number.isFinite(percent)) return previous;
  if (percent <= c.critical) return "critical";
  if (previous === "critical" && percent <= c.critical + c.hysteresis) return "critical";
  if (previous === "normal") return percent <= c.low ? "low" : "normal";
  return percent > c.low + c.hysteresis ? "normal" : "low";
}

export function headingError(current: number, target: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(target)) throw new RangeError("heading");
  let d = (target - current) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return zero(d);
}

export function checkPending(pending: Pending[], acked: number[], now: number, o: { timeoutMs: number; maxAttempts: number }) {
  const out: { pending: Pending[]; resend: number[]; failed: number[] } = { pending: [], resend: [], failed: [] };
  for (const p of pending) {
    if (acked.includes(p.seq)) continue;
    if (now - p.sentAtMs < o.timeoutMs) out.pending.push({ ...p });
    else if (p.attempts < o.maxAttempts) {
      out.resend.push(p.seq);
      out.pending.push({ seq: p.seq, sentAtMs: now, attempts: p.attempts + 1 });
    } else out.failed.push(p.seq);
  }
  return out;
}
