export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface Chunk { index: number; offset: number; data: Uint8Array; crc32: number }

const isCount = (n: number) => Number.isInteger(n) && n >= 0;

export function splitImage(image: Uint8Array, chunkSize: number): Chunk[] {
  if (!isCount(chunkSize) || chunkSize === 0) throw new RangeError("chunkSize");
  const out: Chunk[] = [];
  for (let offset = 0; offset < image.length; offset += chunkSize) {
    const data = new Uint8Array(image.subarray(offset, offset + chunkSize));
    out.push({ index: out.length, offset, data, crc32: crc32(data) });
  }
  return out;
}

function parseVersion(v: string): number[] {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-rc(\d+))?$/.exec(v);
  if (!m) throw new Error(`invalid version: ${v}`);
  return [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]];
}

export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export interface Device { model: string; hardwareRevision: number; version: string; batteryPercent: number }
export interface Manifest { models: string[]; minHardwareRevision: number; version: string; minBatteryPercent: number; allowDowngrade: boolean }

export function checkEligibility(device: Device, manifest: Manifest) {
  const order = compareVersions(manifest.version, device.version);
  const reasons: string[] = [];
  if (!manifest.models.includes(device.model)) reasons.push("model");
  if (device.hardwareRevision < manifest.minHardwareRevision) reasons.push("hardware");
  if (device.batteryPercent < manifest.minBatteryPercent) reasons.push("battery");
  if (order === 0) reasons.push("same-version");
  if (order < 0 && !manifest.allowDowngrade) reasons.push("downgrade");
  return { eligible: reasons.length === 0, reasons };
}

export interface ChunkSum { index: number; crc32: number }

export function chunksToSend(expected: ChunkSum[], reported: ChunkSum[]): number[] {
  const have = new Map(reported.map((r) => [r.index, r.crc32]));
  return expected.filter((c) => have.get(c.index) !== c.crc32).map((c) => c.index).sort((a, b) => a - b);
}

export function retryDelay(attempt: number, options: { baseMs: number; maxMs: number; jitter: number }, random: number): number {
  const { baseMs, maxMs, jitter } = options;
  if (!Number.isInteger(attempt) || attempt < 1 || !(baseMs >= 0) || !(maxMs >= baseMs) ||
      !(jitter >= 0 && jitter <= 1) || !(random >= 0 && random < 1)) throw new RangeError("retryDelay");
  const raw = baseMs === 0 ? 0 : Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.round(raw * (1 - jitter * random));
}

export interface TransferState {
  phase: "sending" | "verifying" | "done" | "failed";
  totalChunks: number;
  pending: number[];
  retries: number;
  verifyFailures: number;
  maxRetries: number;
  maxVerifyAttempts: number;
  failure: "retries-exhausted" | "verify-failed" | null;
}

export type TransferEvent =
  | { type: "ack"; index: number }
  | { type: "nack"; index: number }
  | { type: "timeout" }
  | { type: "verify-ok" }
  | { type: "verify-fail"; badChunks: number[] };

function normalise(indices: number[], total: number): number[] {
  if (indices.some((i) => !isCount(i) || i >= total)) throw new RangeError("chunk index");
  return [...new Set(indices)].sort((a, b) => a - b);
}

export function createTransfer(totalChunks: number, pending: number[], options: { maxRetries: number; maxVerifyAttempts: number }): TransferState {
  const { maxRetries, maxVerifyAttempts } = options;
  if (!isCount(totalChunks) || !isCount(maxRetries) || !isCount(maxVerifyAttempts) || maxVerifyAttempts === 0) throw new RangeError("createTransfer");
  const list = normalise(pending, totalChunks);
  return { phase: list.length ? "sending" : "verifying", totalChunks, pending: list, retries: 0, verifyFailures: 0, maxRetries, maxVerifyAttempts, failure: null };
}

export function transferStep(state: TransferState, event: TransferEvent): TransferState {
  const s: TransferState = { ...state, pending: [...state.pending] };
  if (s.phase === "done" || s.phase === "failed") return s;
  const retry = () => {
    s.retries++;
    if (s.retries > s.maxRetries) { s.phase = "failed"; s.failure = "retries-exhausted"; }
    return s;
  };
  if (event.type === "timeout") return retry();
  if (s.phase === "sending") {
    if (event.type === "nack" && event.index === s.pending[0]) return retry();
    if (event.type === "ack" && event.index === s.pending[0]) {
      s.pending.shift();
      s.retries = 0;
      if (!s.pending.length) s.phase = "verifying";
    }
    return s;
  }
  if (event.type === "verify-ok") { s.phase = "done"; s.retries = 0; }
  if (event.type === "verify-fail") {
    const bad = normalise(event.badChunks, s.totalChunks);
    s.verifyFailures++;
    s.retries = 0;
    if (s.verifyFailures >= s.maxVerifyAttempts) { s.phase = "failed"; s.failure = "verify-failed"; return s; }
    s.pending = bad.length ? bad : Array.from({ length: s.totalChunks }, (_, i) => i);
    if (s.pending.length) s.phase = "sending";
  }
  return s;
}
