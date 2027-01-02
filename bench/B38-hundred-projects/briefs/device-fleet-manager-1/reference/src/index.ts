export type ConfigValue = string | number | boolean | null | ConfigValue[] | { [key: string]: ConfigValue };
export type Config = { [key: string]: ConfigValue };
export type Status = "healthy" | "degraded" | "critical" | "offline" | "unknown";
export type Device = { id: string; serial: string; model: string; tags: string[]; registeredAt: number };
export type Change = { path: string; type: "add" | "remove" | "change"; before?: ConfigValue; after?: ConfigValue };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isObj = (v: unknown): v is Config => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function registerDevice(registry: Device[], input: { serial: string; model: string; tags?: string[] }, now: number) {
  const raw = input.serial.trim();
  if (!/^[A-Za-z0-9-]{6,20}$/.test(raw) || raw.startsWith("-") || raw.endsWith("-")) throw new Error("INVALID_SERIAL");
  const serial = raw.toUpperCase();
  const model = input.model.trim();
  if (!model) throw new Error("INVALID_MODEL");
  const tags = (input.tags ?? []).map((t) => {
    const s = t.trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(s)) throw new Error("INVALID_TAG");
    return s.toLowerCase();
  });
  if (registry.some((d) => d.serial === serial)) throw new Error("DUPLICATE_SERIAL");
  const device: Device = { id: `dev-${serial}`, serial, model, tags: [...new Set(tags)].sort(), registeredAt: now };
  return { registry: [...registry, device], device };
}

function merge(base: Config, next: Config): Config {
  const out: Config = { ...base };
  for (const [k, v] of Object.entries(next)) {
    if (v === null) delete out[k];
    else if (isObj(v)) {
      const prev = own(out, k) ? out[k] : undefined;
      out[k] = merge(isObj(prev) ? prev : {}, v);
    } else out[k] = structuredClone(v);
  }
  return out;
}

export function mergeConfig(layers: Config[]): Config {
  return layers.reduce<Config>(merge, {});
}

function equal(a: ConfigValue, b: ConfigValue): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]!));
  if (isObj(a)) {
    return isObj(b) && Object.keys(a).length === Object.keys(b).length
      && Object.keys(a).every((k) => own(b, k) && equal(a[k]!, b[k]!));
  }
  return a === b;
}

export function diffConfig(current: Config, desired: Config): Change[] {
  const out: Change[] = [];
  const walk = (a: Config, b: Config, prefix: string) => {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const path = prefix + k;
      if (!own(a, k)) out.push({ path, type: "add", after: structuredClone(b[k]!) });
      else if (!own(b, k)) out.push({ path, type: "remove", before: structuredClone(a[k]!) });
      else {
        const x = a[k]!, y = b[k]!;
        if (isObj(x) && isObj(y)) walk(x, y, `${path}.`);
        else if (!equal(x, y)) out.push({ path, type: "change", before: structuredClone(x), after: structuredClone(y) });
      }
    }
  };
  walk(current, desired, "");
  return out.sort((x, y) => cmp(x.path, y.path));
}

export function renderTemplate(template: string, vars: Config): string {
  const missing = new Set<string>();
  const result = template.replace(
    /\{\{ *([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*) *(?:\|([^{}]*))?\}\}/g,
    (_m, name: string, fallback: string | undefined) => {
      let v: unknown = vars;
      for (const part of name.split(".")) v = isObj(v) && own(v, part) ? v[part] : undefined;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
      if (fallback !== undefined) return fallback.replace(/^ +| +$/g, "");
      missing.add(name);
      return "";
    },
  );
  if (missing.size) throw new Error(`MISSING_VARIABLE: ${[...missing].join(", ")}`);
  return result;
}

export function evaluateHealth(
  report: { lastSeen: number | null; cpuPercent?: number; memoryPercent?: number; temperatureC?: number },
  now: number,
  options: { staleAfterMs?: number; offlineAfterMs?: number } = {},
): { status: Status; reasons: string[] } {
  if (report.lastSeen === null) return { status: "unknown", reasons: [] };
  const age = Math.max(0, now - report.lastSeen);
  if (age > (options.offlineAfterMs ?? 300000)) return { status: "offline", reasons: ["offline"] };
  const reasons: string[] = [];
  let critical = false;
  if (age > (options.staleAfterMs ?? 60000)) reasons.push("stale");
  const check = (name: string, v: number | undefined, warn: number, crit: number) => {
    if (v === undefined || v < warn) return;
    reasons.push(name);
    if (v >= crit) critical = true;
  };
  check("cpu", report.cpuPercent, 80, 95);
  check("memory", report.memoryPercent, 85, 95);
  check("temperature", report.temperatureC, 70, 85);
  return { status: critical ? "critical" : reasons.length ? "degraded" : "healthy", reasons };
}

export function summarizeFleet(devices: { id: string; status: Status }[]) {
  const counts: Record<Status, number> = { healthy: 0, degraded: 0, critical: 0, offline: 0, unknown: 0 };
  for (const d of devices) counts[d.status]++;
  const known = devices.length - counts.unknown;
  const up = counts.healthy + counts.degraded + counts.critical;
  const attention = (["critical", "offline", "degraded"] as const).flatMap((s) =>
    devices.filter((d) => d.status === s).map((d) => d.id).sort());
  return { total: devices.length, counts, availability: known ? Math.round((up * 1000) / known) / 10 : null, attention };
}

function parseVersion(v: string): bigint[] {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)) throw new Error("INVALID_VERSION");
  return v.split(".").map((p) => BigInt(p));
}

function compareVersions(a: bigint[], b: bigint[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

export function planRollout(
  devices: { id: string; version: string; status: Status }[],
  options: { targetVersion: string; canaryCount: number; batchSize: number },
) {
  const { targetVersion, canaryCount, batchSize } = options;
  if (!Number.isInteger(canaryCount) || canaryCount < 0 || !Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("INVALID_OPTIONS");
  }
  const target = parseVersion(targetVersion);
  const parsed = devices.map((d) => ({ ...d, v: parseVersion(d.version) }));
  const skipped: { id: string; reason: "up-to-date" | "unavailable" | "unhealthy" }[] = [];
  const eligible: typeof parsed = [];
  for (const d of parsed) {
    if (compareVersions(d.v, target) >= 0) skipped.push({ id: d.id, reason: "up-to-date" });
    else if (d.status === "offline" || d.status === "unknown") skipped.push({ id: d.id, reason: "unavailable" });
    else if (d.status === "critical") skipped.push({ id: d.id, reason: "unhealthy" });
    else eligible.push(d);
  }
  eligible.sort((a, b) =>
    Number(a.status === "degraded") - Number(b.status === "degraded") || compareVersions(a.v, b.v) || cmp(a.id, b.id));
  const ids = eligible.map((d) => d.id);
  const waves: string[][] = [];
  if (canaryCount > 0 && ids.length) waves.push(ids.slice(0, canaryCount));
  for (let i = canaryCount; i < ids.length; i += batchSize) waves.push(ids.slice(i, i + batchSize));
  return { waves, skipped: skipped.sort((a, b) => cmp(a.id, b.id)) };
}
