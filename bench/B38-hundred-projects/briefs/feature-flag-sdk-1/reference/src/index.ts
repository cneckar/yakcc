export type Value = string | number | boolean;
export interface Context { key: string; attributes?: Record<string, Value> }
export type Operator = "equals" | "contains" | "startsWith" | "endsWith" | "lessThan" | "greaterThan" | "versionAtLeast";
export interface Condition { attribute: string; operator: Operator; values: Value[]; negate?: boolean }
export interface WeightedVariation { variation: string; weight: number }
export type Serve = { variation: string } | { rollout: WeightedVariation[] };
export interface Rule { id: string; conditions: Condition[]; serve: Serve }
export interface Flag {
  key: string; enabled: boolean; variations: Record<string, unknown>;
  offVariation: string; rules: Rule[]; fallthrough: Serve;
}
export interface Evaluation { value: unknown; variation: string; reason: "off" | "rule" | "fallthrough"; ruleId?: string }
export interface Entry { version: number; flag: unknown }
export interface Update extends Entry { key: string }

export function bucketOf(flagKey: string, contextKey: string): number {
  let h = 2166136261;
  for (const b of new TextEncoder().encode(`${flagKey}:${contextKey}`)) h = Math.imul(h ^ b, 16777619) >>> 0;
  return h % 10000;
}

function version(v: Value): number[] | null {
  if (typeof v !== "string" || !/^[0-9]+(\.[0-9]+){0,2}$/.test(v)) return null;
  const p = v.split(".").map(Number);
  return [p[0], p[1] ?? 0, p[2] ?? 0];
}

function test(op: Operator, a: Value, v: Value): boolean {
  if (op === "equals") return a === v;
  if (op === "lessThan" || op === "greaterThan") {
    if (typeof a !== "number" || typeof v !== "number") return false;
    return op === "lessThan" ? a < v : a > v;
  }
  if (op === "versionAtLeast") {
    const x = version(a), y = version(v);
    if (!x || !y) return false;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return true;
  }
  if (typeof a !== "string" || typeof v !== "string") return false;
  return op === "contains" ? a.includes(v) : op === "startsWith" ? a.startsWith(v) : a.endsWith(v);
}

export function matchesCondition(c: Condition, context: Context): boolean {
  const attrs = context.attributes ?? {};
  const a = c.attribute === "key" ? context.key : Object.hasOwn(attrs, c.attribute) ? attrs[c.attribute] : undefined;
  if (a === undefined) return false;
  const m = c.values.some((v) => test(c.operator, a, v));
  return c.negate ? !m : m;
}

export function pickVariation(rollout: WeightedVariation[], bucket: number): string {
  if (!Number.isInteger(bucket) || bucket < 0 || bucket > 9999) throw new RangeError("bucket");
  if (rollout.some((w) => !Number.isInteger(w.weight) || w.weight < 0)) throw new RangeError("weight");
  if (rollout.reduce((s, w) => s + w.weight, 0) !== 10000) throw new RangeError("sum");
  let total = 0;
  return rollout.find((w) => bucket < (total += w.weight))!.variation;
}

export function evaluateFlag(flag: Flag, context: Context): Evaluation {
  const result = (variation: string, reason: Evaluation["reason"], ruleId?: string): Evaluation => {
    if (!Object.hasOwn(flag.variations, variation)) throw new Error(`unknown variation ${variation}`);
    return { value: flag.variations[variation], variation, reason, ...(ruleId === undefined ? {} : { ruleId }) };
  };
  const served = (s: Serve) => "variation" in s ? s.variation : pickVariation(s.rollout, bucketOf(flag.key, context.key));
  if (!flag.enabled) return result(flag.offVariation, "off");
  const rule = flag.rules.find((r) => r.conditions.every((c) => matchesCondition(c, context)));
  return rule ? result(served(rule.serve), "rule", rule.id) : result(served(flag.fallthrough), "fallthrough");
}

export function cacheStatus(fetchedAt: number | null, now: number, ttlMs: number, staleMs: number): "fresh" | "stale" | "expired" {
  if (ttlMs < 0 || staleMs < 0) throw new RangeError("duration");
  if (fetchedAt === null) return "expired";
  const age = Math.max(0, now - fetchedAt);
  return age < ttlMs ? "fresh" : age < ttlMs + staleMs ? "stale" : "expired";
}

export function applyUpdates(store: Record<string, Entry>, updates: Update[]): { store: Record<string, Entry>; changed: string[] } {
  const next = { ...store };
  const touched = new Set<string>();
  for (const { key, version, flag } of updates) {
    if (Object.hasOwn(next, key) && version <= next[key].version) continue;
    next[key] = { version, flag };
    touched.add(key);
  }
  const live = (s: Record<string, Entry>, k: string) => Object.hasOwn(s, k) && s[k].flag !== null;
  return { store: next, changed: [...touched].filter((k) => live(store, k) || live(next, k)).sort() };
}
