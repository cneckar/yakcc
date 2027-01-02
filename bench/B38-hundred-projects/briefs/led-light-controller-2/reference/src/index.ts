type Color = [number, number, number];
export interface Settings { brightness: number; pattern: number; speed: number; on: boolean }
export interface ButtonState { stable: boolean; candidate: boolean; sinceMs: number }

const elapsedMs = (a: number, b: number) => (b - a) >>> 0;
const isInt = (v: number, min: number, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= min && v <= max;
function need(ok: boolean, what: string): void { if (!ok) throw new RangeError(what); }

export function extractFrames(bytes: readonly number[]) {
  const frames: { command: number; payload: number[] }[] = [];
  let errors = 0;
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 0xaa) { i++; continue; }
    const len = bytes[i + 1];
    if (len !== undefined && len > 16) { errors++; i++; continue; }
    if (len === undefined || i + len + 4 > bytes.length) return { frames, rest: bytes.slice(i), errors };
    const end = i + len + 3;
    let x = 0;
    for (let j = i + 1; j < end; j++) x ^= bytes[j];
    if (x !== bytes[end]) { errors++; i++; continue; }
    frames.push({ command: bytes[i + 2], payload: bytes.slice(i + 3, end) });
    i = end + 1;
  }
  return { frames, rest: [] as number[], errors };
}

export function advanceTimer(lastMs: number, nowMs: number, intervalMs: number, maxSteps: number) {
  need(isInt(intervalMs, 1), "intervalMs");
  need(isInt(maxSteps, 1), "maxSteps");
  const due = Math.floor(elapsedMs(lastMs, nowMs) / intervalMs);
  if (due > maxSteps) return { steps: maxSteps, lastMs: nowMs };
  return { steps: due, lastMs: (lastMs + due * intervalMs) >>> 0 };
}

export function debounce(state: ButtonState, raw: boolean, nowMs: number, settleMs: number) {
  need(isInt(settleMs, 0), "settleMs");
  const next = { ...state };
  if (raw !== next.candidate) { next.candidate = raw; next.sinceMs = nowMs; }
  let edge: "press" | "release" | null = null;
  if (next.candidate !== next.stable && elapsedMs(next.sinceMs, nowMs) >= settleMs) {
    next.stable = next.candidate;
    edge = next.stable ? "press" : "release";
  }
  return { state: next, edge };
}

export function limitPower(pixels: readonly Color[], budgetMa: number) {
  need(isInt(budgetMa, 0), "budgetMa");
  const total = (p: readonly Color[]) => p.reduce((s, c) => s + c[0] + c[1] + c[2], 0);
  const n = pixels.length;
  const sum = total(pixels);
  const fits = n * 255 + 20 * sum <= budgetMa * 255;
  const dim = (v: number) => fits ? v : budgetMa <= n ? 0 : Math.floor((v * (budgetMa - n) * 255) / (20 * sum));
  const out = pixels.map(([r, g, b]): Color => [dim(r), dim(g), dim(b)]);
  return { pixels: out, estimatedMa: Math.ceil((n * 255 + 20 * total(out)) / 255) };
}

export function fadeColor(from: Color, to: Color, startMs: number, durationMs: number, nowMs: number): Color {
  need(isInt(durationMs, 0), "durationMs");
  const t = elapsedMs(startMs, nowMs);
  if (t >= 2 ** 31) return [...from];
  if (t >= durationMs) return [...to];
  const mix = (i: number) => from[i] + Math.trunc(((to[i] - from[i]) * t) / durationMs);
  return [mix(0), mix(1), mix(2)];
}

const sum8 = (b: readonly number[]) => b.slice(0, 6).reduce((s, v) => s + v, 0) % 256;

export function encodeSettings(s: Settings): number[] {
  need(isInt(s.brightness, 0, 255), "brightness");
  need(isInt(s.pattern, 0, 15), "pattern");
  need(isInt(s.speed, 1, 1000), "speed");
  const b = [0x4c, 1, s.brightness, (s.on ? 0x80 : 0) | s.pattern, s.speed & 0xff, s.speed >> 8];
  return [...b, sum8(b)];
}

export function decodeSettings(bytes: readonly number[]): { ok: boolean; settings: Settings } {
  const speed = bytes[4] | (bytes[5] << 8);
  if (bytes.length < 7 || bytes[0] !== 0x4c || bytes[1] !== 1 || bytes[6] !== sum8(bytes) ||
      (bytes[3] & 0x70) !== 0 || speed < 1 || speed > 1000) {
    return { ok: false, settings: { brightness: 128, pattern: 0, speed: 100, on: true } };
  }
  return { ok: true, settings: { brightness: bytes[2], pattern: bytes[3] & 0x0f, speed, on: (bytes[3] & 0x80) !== 0 } };
}
