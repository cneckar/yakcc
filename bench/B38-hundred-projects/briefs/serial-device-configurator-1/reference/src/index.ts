export type RegType = "u16" | "i16" | "u32" | "i32";

const isInt = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
const xor = (bytes: number[]) => bytes.reduce((a, b) => a ^ b, 0);

export function encodeFrame(command: number, payload: number[]): number[] {
  if (!isInt(command, 0, 255) || payload.length > 64 || !payload.every((b) => isInt(b, 0, 255))) {
    throw new RangeError("invalid frame");
  }
  const body = [payload.length, command, ...payload];
  return [0xaa, ...body, xor(body)];
}

export function parseFrames(buffer: number[]) {
  const frames: { command: number; payload: number[] }[] = [];
  let i = 0;
  let discarded = 0;
  while (i < buffer.length) {
    const len = buffer[i + 1];
    if (buffer[i] !== 0xaa || (len !== undefined && len > 64)) {
      i++;
      discarded++;
      continue;
    }
    if (len === undefined || i + len + 4 > buffer.length) break;
    const end = i + len + 3;
    if (xor(buffer.slice(i + 1, end)) !== buffer[end]) {
      i++;
      discarded++;
      continue;
    }
    frames.push({ command: buffer[i + 2]!, payload: buffer.slice(i + 3, end) });
    i = end + 1;
  }
  return { frames, rest: buffer.slice(i), discarded };
}

const width = (t: RegType) => (t.endsWith("32") ? 32 : 16);

export function decodeValue(registers: number[], type: RegType, decimals: number): string {
  const bits = width(type);
  if (registers.length !== bits / 16 || !registers.every((r) => isInt(r, 0, 65535)) || !isInt(decimals, 0, 4)) {
    throw new RangeError("invalid value");
  }
  let raw = registers.reduce((a, r) => a * 65536 + r, 0);
  if (type.startsWith("i") && raw >= 2 ** (bits - 1)) raw -= 2 ** bits;
  const digits = String(Math.abs(raw)).padStart(decimals + 1, "0");
  const body = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
  return raw < 0 ? `-${body}` : body;
}

export function parseSetting(
  text: string,
  spec: { type: RegType; decimals: number; min?: number; max?: number },
): { ok: true; registers: number[] } | { ok: false; error: "format" | "precision" | "range" } {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return { ok: false, error: "format" };
  const frac = m[3] ?? "";
  if (/[^0]/.test(frac.slice(spec.decimals))) return { ok: false, error: "precision" };
  let raw = Number(m[2] + frac.slice(0, spec.decimals).padEnd(spec.decimals, "0"));
  if (m[1] && raw !== 0) raw = -raw;
  const bits = width(spec.type);
  const signed = spec.type.startsWith("i");
  const lo = signed ? -(2 ** (bits - 1)) : 0;
  const hi = signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
  if (raw < Math.max(lo, spec.min ?? lo) || raw > Math.min(hi, spec.max ?? hi)) return { ok: false, error: "range" };
  const u = raw < 0 ? raw + 2 ** bits : raw;
  return { ok: true, registers: bits === 16 ? [u] : [Math.floor(u / 65536), u % 65536] };
}

type Reg = { address: number; value: number };

export function planWrites(current: Reg[], desired: Reg[], maxBlock: number) {
  if (!Number.isInteger(maxBlock) || maxBlock < 1) throw new RangeError("invalid maxBlock");
  const have = new Map(current.map((r) => [r.address, r.value]));
  const want = new Map(desired.map((r) => [r.address, r.value]));
  const blocks: { address: number; values: number[] }[] = [];
  for (const [address, value] of [...want].sort((a, b) => a[0] - b[0])) {
    if (have.get(address) === value) continue;
    const last = blocks.at(-1);
    if (last && last.address + last.values.length === address && last.values.length < maxBlock) last.values.push(value);
    else blocks.push({ address, values: [value] });
  }
  return blocks;
}

type State = { status: "idle" } | { status: "waiting"; command: number; deadline: number; retries: number };
type Event = { type: "send" | "response"; command: number; now: number } | { type: "tick"; now: number };

export function stepRequest(
  state: State,
  event: Event,
  options: { timeoutMs: number; maxRetries: number },
): { state: State; action: "transmit" | "done" | "fail" | "busy" | "ignore" } {
  const deadline = event.now + options.timeoutMs;
  if (state.status === "idle") {
    if (event.type !== "send") return { state, action: "ignore" };
    return { state: { status: "waiting", command: event.command, deadline, retries: 0 }, action: "transmit" };
  }
  if (event.type === "send") return { state, action: "busy" };
  if (event.type === "response") {
    return event.command === state.command ? { state: { status: "idle" }, action: "done" } : { state, action: "ignore" };
  }
  if (event.now < state.deadline) return { state, action: "ignore" };
  if (state.retries < options.maxRetries) {
    return { state: { ...state, deadline, retries: state.retries + 1 }, action: "transmit" };
  }
  return { state: { status: "idle" }, action: "fail" };
}
