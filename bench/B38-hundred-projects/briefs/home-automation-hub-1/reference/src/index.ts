export type Value = string | number | boolean;
export type States = Record<string, Record<string, Value>>;
export type Change = { deviceId: string; attribute: string; from: Value | null; to: Value | null };
export type Update = { deviceId: string; attributes: Record<string, Value | null> };
export type Condition =
  | { type: "compare"; deviceId: string; attribute: string; op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; value: Value }
  | { type: "all"; conditions: Condition[] }
  | { type: "any"; conditions: Condition[] }
  | { type: "not"; condition: Condition }
  | { type: "timeWindow"; start: string; end: string };
export type Trigger = { deviceId: string; attribute: string; from?: Value; to?: Value; above?: number; below?: number };
export type Capability = { type: "boolean" | "number" | "enum"; readOnly?: boolean; min?: number; max?: number; step?: number; values?: string[] };
export type Command = { deviceId: string; attribute: string; value: Value };
export type Proposed = Command & { priority: number; ruleId: string };
export type Rule = { id: string; enabled?: boolean; priority?: number; trigger: Trigger; condition?: Condition; cooldownMs?: number; actions: Command[] };

export function applyUpdate(states: States, update: Update) {
  const device = { ...(states[update.deviceId] ?? {}) };
  const changes: Change[] = [];
  for (const attribute of Object.keys(update.attributes).sort()) {
    const from = device[attribute] ?? null;
    const to = update.attributes[attribute];
    if (from === to) continue;
    if (to === null) delete device[attribute];
    else device[attribute] = to;
    changes.push({ deviceId: update.deviceId, attribute, from, to });
  }
  return { states: { ...states, [update.deviceId]: device } as States, changes };
}

function parseTime(s: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new RangeError(`invalid time ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function evaluateCondition(c: Condition, states: States, minuteOfDay: number): boolean {
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay > 1439) throw new RangeError("minuteOfDay");
  const ev = (x: Condition) => evaluateCondition(x, states, minuteOfDay);
  switch (c.type) {
    case "all": return c.conditions.every(ev);
    case "any": return c.conditions.some(ev);
    case "not": return !ev(c.condition);
    case "timeWindow": {
      const s = parseTime(c.start), e = parseTime(c.end), m = minuteOfDay;
      if (s === e) return true;
      return s < e ? m >= s && m < e : m >= s || m < e;
    }
    case "compare": {
      const v = states[c.deviceId]?.[c.attribute];
      if (v === undefined) return false;
      if (c.op === "eq") return v === c.value;
      if (c.op === "neq") return v !== c.value;
      if (typeof v !== "number" || typeof c.value !== "number") return false;
      return c.op === "gt" ? v > c.value : c.op === "gte" ? v >= c.value : c.op === "lt" ? v < c.value : v <= c.value;
    }
  }
}

export function matchesTrigger(t: Trigger, c: Change): boolean {
  if (t.deviceId !== c.deviceId || t.attribute !== c.attribute) return false;
  if (t.from !== undefined && c.from !== t.from) return false;
  if (t.to !== undefined && c.to !== t.to) return false;
  if (t.above !== undefined && !(typeof c.to === "number" && c.to > t.above && !(typeof c.from === "number" && c.from > t.above))) return false;
  if (t.below !== undefined && !(typeof c.to === "number" && c.to < t.below && !(typeof c.from === "number" && c.from < t.below))) return false;
  return true;
}

export function nextRunTime(schedule: { time: string; days?: number[] }, afterMs: number): number {
  const minutes = parseTime(schedule.time);
  const days = schedule.days ?? [0, 1, 2, 3, 4, 5, 6];
  if (days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new RangeError("days");
  const DAY = 86400000;
  for (let day = Math.floor(afterMs / DAY); ; day++) {
    const at = day * DAY + minutes * 60000;
    if (at > afterMs && days.includes(new Date(at).getUTCDay())) return at;
  }
}

export function validateCommand(capabilities: Record<string, Capability>, command: Command) {
  const fail = (error: "unknown_attribute" | "read_only" | "wrong_type" | "not_allowed" | "out_of_range") => ({ ok: false as const, error });
  if (!Object.hasOwn(capabilities, command.attribute)) return fail("unknown_attribute");
  const cap = capabilities[command.attribute];
  if (cap.readOnly) return fail("read_only");
  let value = command.value;
  if (typeof value !== (cap.type === "enum" ? "string" : cap.type)) return fail("wrong_type");
  if (cap.type === "enum" && !(cap.values ?? []).includes(value as string)) return fail("not_allowed");
  if (typeof value === "number") {
    const { min, max, step } = cap;
    if ((min !== undefined && value < min) || (max !== undefined && value > max)) return fail("out_of_range");
    if (step !== undefined) {
      const base = min ?? 0;
      let snapped = base + Math.floor((value - base) / step + 0.5 + 1e-9) * step;
      if (max !== undefined && snapped > max + 1e-9) snapped -= step;
      value = Math.round(snapped * 1e6) / 1e6;
    }
  }
  return { ok: true as const, command: { deviceId: command.deviceId, attribute: command.attribute, value } };
}

export function resolveCommands(commands: Proposed[], states: States): Proposed[] {
  const winners = new Map<string, Proposed>();
  for (const c of commands) {
    const key = JSON.stringify([c.deviceId, c.attribute]);
    const cur = winners.get(key);
    if (!cur || c.priority >= cur.priority) winners.set(key, c);
  }
  return [...winners.values()].filter((c) => states[c.deviceId]?.[c.attribute] !== c.value).map((c) => ({ ...c }));
}

export function runRules(rules: Rule[], states: States, update: Update, context: { now: number; lastFired: Record<string, number> }) {
  const next = applyUpdate(states, update);
  const { now } = context;
  const minute = Math.floor((((now % 86400000) + 86400000) % 86400000) / 60000);
  const lastFired = { ...context.lastFired };
  const fired = rules.filter((r) =>
    r.enabled !== false &&
    next.changes.some((c) => matchesTrigger(r.trigger, c)) &&
    (!r.condition || evaluateCondition(r.condition, next.states, minute)) &&
    !(Object.hasOwn(context.lastFired, r.id) && now - context.lastFired[r.id] < (r.cooldownMs ?? 0)));
  for (const r of fired) lastFired[r.id] = now;
  const proposed = fired.flatMap((r) => r.actions.map((a) => ({ ...a, priority: r.priority ?? 0, ruleId: r.id })));
  return { states: next.states, commands: resolveCommands(proposed, next.states), fired: fired.map((r) => r.id), lastFired };
}
