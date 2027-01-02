export type Release = { version: string; minFrom: string; blocked?: boolean };
export type Slot = { version: string; valid: boolean; confirmed: boolean; attempts: number; bad: boolean };
export type Device = { hardwareId: number; version: string; batteryPercent: number; externalPower: boolean; freeBytes: number; rolloutBucket: number };
export type Offer = { version: string; hardwareIds: number[]; minBatteryPercent: number; sizeBytes: number; rolloutPercent: number; mandatory: boolean };

const isInt = (n: number, min: number) => Number.isInteger(n) && n >= min;

function parse(v: string): number[] {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v)) throw new RangeError(`bad version ${v}`);
  return v.split(".").map(Number);
}

function cmp(a: string, b: string): number {
  const x = parse(a), y = parse(b);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}

export function parseImageHeader(bytes: Uint8Array) {
  const fail = (error: string) => ({ ok: false as const, error });
  if (bytes.length < 16) return fail("too-short");
  if ([70, 87, 73, 77].some((b, i) => bytes[i] !== b)) return fail("bad-magic");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sum = bytes.subarray(0, 14).reduce((s, b) => s + b, 0) % 65536;
  if (view.getUint16(14, true) !== sum) return fail("bad-checksum");
  if (bytes[4] !== 1) return fail("unsupported-header");
  const payloadLength = view.getUint32(10, true);
  if (payloadLength === 0) return fail("empty-payload");
  if (payloadLength !== bytes.length - 16) return fail("length-mismatch");
  const version = `${bytes[6]}.${bytes[7]}.${view.getUint16(8, true)}`;
  return { ok: true as const, hardwareId: bytes[5]!, version, payloadLength };
}

export function planUpgradePath(current: string, target: string, releases: Release[]): string[] | null {
  parse(current);
  parse(target);
  for (const r of releases) {
    parse(r.version);
    parse(r.minFrom);
  }
  if (cmp(current, target) === 0) return [];
  const sorted = releases.filter((r) => !r.blocked).sort((a, b) => cmp(b.version, a.version));
  // breadth-first, newest first: the first path found is the preferred one
  const queue: [string, string[]][] = [[current, []]];
  const seen = new Set<string>();
  for (const [v, path] of queue) {
    for (const r of sorted) {
      if (seen.has(r.version) || cmp(r.version, v) <= 0 || cmp(v, r.minFrom) < 0) continue;
      const next = [...path, r.version];
      if (cmp(r.version, target) === 0) return next;
      seen.add(r.version);
      queue.push([r.version, next]);
    }
  }
  return null;
}

export function planFlashWrites(current: Uint8Array, next: Uint8Array, sectorSize: number) {
  if (!isInt(sectorSize, 1) || current.length % sectorSize !== 0 || next.length > current.length) {
    throw new RangeError("bad flash layout");
  }
  const erase: number[] = [], write: number[] = [];
  for (let s = 0; s * sectorSize < next.length; s++) {
    let same = true, clearOnly = true, blank = true;
    for (let i = s * sectorSize; i < (s + 1) * sectorSize; i++) {
      const want = i < next.length ? next[i]! : 0xff;
      const have = current[i]!;
      if (want !== have) same = false;
      if ((have & want) !== want) clearOnly = false;
      if (want !== 0xff) blank = false;
    }
    if (same) continue;
    if (!clearOnly) {
      erase.push(s);
      if (blank) continue;
    }
    write.push(s);
  }
  return { erase, write, bytesToWrite: write.length * sectorSize };
}

export function chooseBootSlot(slots: { a: Slot; b: Slot }, maxAttempts: number) {
  if (!isInt(maxAttempts, 1)) throw new RangeError("bad maxAttempts");
  const out = { a: { ...slots.a }, b: { ...slots.b } };
  parse(out.a.version);
  parse(out.b.version);
  const ready: ("a" | "b")[] = [];
  for (const k of ["a", "b"] as const) {
    const s = out[k];
    if (s.valid && !s.confirmed && s.attempts >= maxAttempts) s.bad = true;
    if (s.valid && !s.bad) ready.push(k);
  }
  ready.sort((x, y) => cmp(out[y].version, out[x].version) || Number(out[y].confirmed) - Number(out[x].confirmed));
  const boot = ready[0] ?? null;
  if (boot && !out[boot].confirmed) out[boot].attempts++;
  return { boot, slots: out };
}

export function resumeRequests(total: number, received: [number, number][], maxLength: number): [number, number][] {
  if (!isInt(total, 0) || !isInt(maxLength, 1)) throw new RangeError("bad size");
  for (const [s, e] of received) {
    if (!isInt(s, 0) || !isInt(e, s) || e > total) throw new RangeError("bad range");
  }
  const sorted = received.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  let pos = 0;
  for (const [s, e] of [...sorted, [total, total] as [number, number]]) {
    for (let p = pos; p < s; p += maxLength) out.push([p, Math.min(p + maxLength, s)]);
    pos = Math.max(pos, e);
  }
  return out;
}

export function checkEligibility(device: Device, release: Offer): string[] {
  const newer = cmp(release.version, device.version) > 0;
  const bucket = device.rolloutBucket, pct = release.rolloutPercent;
  if (!isInt(bucket, 0) || bucket > 99 || !isInt(pct, 0) || pct > 100) throw new RangeError("bad rollout");
  const out: string[] = [];
  if (!release.hardwareIds.includes(device.hardwareId)) out.push("wrong-hardware");
  if (!newer) out.push("not-newer");
  if (device.batteryPercent < release.minBatteryPercent && !device.externalPower) out.push("low-battery");
  if (device.freeBytes < release.sizeBytes) out.push("insufficient-space");
  if (bucket >= pct && !release.mandatory) out.push("not-in-rollout");
  return out;
}
