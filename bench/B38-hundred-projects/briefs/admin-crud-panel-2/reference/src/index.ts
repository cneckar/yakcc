export type Value = string | number | boolean | null;
export type Values = { [field: string]: Value };
export type FieldDef = {
  name: string;
  type: "text" | "integer" | "boolean" | "enum";
  required?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: string[];
};
export type Change = { field: string; from: Value; to: Value };
export type Level = "none" | "read" | "write";
export type Roles = { [role: string]: { inherits?: string[]; fields: { [field: string]: Level } } };
export type Rec = { id: string; version: number; values: Values };
type Update = { id: string; version: number; changes: Change[] };
type Skip = { id: string; reason: string };

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const get = (v: Values, k: string): Value => (has(v, k) ? v[k] : null);

export function parseFieldValue(def: FieldDef, input: string) {
  const ok = (value: Value) => ({ ok: true as const, value });
  const fail = (error: string) => ({ ok: false as const, error });
  const s = input.trim();
  if (s === "") return def.required ? fail("required") : ok(null);
  switch (def.type) {
    case "text":
      return def.maxLength !== undefined && [...s].length > def.maxLength ? fail("too_long") : ok(s);
    case "integer": {
      if (!/^-?[0-9]+$/.test(s)) return fail("not_integer");
      const n = Number(s) || 0;
      if (!Number.isSafeInteger(n)) return fail("not_integer");
      const low = def.min !== undefined && n < def.min;
      const high = def.max !== undefined && n > def.max;
      return low || high ? fail("out_of_range") : ok(n);
    }
    case "boolean": {
      const l = s.toLowerCase();
      if (["true", "yes", "1"].includes(l)) return ok(true);
      if (["false", "no", "0"].includes(l)) return ok(false);
      return fail("not_boolean");
    }
    case "enum": {
      const found = (def.options ?? []).find((o) => o.toLowerCase() === s.toLowerCase());
      return found === undefined ? fail("not_option") : ok(found);
    }
  }
}

export function diffRecords(before: Values, after: Values): Change[] {
  return Object.keys(after)
    .sort()
    .map((field) => ({ field, from: get(before, field), to: after[field] }))
    .filter((c) => c.from !== c.to);
}

const rank = { none: 0, read: 1, write: 2 };
const highest = (levels: Level[]): Level =>
  levels.reduce<Level>((a, b) => (rank[b] > rank[a] ? b : a), "none");

export function resolveAccess(roles: Roles, userRoles: string[], field: string): Level {
  const level = (name: string, chain: Set<string>): Level => {
    if (!has(roles, name) || chain.has(name)) return "none";
    const role = roles[name];
    if (has(role.fields, field)) return role.fields[field];
    if (has(role.fields, "*")) return role.fields["*"];
    const next = new Set(chain).add(name);
    return highest((role.inherits ?? []).map((p) => level(p, next)));
  };
  return highest(userRoles.map((r) => level(r, new Set())));
}

export function mergeEdit(base: Values, current: Values, draft: Values) {
  const merged: Values = { ...current };
  const applied: Change[] = [];
  const conflicts: { field: string; base: Value; theirs: Value; mine: Value }[] = [];
  for (const field of Object.keys(draft).sort()) {
    const mine = draft[field];
    const b = get(base, field);
    const theirs = get(current, field);
    if (mine === b || theirs === mine) continue;
    if (theirs === b) {
      merged[field] = mine;
      applied.push({ field, from: theirs, to: mine });
    } else conflicts.push({ field, base: b, theirs, mine });
  }
  return { merged, applied, conflicts };
}

export function planBulkUpdate(request: {
  records: Rec[];
  ids: string[];
  patch: Values;
  roles: Roles;
  userRoles: string[];
  expectedVersions?: { [id: string]: number };
}) {
  const { records, ids, patch, roles, userRoles, expectedVersions = {} } = request;
  const fields = Object.keys(patch).sort();
  if (fields.length === 0) throw new RangeError("empty patch");
  const denied = fields.filter((f) => resolveAccess(roles, userRoles, f) !== "write");
  if (denied.length) {
    throw Object.assign(new Error("forbidden"), { name: "ForbiddenError", fields: denied });
  }
  const updates: Update[] = [];
  const skipped: Skip[] = [];
  for (const id of new Set(ids)) {
    const rec = records.find((r) => r.id === id);
    if (!rec) {
      skipped.push({ id, reason: "not_found" });
    } else if (has(expectedVersions, id) && expectedVersions[id] !== rec.version) {
      skipped.push({ id, reason: "stale" });
    } else {
      const changes = diffRecords(rec.values, patch);
      if (changes.length) updates.push({ id, version: rec.version + 1, changes });
      else skipped.push({ id, reason: "unchanged" });
    }
  }
  return { updates, skipped };
}

export function buildUndo(records: Rec[], updates: Update[]) {
  const out: Update[] = [];
  const skipped: Skip[] = [];
  for (const { id, changes } of updates) {
    const rec = records.find((r) => r.id === id);
    if (!rec) {
      skipped.push({ id, reason: "not_found" });
    } else if (changes.some((c) => get(rec.values, c.field) !== c.to)) {
      skipped.push({ id, reason: "modified" });
    } else {
      const reversed = changes.map((c) => ({ field: c.field, from: c.to, to: c.from }));
      out.push({ id, version: rec.version + 1, changes: reversed });
    }
  }
  return { updates: out, skipped };
}
