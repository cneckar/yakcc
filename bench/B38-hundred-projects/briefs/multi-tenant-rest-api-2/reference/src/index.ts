type Obj = Record<string, unknown>;

const fail = (code: string, extra: Obj = {}) => Object.assign(new Error(code), { code, ...extra });
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function equal(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return a === b;
}

export function resolveTenant(
  request: { host: string; path: string; headers: Record<string, string> },
  baseDomain: string,
) {
  const found: { source: "header" | "subdomain" | "path"; slug: string }[] = [];
  const header = Object.entries(request.headers).find(([k]) => k.toLowerCase() === "x-tenant-id")?.[1].trim();
  if (header) found.push({ source: "header", slug: header });

  const host = request.host.toLowerCase().replace(/:\d+$/, "");
  if (host.endsWith("." + baseDomain)) {
    const label = host.slice(0, -baseDomain.length - 1);
    if (label && !label.includes(".") && label !== "www" && label !== "api") {
      found.push({ source: "subdomain", slug: label });
    }
  }

  let path = request.path;
  const match = /^\/t\/([^/]+)(.*)$/.exec(path);
  if (match) {
    found.push({ source: "path", slug: match[1] });
    path = match[2] || "/";
  }

  const slugs = found.map((f) => f.slug.toLowerCase());
  if (slugs.some((s) => !/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/.test(s))) throw fail("invalid_tenant");
  if (new Set(slugs).size > 1) throw fail("tenant_mismatch");
  return found.length ? { slug: slugs[0], source: found[0].source, path } : null;
}

export function consumeRateLimit(
  state: { tokens: number; updatedAt: number } | null,
  config: { capacity: number; refillPerSecond: number },
  now: number,
  cost = 1,
) {
  const { capacity, refillPerSecond } = config;
  for (const n of [capacity, refillPerSecond, cost]) {
    if (!Number.isFinite(n) || n <= 0) throw new RangeError("must be positive");
  }
  const prev = state ?? { tokens: capacity, updatedAt: now };
  const elapsed = Math.max(0, now - prev.updatedAt);
  let tokens = Math.min(capacity, prev.tokens + (elapsed * refillPerSecond) / 1000);
  const allowed = tokens >= cost;
  if (allowed) tokens -= cost;
  const retryAfterSeconds = allowed ? 0 : cost > capacity ? null : Math.ceil((cost - tokens) / refillPerSecond);
  return {
    allowed,
    state: { tokens, updatedAt: Math.max(now, prev.updatedAt) },
    remaining: Math.floor(tokens),
    retryAfterSeconds,
  };
}

type Req = { tenantId: string; key: string; method: string; path: string; body: unknown };
type Rec = Req & { createdAt: number; response: { status: number; body: unknown } | null };

export function checkIdempotency(records: Rec[], request: Req, now: number, ttlMs: number) {
  const method = request.method.toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return { action: "proceed" as const };
  if (!/^[\x21-\x7e]{1,255}$/.test(request.key)) throw fail("invalid_key");
  const rec = records.find(
    (r) => r.tenantId === request.tenantId && r.key === request.key && now - r.createdAt < ttlMs,
  );
  if (!rec) return { action: "proceed" as const };
  if (rec.method.toUpperCase() !== method || rec.path !== request.path || !equal(rec.body, request.body)) {
    return { action: "conflict" as const, reason: "payload_mismatch" as const };
  }
  if (!rec.response) return { action: "conflict" as const, reason: "in_progress" as const };
  return { action: "replay" as const, status: rec.response.status, body: rec.response.body };
}

export function evaluatePreconditions(
  method: string,
  headers: { ifMatch?: string; ifNoneMatch?: string },
  current: { version: number } | null,
) {
  const m = method.toUpperCase();
  const matches = (value: string, weak: boolean) => {
    if (!current) return false;
    if (value.trim() === "*") return true;
    return value.split(",").some((part) => {
      const tag = part.trim();
      return (weak ? tag.replace(/^W\//, "") : tag) === `"v${current.version}"`;
    });
  };
  const { ifMatch, ifNoneMatch } = headers;
  if (ifMatch !== undefined && !matches(ifMatch, false)) return "precondition_failed";
  if (ifNoneMatch !== undefined && matches(ifNoneMatch, true)) {
    return m === "GET" || m === "HEAD" ? "not_modified" : "precondition_failed";
  }
  if (["PUT", "PATCH", "DELETE"].includes(m) && current && ifMatch === undefined) return "precondition_required";
  return "ok";
}

function merge(target: unknown, patch: Obj): Obj {
  const out: Obj = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = isObj(v) ? merge(out[k], v) : v;
  }
  return out;
}

export function applyPatch(resource: Obj, patch: unknown, rules: { writable: string[]; nullable: string[] }) {
  if (!isObj(patch)) throw fail("invalid_patch", { fields: [] });
  const locked = ["id", "tenantId", "createdAt", "version"];
  const keys = Object.keys(patch).sort();
  const fields: { field: string; reason: string }[] = [];
  for (const field of keys) {
    if (locked.includes(field) || !rules.writable.includes(field)) fields.push({ field, reason: "read_only" });
    else if (patch[field] === null && !rules.nullable.includes(field)) {
      fields.push({ field, reason: "not_nullable" });
    }
  }
  if (fields.length) throw fail("invalid_patch", { fields });

  const next: Obj = { ...resource };
  const changed: string[] = [];
  for (const k of keys) {
    const v = patch[k];
    next[k] = isObj(v) ? merge(resource[k], v) : v;
    if (!Object.hasOwn(resource, k) || !equal(resource[k], next[k])) changed.push(k);
  }
  if (changed.length && typeof next.version === "number") next.version += 1;
  return { resource: next, changed };
}

type Limits = Record<string, number | null>;

export function checkQuota(
  plans: Record<string, Limits>,
  tenant: { plan: string; status: "active" | "past_due" | "suspended"; overrides?: Limits },
  name: string,
  used: number,
  requested = 1,
) {
  if (!Number.isInteger(requested) || requested <= 0) throw new RangeError("requested");
  if (!Object.hasOwn(plans, tenant.plan)) throw fail("unknown_plan");
  const overrides = tenant.status === "past_due" ? undefined : tenant.overrides;
  const source = overrides && Object.hasOwn(overrides, name) ? overrides : plans[tenant.plan];
  const limit = Object.hasOwn(source, name) ? source[name] : 0;
  if (tenant.status === "suspended") return { allowed: false, limit, remaining: 0, reason: "suspended" as const };
  const remaining = limit === null ? null : Math.max(0, limit - used);
  if (limit === null || used + requested <= limit) return { allowed: true, limit, remaining };
  return { allowed: false, limit, remaining, reason: "limit_exceeded" as const };
}
