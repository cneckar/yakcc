export type Value = string | number | boolean | null;
export type Rec = { id: string; ownerId: string; version: number; [field: string]: Value };
export type User = { id: string; role: "viewer" | "editor" | "admin" };
export type Rule = {
  type: "string" | "number" | "boolean";
  required?: boolean; maxLength?: number; min?: number; max?: number; adminOnly?: boolean;
};
export type Schema = { [field: string]: Rule };
export type Patch = { [field: string]: Value };
type Change = { field: string; from: Value; to: Value };
type EditResult =
  | { ok: true; record: Rec; changes: Change[] }
  | { ok: false; error: "forbidden" | "conflict" }
  | { ok: false; error: "invalid"; fieldErrors: { [f: string]: string } };

export function can(user: User, action: "read" | "update" | "delete", record: Rec): boolean {
  if (user.role === "admin") return action !== "delete" || record.locked !== true;
  if (user.role === "viewer") return action === "read";
  if (user.role === "editor") {
    if (action === "read") return true;
    return action === "update" && record.ownerId === user.id && record.locked !== true;
  }
  return false;
}

const get = (o: Rec, k: string): Value => (Object.hasOwn(o, k) ? (o[k] ?? null) : null);

export function searchRecords(records: Rec[], query: string, fields: string[]): Rec[] {
  const terms = query.split(/\s+/).filter(Boolean).flatMap((t) => {
    const i = t.indexOf(":");
    const name = t.slice(0, i);
    if (i >= 0 && fields.includes(name)) {
      const value = t.slice(i + 1).toLowerCase();
      return value ? [{ in: [name], value }] : [];
    }
    return [{ in: fields, value: t.toLowerCase() }];
  });
  return records.filter((r) =>
    terms.every((t) => t.in.some((f) => {
      const v = get(r, f);
      return v !== null && String(v).toLowerCase().includes(t.value);
    })));
}

const rank: Record<string, number> = { number: 0, string: 1, boolean: 2 };

function compare(a: Value, b: Value): number {
  if (typeof a !== typeof b) return rank[typeof a] - rank[typeof b];
  const x = typeof a === "string" ? a.toLowerCase() : Number(a);
  const y = typeof b === "string" ? b.toLowerCase() : Number(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function sortRecords(records: Rec[], keys: { field: string; direction: "asc" | "desc" }[]): Rec[] {
  return [...records].sort((a, b) => {
    for (const { field, direction } of keys) {
      const x = get(a, field), y = get(b, field);
      if (x === null || y === null) {
        if (x === y) continue;
        return x === null ? 1 : -1;
      }
      const c = compare(x, y);
      if (c) return direction === "desc" ? -c : c;
    }
    return 0;
  });
}

export function paginate<T>(items: T[], page: number, pageSize: number) {
  if (!Number.isInteger(page) || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)
    throw new RangeError("invalid page or pageSize");
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const p = Math.min(Math.max(page, 1), totalPages);
  return { items: items.slice((p - 1) * pageSize, p * pageSize), page: p, pageSize, totalItems: items.length, totalPages };
}

function check(user: User, field: string, v: Value, schema: Schema): string | null {
  if (["id", "ownerId", "version"].includes(field)) return "readonly";
  if (!Object.hasOwn(schema, field)) return "unknown";
  const r = schema[field];
  if (r.adminOnly && user.role !== "admin") return "forbidden";
  if (v === null) return r.required ? "required" : null;
  if (typeof v !== r.type || (typeof v === "number" && !Number.isFinite(v))) return "type";
  if (typeof v === "string" && r.maxLength !== undefined && v.length > r.maxLength) return "tooLong";
  if (typeof v === "number" && r.min !== undefined && v < r.min) return "tooSmall";
  if (typeof v === "number" && r.max !== undefined && v > r.max) return "tooLarge";
  return null;
}

export function applyEdit(user: User, record: Rec, patch: Patch, schema: Schema, expectedVersion: number): EditResult {
  if (!can(user, "update", record)) return { ok: false, error: "forbidden" };
  if (expectedVersion !== record.version) return { ok: false, error: "conflict" };
  const errors: [string, string][] = [];
  const changes: Change[] = [];
  for (const field of Object.keys(patch).sort()) {
    const raw = patch[field];
    const to = typeof raw === "string" ? raw.trim() || null : raw;
    const error = check(user, field, to, schema);
    const from = get(record, field);
    if (error) errors.push([field, error]);
    else if (from !== to) changes.push({ field, from, to });
  }
  if (errors.length) return { ok: false, error: "invalid", fieldErrors: Object.fromEntries(errors) };
  const next: Rec = { ...record };
  for (const c of changes) next[c.field] = c.to;
  if (changes.length) next.version = record.version + 1;
  return { ok: true, record: next, changes };
}

export function bulkUpdate(user: User, records: Rec[], ids: string[], patch: Patch, schema: Schema) {
  const byId = new Map(records.map((r) => [r.id, r]));
  const updated: string[] = [], unchanged: string[] = [];
  const failed: { id: string; error: string; fieldErrors?: { [f: string]: string } }[] = [];
  for (const id of new Set(ids)) {
    const record = byId.get(id);
    if (!record) { failed.push({ id, error: "notFound" }); continue; }
    const res = applyEdit(user, record, patch, schema, record.version);
    if (!res.ok) {
      const { ok, ...rest } = res;
      failed.push({ id, ...rest });
    } else if (res.changes.length) {
      updated.push(id);
      byId.set(id, res.record);
    } else unchanged.push(id);
  }
  return { records: records.map((r) => byId.get(r.id)!), updated, unchanged, failed };
}
