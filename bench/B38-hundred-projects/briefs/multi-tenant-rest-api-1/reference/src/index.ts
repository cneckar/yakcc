export type Role = "viewer" | "member" | "admin";
export interface Principal { userId: string; orgId: string; role: Role }
export interface Session extends Principal { token: string; expiresAt: number; revoked?: boolean }
export interface Resource { id: string; orgId: string; ownerId: string; name: string; createdAt: number }
export interface PageQuery { limit: number; sortField: "createdAt" | "name"; direction: "asc" | "desc"; cursor: string | null }
type Input = { name?: string; description?: string; tags?: string[] };

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, details?: unknown) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function cmp<T extends string | number>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function parseBearerToken(header: string | undefined): string {
  const h = (header ?? "").trim();
  if (!h) throw new ApiError(401, "missing_token");
  const m = /^bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(h);
  if (!m) throw new ApiError(401, "invalid_token");
  return m[1];
}

export function authenticate(token: string, sessions: Session[], now: number): Principal {
  const s = sessions.find((x) => x.token === token);
  if (!s || s.revoked) throw new ApiError(401, "invalid_token");
  if (now >= s.expiresAt) throw new ApiError(401, "token_expired");
  return { userId: s.userId, orgId: s.orgId, role: s.role };
}

export function authorize(p: Principal, action: "read" | "create" | "update" | "delete", r: { orgId: string; ownerId: string }): void {
  if (p.orgId !== r.orgId) throw new ApiError(404, "not_found");
  const ok =
    p.role === "admin" ||
    (p.role === "viewer" && action === "read") ||
    (p.role === "member" && (action === "read" || action === "create" || r.ownerId === p.userId));
  if (!ok) throw new ApiError(403, "forbidden");
}

export function validateResourceInput(body: unknown, mode: "create" | "update"): Input {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ApiError(400, "invalid_body");
  const input = body as Record<string, unknown>;
  const keys = Object.keys(input);
  if (mode === "update" && keys.length === 0) throw new ApiError(400, "empty_update");
  const out: Input = {};
  const errors: { field: string; reason: string }[] = [];
  const fail = (field: string, reason: string) => errors.push({ field, reason });
  if (mode === "create" && !keys.includes("name")) fail("name", "required");
  for (const key of keys) {
    const v = input[key];
    if (key === "name" || key === "description") {
      if (typeof v !== "string") { fail(key, "type"); continue; }
      const t = v.trim();
      if (t.length > (key === "name" ? 80 : 500) || (key === "name" && !t)) fail(key, "length");
      else out[key] = t;
    } else if (key === "tags") {
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) { fail(key, "type"); continue; }
      const tags = (v as string[]).map((x) => x.trim().toLowerCase());
      const unique = [...new Set(tags)];
      if (tags.some((x) => x.length < 1 || x.length > 30) || unique.length > 10) fail(key, "length");
      else out.tags = unique;
    } else fail(key, "unknown");
  }
  if (errors.length) {
    errors.sort((a, b) => cmp(a.field, b.field));
    throw new ApiError(422, "validation_failed", errors);
  }
  return mode === "create" ? { description: "", tags: [], ...out } : out;
}

export function parsePageQuery(q: Record<string, string | undefined>): PageQuery {
  let limit = 20;
  if (q.limit !== undefined) {
    if (!/^[0-9]+$/.test(q.limit) || Number(q.limit) < 1) throw new ApiError(400, "invalid_limit");
    limit = Math.min(Number(q.limit), 100);
  }
  const m = /^(-?)(createdAt|name)$/.exec(q.sort ?? "-createdAt");
  if (!m) throw new ApiError(400, "invalid_sort");
  return { limit, sortField: m[2] as PageQuery["sortField"], direction: m[1] ? "desc" : "asc", cursor: q.cursor || null };
}

function decodeCursor(cursor: string, orgId: string, q: PageQuery): [string | number, string] {
  let c: unknown;
  try {
    c = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    c = null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(cursor) || !Array.isArray(c) || c.length !== 5 ||
      c[0] !== orgId || c[1] !== q.sortField || c[2] !== q.direction) {
    throw new ApiError(400, "invalid_cursor");
  }
  return [c[3], c[4]];
}

export function listResources(records: Resource[], p: Principal, q: PageQuery): { data: Resource[]; nextCursor: string | null } {
  const order = (v: string | number, id: string, w: string | number, wid: string) =>
    (q.direction === "asc" ? 1 : -1) * cmp(v, w) || cmp(id, wid);
  let rows = records
    .filter((r) => r.orgId === p.orgId)
    .sort((a, b) => order(a[q.sortField], a.id, b[q.sortField], b.id));
  if (q.cursor !== null) {
    const [value, id] = decodeCursor(q.cursor, p.orgId, q);
    rows = rows.filter((r) => order(r[q.sortField], r.id, value, id) > 0);
  }
  const data = rows.slice(0, q.limit);
  let nextCursor: string | null = null;
  if (rows.length > q.limit) {
    const last = data[data.length - 1];
    const parts = [p.orgId, q.sortField, q.direction, last[q.sortField], last.id];
    nextCursor = Buffer.from(JSON.stringify(parts)).toString("base64url");
  }
  return { data, nextCursor };
}

export function checkRateLimit(state: Record<string, number[]>, key: string, now: number, rule: { limit: number; windowMs: number }) {
  const times = (Object.hasOwn(state, key) ? state[key] : []).filter((t) => t > now - rule.windowMs);
  const allowed = times.length < rule.limit;
  const retryAfterSeconds = allowed ? 0 : Math.ceil((Math.min(...times) + rule.windowMs - now) / 1000);
  if (allowed) times.push(now);
  // A rejected request leaves the state as it was.
  const next = allowed ? { ...state, [key]: times } : { ...state };
  return { allowed, remaining: allowed ? rule.limit - times.length : 0, retryAfterSeconds, state: next };
}
