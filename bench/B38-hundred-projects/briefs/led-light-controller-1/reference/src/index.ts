export type Color = { r: number; g: number; b: number };
export type Pattern = "solid" | "blink" | "chase" | "breathe" | "rainbow";
export type State = { on: boolean; brightness: number; color: Color; pattern: Pattern; periodMs: number };
export type Command =
  | { type: "on" }
  | { type: "off" }
  | { type: "brightness"; value: number }
  | { type: "color"; color: Color }
  | { type: "pattern"; pattern: Pattern; periodMs?: number };
export type Serial = { pending: string; discarding: boolean };
export type ParseResult =
  | { ok: true; command: Command }
  | { ok: false; error: "empty" | "unknown-command" | "bad-arguments" };

const PATTERNS: readonly string[] = ["solid", "blink", "chase", "breathe", "rainbow"];

export function feedSerial(serial: Serial, chunk: string): { serial: Serial; lines: string[] } {
  let { pending, discarding } = serial;
  const lines: string[] = [];
  for (const ch of chunk) {
    if (ch === "\n" || ch === "\r") {
      if (pending) lines.push(pending);
      pending = "";
      discarding = false;
    } else if (!discarding) {
      pending += ch;
      if (pending.length > 64) {
        pending = "";
        discarding = true;
      }
    }
  }
  return { serial: { pending, discarding }, lines };
}

function int(word: string | undefined, min: number, max: number): number | null {
  if (word === undefined || !/^[0-9]+$/.test(word)) return null;
  const n = Number(word);
  return n >= min && n <= max ? n : null;
}

export function parseCommand(line: string): ParseResult {
  const words = line.split(/[ \t]+/).filter(Boolean);
  if (words.length === 0) return { ok: false, error: "empty" };
  const [head, ...args] = words;
  const bad: ParseResult = { ok: false, error: "bad-arguments" };
  const ok = (command: Command): ParseResult => ({ ok: true, command });
  switch (head.toUpperCase()) {
    case "ON":
      return args.length ? bad : ok({ type: "on" });
    case "OFF":
      return args.length ? bad : ok({ type: "off" });
    case "BRIGHT": {
      const value = int(args[0], 0, 255);
      return args.length === 1 && value !== null ? ok({ type: "brightness", value }) : bad;
    }
    case "COLOR": {
      if (args.length === 1) {
        const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(args[0]);
        if (!m) return bad;
        const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
        return ok({ type: "color", color: { r, g, b } });
      }
      const [r, g, b] = args.map((a) => int(a, 0, 255));
      if (args.length !== 3 || r === null || g === null || b === null) return bad;
      return ok({ type: "color", color: { r, g, b } });
    }
    case "PATTERN": {
      if (args.length < 1 || args.length > 2) return bad;
      const name = args[0].toLowerCase();
      if (!PATTERNS.includes(name)) return bad;
      const pattern = name as Pattern;
      if (args.length === 1) return ok({ type: "pattern", pattern });
      const periodMs = int(args[1], 50, 60000);
      return periodMs === null ? bad : ok({ type: "pattern", pattern, periodMs });
    }
    default:
      return { ok: false, error: "unknown-command" };
  }
}

export function applyCommand(state: State, command: Command): State {
  switch (command.type) {
    case "on":
      return { ...state, on: true };
    case "off":
      return { ...state, on: false };
    case "brightness":
      return { ...state, brightness: command.value };
    case "color":
      return { ...state, color: { ...command.color } };
    case "pattern":
      return { ...state, pattern: command.pattern, periodMs: command.periodMs ?? state.periodMs };
  }
}

export function hsvToRgb(h: number, s: number, v: number): Color {
  if (!Number.isFinite(h) || !(s >= 0 && s <= 100) || !(v >= 0 && v <= 100)) {
    throw new RangeError("invalid HSV");
  }
  const hue = ((h % 360) + 360) % 360;
  const channel = (n: number) => {
    const k = (n + hue / 60) % 6;
    const f = Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round((v * 255 * (100 - s * f)) / 10000 + 1e-9);
  };
  return { r: channel(5), g: channel(3), b: channel(1) };
}

const black = (): Color => ({ r: 0, g: 0, b: 0 });
const map = (c: Color, f: (x: number) => number): Color => ({ r: f(c.r), g: f(c.g), b: f(c.b) });

export function renderFrame(state: State, count: number, timeMs: number): Color[] {
  for (const n of [count, timeMs]) {
    if (!Number.isInteger(n) || n < 0) throw new RangeError("expected a non-negative integer");
  }
  const { on, color, pattern, periodMs, brightness } = state;
  const phase = timeMs % periodMs;
  const pixel = (i: number): Color => {
    if (!on) return black();
    switch (pattern) {
      case "solid":
        return color;
      case "blink":
        return phase * 2 < periodMs ? color : black();
      case "chase":
        return i === Math.floor((phase * count) / periodMs) ? color : black();
      case "breathe": {
        const up = 2 * Math.min(phase, periodMs - phase);
        return map(color, (x) => Math.round((x * up) / periodMs));
      }
      case "rainbow":
        return hsvToRgb((phase * 360) / periodMs + (i * 360) / count, 100, 100);
    }
  };
  return Array.from({ length: count }, (_, i) => map(pixel(i), (x) => Math.round((x * brightness) / 255)));
}

export function limitPower(pixels: Color[], maxMilliamps: number): Color[] {
  if (!Number.isFinite(maxMilliamps) || maxMilliamps < 0) throw new RangeError("invalid budget");
  const sum = pixels.reduce((t, p) => t + p.r + p.g + p.b, 0);
  const over = sum * 20 > maxMilliamps * 255;
  return pixels.map((p) => map(p, (x) => (over ? Math.floor((x * maxMilliamps * 255) / (sum * 20)) : x)));
}
