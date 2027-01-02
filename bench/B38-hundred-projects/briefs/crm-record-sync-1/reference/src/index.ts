export type FieldName = "email" | "firstName" | "lastName" | "phone" | "company";
export type Fields = Record<FieldName, string | null>;
export type Policy = "newest" | "crm" | "other";
type System = "crm" | "other";
const NAMES: FieldName[] = ["email", "firstName", "lastName", "phone", "company"];
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function normalizeContact(raw: Partial<Record<FieldName, string | null>>): Fields {
  const out = {} as Fields;
  for (const n of NAMES) {
    let v = (raw[n] ?? "").trim();
    if (n === "email") v = /^[^@\s]+@[^@\s]+$/.test(v) ? v.toLowerCase() : "";
    else if (n === "phone") {
      const d = v.replace(/[^0-9]/g, "");
      v = d && v.startsWith("+") ? "+" + d : d;
    } else v = v.replace(/\s+/g, " ");
    out[n] = v || null;
  }
  return out;
}

type Cursor = { updatedAt: number; id: string };
export function selectChanges<T extends Cursor>(records: T[], cursor: Cursor | null, limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit");
  const order = (a: Cursor, b: Cursor) => a.updatedAt - b.updatedAt || cmp(a.id, b.id);
  const eligible = records.filter((r) => !cursor || order(r, cursor) > 0).sort(order);
  const batch = eligible.slice(0, limit);
  const last = batch.at(-1);
  return {
    batch,
    nextCursor: last ? { updatedAt: last.updatedAt, id: last.id } : cursor,
    hasMore: eligible.length > batch.length,
  };
}

export type Change = { id: string; type: "create" | "update" | "delete"; seq: number; fields?: Partial<Fields> };
export function coalesceChanges(events: Change[]): Change[] {
  const state = new Map<string, Change>();
  const seen = new Set<string>();
  const unique = events.filter((e) => {
    const k = JSON.stringify([e.id, e.seq]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  for (const e of unique.sort((a, b) => a.seq - b.seq)) {
    const { id, seq } = e;
    const cur = state.get(id);
    const make = (type: Change["type"], fields: Partial<Fields> = {}): Change =>
      type === "delete" ? { id, type, seq } : { id, type, seq, fields: { ...fields } };
    if (!cur) state.set(id, make(e.type, e.fields));
    else if (cur.type === "delete") state.set(id, e.type === "create" ? make("update", e.fields) : make("delete"));
    else if (e.type === "delete") {
      if (cur.type === "create") state.delete(id);
      else state.set(id, make("delete"));
    } else state.set(id, make(cur.type, { ...cur.fields, ...e.fields }));
  }
  return [...state.values()].sort((a, b) => a.seq - b.seq || cmp(a.id, b.id));
}

type Version = { fields: Fields; updatedAt: number };
export function mergeContact(base: Fields | null, crm: Version, other: Version, policy: Policy = "newest") {
  const fields = {} as Fields;
  const conflicts: FieldName[] = [];
  const toCrm: Partial<Fields> = {};
  const toOther: Partial<Fields> = {};
  const winner = policy === "newest" ? (other.updatedAt > crm.updatedAt ? "other" : "crm") : policy;
  for (const n of NAMES) {
    const a = crm.fields[n];
    const b = other.fields[n];
    let v: string | null;
    if (a === b) v = a;
    else if (base && a === base[n]) v = b;
    else if (base && b === base[n]) v = a;
    else if (!base && a === null) v = b;
    else if (!base && b === null) v = a;
    else {
      conflicts.push(n);
      v = winner === "crm" ? a : b;
    }
    fields[n] = v;
    if (v !== a) toCrm[n] = v;
    if (v !== b) toOther[n] = v;
  }
  return { fields, conflicts, toCrm, toOther };
}

type Contact = { id: string; email: string | null };
type Pair = { crmId: string; otherId: string; via: "link" | "email" };
export function matchContacts(crm: Contact[], other: Contact[], links: { crmId: string; otherId: string }[]) {
  const pairs: Pair[] = [];
  const usedC = new Set<string>();
  const usedO = new Set<string>();
  const add = (crmId: string, otherId: string, via: Pair["via"]) => {
    pairs.push({ crmId, otherId, via });
    usedC.add(crmId);
    usedO.add(otherId);
  };
  for (const l of links)
    if (crm.some((r) => r.id === l.crmId) && other.some((r) => r.id === l.otherId)) add(l.crmId, l.otherId, "link");
  const key = (r: Contact) => (r.email ?? "").trim().toLowerCase();
  const freeC = crm.filter((r) => !usedC.has(r.id));
  const freeO = other.filter((r) => !usedO.has(r.id));
  const ambiguous = new Set<string>();
  for (const c of freeC) {
    const k = key(c);
    if (!k) continue;
    const os = freeO.filter((o) => key(o) === k);
    if (!os.length) continue;
    if (os.length > 1 || freeC.filter((x) => key(x) === k).length > 1) ambiguous.add(k);
    else add(c.id, os[0].id, "email");
  }
  return {
    pairs,
    unmatchedCrm: crm.filter((r) => !usedC.has(r.id)).map((r) => r.id),
    unmatchedOther: other.filter((r) => !usedO.has(r.id)).map((r) => r.id),
    ambiguousEmails: [...ambiguous].sort(cmp),
  };
}

type SyncRecord = { id: string; fields: Fields; updatedAt: number; deleted?: boolean };
export type Operation =
  | { system: System; type: "create"; sourceId: string; fields: Fields }
  | { system: System; type: "update"; id: string; fields: Partial<Fields> }
  | { system: System; type: "delete"; id: string };

export function planSync(
  crm: SyncRecord[],
  other: SyncRecord[],
  links: { crmId: string; otherId: string; base: Fields }[],
  policy: Policy = "newest",
): Operation[] {
  const ops: Operation[] = [];
  const live = (rs: SyncRecord[]) => new Map(rs.filter((r) => !r.deleted).map((r) => [r.id, r]));
  const liveC = live(crm);
  const liveO = live(other);
  const create = (system: System, r: SyncRecord) =>
    ops.push({ system, type: "create", sourceId: r.id, fields: { ...r.fields } });
  for (const l of links) {
    const c = liveC.get(l.crmId);
    const o = liveO.get(l.otherId);
    if (c && o) {
      const m = mergeContact(l.base, c, o, policy);
      if (Object.keys(m.toCrm).length) ops.push({ system: "crm", type: "update", id: c.id, fields: m.toCrm });
      if (Object.keys(m.toOther).length) ops.push({ system: "other", type: "update", id: o.id, fields: m.toOther });
    } else if (c || o) {
      const s = (c ?? o)!;
      if (NAMES.every((n) => s.fields[n] === l.base[n]))
        ops.push({ system: c ? "crm" : "other", type: "delete", id: s.id });
      else create(c ? "other" : "crm", s);
    }
  }
  const linkedC = new Set(links.map((l) => l.crmId));
  const linkedO = new Set(links.map((l) => l.otherId));
  for (const r of liveC.values()) if (!linkedC.has(r.id)) create("other", r);
  for (const r of liveO.values()) if (!linkedO.has(r.id)) create("crm", r);
  return ops;
}
