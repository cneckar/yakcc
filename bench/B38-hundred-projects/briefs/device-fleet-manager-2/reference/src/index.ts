export type ConfigValue = null | boolean | number | string | ConfigValue[] | ConfigObject;
export type ConfigObject = { [key: string]: ConfigValue };
export type Change =
  | { path: string; op: "add"; after: ConfigValue }
  | { path: string; op: "remove"; before: ConfigValue }
  | { path: string; op: "change"; before: ConfigValue; after: ConfigValue };
export type MaintenanceWindow = { days: number[]; start: string; end: string; utcOffsetMinutes: number };
export type Sample = { at: number; value: number };
export type AlertRule = { threshold: number; clearBelow: number; raiseAfter: number; clearAfter: number };
export type AlertResult = { state: "ok" | "alerting"; events: { type: "raised" | "cleared"; at: number }[] };

const NUM = "(0|[1-9]\\d*)";
const VERSION = new RegExp(`^v?${NUM}\\.${NUM}\\.${NUM}(?:-([0-9A-Za-z.-]+))?$`);
const isNum = (s: string) => /^\d+$/.test(s);
const cmp = <T>(a: T, b: T): -1 | 0 | 1 => (a < b ? -1 : a > b ? 1 : 0);

function parseVersion(s: string) {
  const m = VERSION.exec(s);
  if (!m) throw new Error("bad version");
  const pre = m[4] === undefined ? [] : m[4].split(".");
  if (pre.some((p) => p === "" || (isNum(p) && p.length > 1 && p[0] === "0"))) throw new Error("bad version");
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre };
}

export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return cmp(x.nums[i], y.nums[i]);
  if (!x.pre.length || !y.pre.length) return cmp(y.pre.length ? 1 : 0, x.pre.length ? 1 : 0);
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === q) continue;
    if (isNum(p) && isNum(q)) return cmp(BigInt(p), BigInt(q));
    if (isNum(p) !== isNum(q)) return isNum(p) ? -1 : 1;
    return cmp(p, q);
  }
  return cmp(x.pre.length, y.pre.length);
}

export function matchesSelector(labels: Record<string, string>, selector: string): boolean {
  if (selector.trim() === "") return true;
  const has = (k: string) => Object.hasOwn(labels, k);
  const results = selector.split(",").map((raw) => {
    const r = raw.trim();
    const pair = /^([\w./-]+)\s*(!?=)\s*([\w.-]+)$/.exec(r);
    if (pair) {
      const [, k, op, v] = pair;
      const eq = has(k) && labels[k] === v;
      return op === "=" ? eq : !eq;
    }
    const bare = /^(!?)\s*([\w./-]+)$/.exec(r);
    if (!bare) throw new Error("bad requirement");
    return bare[1] ? !has(bare[2]) : has(bare[2]);
  });
  return results.every(Boolean);
}

export function planRollout(deviceIds: string[], percentages: number[]): string[][] {
  let prev = 0;
  for (const p of percentages) {
    if (!Number.isInteger(p) || p <= prev || p > 100) throw new Error("bad percentages");
    prev = p;
  }
  if (prev !== 100) throw new Error("bad percentages");
  const ids = [...new Set(deviceIds)];
  let done = 0;
  return percentages.map((p) => {
    const upto = Math.ceil((ids.length * p) / 100);
    const batch = ids.slice(done, upto);
    done = upto;
    return batch;
  });
}

const isObj = (v: ConfigValue): v is ConfigObject => typeof v === "object" && v !== null && !Array.isArray(v);

function equal(a: ConfigValue, b: ConfigValue): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (isObj(a)) {
    return isObj(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return a === b;
}

export function diffConfig(current: ConfigObject, desired: ConfigObject): Change[] {
  const out: Change[] = [];
  const walk = (a: ConfigObject, b: ConfigObject, prefix: string) => {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const path = prefix + k;
      if (!Object.hasOwn(a, k)) out.push({ path, op: "add", after: b[k] });
      else if (!Object.hasOwn(b, k)) out.push({ path, op: "remove", before: a[k] });
      else {
        const x = a[k], y = b[k];
        if (isObj(x) && isObj(y)) walk(x, y, path + ".");
        else if (!equal(x, y)) out.push({ path, op: "change", before: x, after: y });
      }
    }
  };
  walk(current, desired, "");
  return out.sort((a, b) => cmp(a.path, b.path));
}

function minutes(t: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  if (!m) throw new Error("bad time");
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isInMaintenanceWindow(epochMs: number, window: MaintenanceWindow): boolean {
  const start = minutes(window.start), end = minutes(window.end), off = window.utcOffsetMinutes;
  if (!Number.isInteger(off) || off < -720 || off > 840) throw new Error("bad offset");
  if (window.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error("bad day");
  const DAY = 86_400_000, WEEK = 7 * DAY;
  const length = (((end - start + 1440) % 1440) || 1440) * 60_000;
  const local = epochMs + off * 60_000 + 4 * DAY; // week position, 0 = Sunday 00:00
  return window.days.some((d) => {
    const since = (((local - d * DAY - start * 60_000) % WEEK) + WEEK) % WEEK;
    return since < length;
  });
}

export function evaluateAlert(samples: Sample[], rule: AlertRule): AlertResult {
  const { threshold, clearBelow, raiseAfter, clearAfter } = rule;
  if (clearBelow > threshold || [raiseAfter, clearAfter].some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error("bad rule");
  }
  const result: AlertResult = { state: "ok", events: [] };
  let count = 0;
  for (const s of [...samples].sort((a, b) => a.at - b.at)) {
    const ok = result.state === "ok";
    const hit = ok ? s.value >= threshold : s.value < clearBelow;
    count = hit ? count + 1 : 0;
    if (count === (ok ? raiseAfter : clearAfter)) {
      result.state = ok ? "alerting" : "ok";
      result.events.push({ type: ok ? "raised" : "cleared", at: s.at });
      count = 0;
    }
  }
  return result;
}
