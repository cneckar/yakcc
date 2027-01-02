export type Fields = Record<string, string | null>;
export type CrmContact = { firstName: string; lastName: string; email: string; phone: string | null; subscribed: boolean };
export type RemoteContact = { fullName: string; emailAddress: string; phoneNumber?: string; status: "active" | "unsubscribed" };
export type Change = { id: string; seq: number; op: "create" | "update" | "delete"; fields: Fields };
export type Cursor = { updatedAt: number; id: string };
export type Incoming = { id: string; fields: Fields };
export type Pending = Incoming & { writtenAt: number };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const clean = (s: string) => s.trim().replace(/\s+/g, " ");
function email(s: string): string {
  const e = s.trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new RangeError("invalid email");
  return e.toLowerCase();
}
function phone(s: string | null | undefined): string | null {
  const p = (s ?? "").replace(/[\s\-.()]/g, "");
  return /^\+?\d{7,15}$/.test(p) ? p : null;
}

export function toRemote(c: CrmContact): RemoteContact {
  const p = phone(c.phone);
  return {
    fullName: [clean(c.firstName), clean(c.lastName)].filter(Boolean).join(" "),
    emailAddress: email(c.email),
    ...(p === null ? {} : { phoneNumber: p }),
    status: c.subscribed ? "active" : "unsubscribed",
  };
}

export function fromRemote(c: RemoteContact): CrmContact {
  const [first = "", ...rest] = clean(c.fullName).split(" ");
  return { firstName: first, lastName: rest.join(" "), email: email(c.emailAddress), phone: phone(c.phoneNumber), subscribed: c.status === "active" };
}

export function coalesceChanges(changes: Change[]): Change[] {
  const byId = new Map<string, Map<number, Change>>();
  for (const c of changes) {
    const m = byId.get(c.id) ?? new Map<number, Change>();
    byId.set(c.id, m);
    if (!m.has(c.seq)) m.set(c.seq, c);
  }
  const out: Change[] = [];
  for (const [id, m] of byId) {
    let net: { op: Change["op"]; fields: Fields } | null = null;
    let started = false;
    let seq = -Infinity;
    for (const c of [...m.values()].sort((a, b) => a.seq - b.seq)) {
      seq = c.seq;
      if (!started) {
        net = { op: c.op, fields: c.op === "delete" ? {} : { ...c.fields } };
        started = true;
      } else if (net === null) {
        if (c.op === "create") net = { op: "create", fields: { ...c.fields } };
      } else if (net.op === "delete") {
        if (c.op === "create") net = { op: "update", fields: { ...c.fields } };
      } else if (c.op === "delete") {
        net = net.op === "create" ? null : { op: "delete", fields: {} };
      } else {
        net = { op: net.op, fields: { ...net.fields, ...c.fields } };
      }
    }
    if (net) out.push({ id, seq, op: net.op, fields: net.fields });
  }
  return out.sort((a, b) => a.seq - b.seq || cmp(a.id, b.id));
}

export function nextBatch(records: Cursor[], cursor: Cursor | null, limit: number, upperBound: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit");
  const order = (a: Cursor, b: Cursor) => a.updatedAt - b.updatedAt || cmp(a.id, b.id);
  const eligible = records.filter((r) => r.updatedAt <= upperBound && (!cursor || order(r, cursor) > 0)).sort(order);
  const batch = eligible.slice(0, limit);
  const last = batch.at(-1);
  return { batch, cursor: last ? { updatedAt: last.updatedAt, id: last.id } : cursor, hasMore: eligible.length > limit };
}

export function filterEchoes(incoming: Incoming[], pending: Pending[], now: number, ttlMs: number) {
  const live = pending.filter((p) => now - p.writtenAt <= ttlMs);
  const used = new Set<Pending>();
  const changes = incoming.filter((c) => {
    const keys = Object.keys(c.fields);
    if (!keys.length) return true;
    const hit = live
      .filter((p) => !used.has(p) && p.id === c.id && keys.every((k) => Object.hasOwn(p.fields, k) && p.fields[k] === c.fields[k]))
      .sort((a, b) => a.writtenAt - b.writtenAt)[0];
    if (hit) used.add(hit);
    return !hit;
  });
  return { changes, pending: live.filter((p) => !used.has(p)) };
}

export function pairRecords(
  crm: { id: string; email: string | null; remoteId: string | null }[],
  remote: { id: string; email: string | null }[],
) {
  const remoteIds = new Set(remote.map((r) => r.id));
  const taken = new Set<string>();
  const paired = new Map<string, { crmId: string; remoteId: string; via: "link" | "email" }>();
  for (const c of crm) {
    if (c.remoteId !== null && remoteIds.has(c.remoteId) && !taken.has(c.remoteId)) {
      taken.add(c.remoteId);
      paired.set(c.id, { crmId: c.id, remoteId: c.remoteId, via: "link" });
    }
  }
  const norm = (e: string | null) => (e ?? "").trim().toLowerCase();
  const freeCrm = crm.filter((c) => !paired.has(c.id));
  const freeRemote = remote.filter((r) => !taken.has(r.id));
  const ambiguous = new Set<string>();
  for (const c of freeCrm) {
    const e = norm(c.email);
    if (!e) continue;
    const cs = freeCrm.filter((x) => norm(x.email) === e);
    const rs = freeRemote.filter((x) => norm(x.email) === e);
    if (cs.length === 1 && rs.length === 1) {
      paired.set(c.id, { crmId: c.id, remoteId: rs[0]!.id, via: "email" });
      taken.add(rs[0]!.id);
    } else if (rs.length) ambiguous.add(e);
  }
  // Records already paired by link stay paired even if their email is ambiguous.
  return {
    pairs: crm.flatMap((c) => paired.get(c.id) ?? []),
    unmatchedCrm: crm.filter((c) => !paired.has(c.id) && !ambiguous.has(norm(c.email))).map((c) => c.id),
    unmatchedRemote: remote.filter((r) => !taken.has(r.id) && !ambiguous.has(norm(r.email))).map((r) => r.id),
    ambiguous: [...ambiguous].sort(cmp),
  };
}

export function planRetry(
  failure: { status: number; retryAfterSeconds?: number },
  attempt: number,
  config: { baseMs: number; maxMs: number; maxAttempts: number },
  jitter: number,
) {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt");
  if (!(jitter >= 0 && jitter < 1)) throw new RangeError("jitter");
  const s = failure.status;
  const conflict = s === 409 || s === 412;
  if (!(conflict || s === 0 || s === 408 || s === 429 || (s >= 500 && s <= 599 && s !== 501)))
    return { action: "fail" as const, reason: "permanent" as const };
  if (attempt >= config.maxAttempts) return { action: "fail" as const, reason: "exhausted" as const };
  if (conflict) return { action: "refetch" as const };
  const d = Math.min(config.maxMs, config.baseMs * 2 ** (attempt - 1));
  let delayMs = Math.floor(d / 2 + (jitter * d) / 2);
  if ((s === 429 || s === 503) && failure.retryAfterSeconds !== undefined)
    delayMs = Math.max(delayMs, failure.retryAfterSeconds * 1000);
  return { action: "retry" as const, delayMs };
}
