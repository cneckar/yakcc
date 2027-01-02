# Request-handling core for a multi-tenant SaaS REST API

Write the pure logic that a multi-tenant API runs while handling a request: finding the tenant, rate limiting, idempotent retries, conditional requests, partial updates and plan quotas.

Create `src/index.ts` (TypeScript) and export the six functions below from it. You may add other files under `src/`. Use only the standard library. The code is run directly by Node's TypeScript type stripping, so relative imports must include the `.ts` extension and syntax that needs compiling (`enum`, `namespace`, constructor parameter properties) is not allowed.

There is no network, database or clock: everything a function needs is passed in. No function may modify its arguments.

"An error with code `x`" means a thrown `Error` (or subclass) whose `code` property is the string `x`. Returned objects have exactly the properties described, with no extra properties (not even ones set to `undefined`). "Plain object" means a non-null, non-array object.

## 1. `resolveTenant(request, baseDomain)`

`request` is `{ host: string; path: string; headers: Record<string, string> }`. `path` starts with `/` and has no query string. `baseDomain` is lowercase, such as `"example.com"`.

Returns `{ slug: string; source: "header" | "subdomain" | "path"; path: string }` or `null`.

A request can name its tenant in three places:

- **header**: the `x-tenant-id` header (header name matched case-insensitively). The value is trimmed; if it is then empty, the header counts as absent.
- **subdomain**: the host is lowercased and a trailing `:port` removed. If what remains is exactly one non-empty label, then `.`, then `baseDomain`, that label names the tenant. The labels `www` and `api` are reserved and do not name a tenant. Any other host (the bare base domain, two or more labels before it, another domain) names none.
- **path**: the first path segment is exactly `t` (case-sensitive) and the second segment is non-empty. The second segment names the tenant.

Each name found is lowercased. A valid slug is 3 to 30 characters of `a-z`, `0-9` and `-`, starts with a letter and does not end with `-`.

- If any name found is invalid, throw an error with code `invalid_tenant`.
- Otherwise, if the names found are not all equal, throw an error with code `tenant_mismatch`.
- If none is found, return `null`.

`source` is the first of header, subdomain, path that supplied a name. The returned `path` is the request path with the `/t/<segment>` prefix removed whenever the path named a tenant (whatever `source` is); if nothing remains, it is `/`. Otherwise it is the request path unchanged.

## 2. `consumeRateLimit(state, config, now, cost = 1)`

A token bucket. `state` is `{ tokens: number; updatedAt: number } | null`, `config` is `{ capacity: number; refillPerSecond: number }`, `now` and `updatedAt` are in milliseconds.

Returns `{ allowed: boolean; state: { tokens: number; updatedAt: number }; remaining: number; retryAfterSeconds: number | null }`.

- Throw a `RangeError` if `capacity`, `refillPerSecond` or `cost` is not a finite number greater than 0.
- A `null` state is a full bucket (`capacity` tokens) last updated at `now`.
- First refill: add `refillPerSecond` tokens per elapsed second (fractions of a second count, and token counts may be fractional), never exceeding `capacity`. If `now` is earlier than `updatedAt`, nothing is added and the returned `updatedAt` stays the stored one; otherwise it is `now`.
- If the refilled tokens are at least `cost`, the request is allowed and `cost` is subtracted. Otherwise nothing is subtracted, but the returned state still includes the refill.
- `remaining` is the returned token count rounded down.
- `retryAfterSeconds` is `0` when allowed. When refused it is the time needed to refill the missing tokens, in seconds rounded up to a whole number; if `cost` exceeds `capacity` it is `null`.

## 3. `checkIdempotency(records, request, now, ttlMs)`

`request` is `{ tenantId: string; key: string; method: string; path: string; body: unknown }`. Each record is `{ tenantId, key, method, path, body, createdAt: number, response: { status: number; body: unknown } | null }`; a `null` response means the original request is still running. Bodies are JSON values.

Returns one of:

- `{ action: "proceed" }`
- `{ action: "replay", status, body }` (taken from the stored response)
- `{ action: "conflict", reason: "payload_mismatch" | "in_progress" }`

Rules, in order:

1. Methods are compared case-insensitively. If the request method is `GET`, `HEAD` or `OPTIONS`, proceed, without looking at the key or records.
2. The key must be 1 to 255 characters, each a visible ASCII character (codes 0x21 to 0x7E, so no spaces); otherwise throw an error with code `invalid_key`.
3. A record applies if its `tenantId` and `key` equal the request's exactly and it has not expired. It has expired when `now - createdAt >= ttlMs`. At most one record applies. If none does, proceed.
4. If the method, path (exact) or body differs from the record's, the result is a `payload_mismatch` conflict. Bodies are compared deeply: object key order does not matter, array order does.
5. If the record has no response, the result is an `in_progress` conflict.
6. Otherwise replay.

## 4. `evaluatePreconditions(method, headers, current)`

`method` is an HTTP method (any case), `headers` is `{ ifMatch?: string; ifNoneMatch?: string }`, `current` is `{ version: number } | null` (`null` means the resource does not exist).

Returns one of the strings `"ok"`, `"not_modified"`, `"precondition_failed"`, `"precondition_required"`.

The entity tag of an existing resource is `"v<version>"`, including the double quotes (version 3 has tag `"v3"`). A header value is either `*` or a comma-separated list of entity tags, each possibly surrounded by spaces and possibly prefixed with `W/` (a weak tag). `*` matches any existing resource. Nothing matches a resource that does not exist.

Rules, in order:

1. If `ifMatch` is given and does not match, return `precondition_failed`. Here a weak tag never matches.
2. If `ifNoneMatch` is given and matches, return `not_modified` for `GET` and `HEAD`, and `precondition_failed` for other methods. Here the `W/` prefix is ignored.
3. If the method is `PUT`, `PATCH` or `DELETE`, the resource exists and `ifMatch` is not given, return `precondition_required`.
4. Otherwise return `ok`.

## 5. `applyPatch(resource, patch, rules)`

A partial update. `resource` is a plain object of JSON values, `patch` is any JSON value, `rules` is `{ writable: string[]; nullable: string[] }` naming top-level fields.

Returns `{ resource: object; changed: string[] }`.

A failure throws an error with code `invalid_patch` that also has a `fields` property: an array of `{ field: string; reason: "read_only" | "not_nullable" }`.

- If `patch` is not a plain object, fail with an empty `fields` array.
- A patch field is `read_only` if it is not in `writable`. The fields `id`, `tenantId`, `createdAt` and `version` are always read-only, even if listed. This applies even when the patch value equals the current one.
- Otherwise a field is `not_nullable` if its patch value is `null` and it is not in `nullable`.
- If any field is bad, nothing is applied; `fields` lists every bad field, sorted by field name.

Applying a top-level field:

- `null` sets the field to `null`.
- A plain object is merged into the current value, recursively: inside it, `null` removes that key, a plain object merges by the same rule, and anything else replaces. If the value being merged into is not a plain object (or is missing), merge into an empty object.
- Anything else, including an array, replaces the current value.

`changed` is the sorted list of top-level fields whose value after the update differs (deeply, ignoring object key order) from before; a field that was missing and now exists counts as changed. If `changed` is not empty and `resource.version` is a number, the returned resource's `version` is one higher. `version` is never listed in `changed`.

## 6. `checkQuota(plans, tenant, name, used, requested = 1)`

`plans` is `Record<string, Record<string, number | null>>` (plan name to limits by quota name). `tenant` is `{ plan: string; status: "active" | "past_due" | "suspended"; overrides?: Record<string, number | null> }`. `name` is a quota name, `used` the current usage (a non-negative integer).

Returns `{ allowed: boolean; limit: number | null; remaining: number | null }`, plus `reason: "suspended" | "limit_exceeded"` only when not allowed.

- Throw a `RangeError` if `requested` is not a positive integer.
- If `tenant.plan` is not in `plans`, throw an error with code `unknown_plan`.
- The limit is the tenant's override for `name` if one is present, otherwise the plan's value, otherwise `0`. A `null` limit means unlimited; `0` is a real limit. Overrides are ignored while the tenant is `past_due`.
- A `suspended` tenant is never allowed: return the limit as computed above, `remaining: 0` and reason `suspended`.
- Otherwise the request is allowed if the limit is unlimited or `used + requested <= limit`; if not, the reason is `limit_exceeded`.
- `remaining` is what is left before this request: `limit - used`, never below 0, or `null` if unlimited.

## Examples

### resolveTenant

```
resolveTenant({ host: "Acme.example.com:8080", path: "/projects", headers: {} }, "example.com")
→ { slug: "acme", source: "subdomain", path: "/projects" }

resolveTenant({ host: "api.example.com", path: "/t/globex/users", headers: {} }, "example.com")
→ { slug: "globex", source: "path", path: "/users" }
```

### consumeRateLimit

```
consumeRateLimit(null, { capacity: 10, refillPerSecond: 2 }, 5000)
→ { allowed: true, state: { tokens: 9, updatedAt: 5000 }, remaining: 9, retryAfterSeconds: 0 }

consumeRateLimit({ tokens: 0, updatedAt: 1000 }, { capacity: 10, refillPerSecond: 2 }, 1750, 4)
→ { allowed: false, state: { tokens: 1.5, updatedAt: 1750 }, remaining: 1, retryAfterSeconds: 2 }
```

### checkIdempotency

```
const rec = { tenantId: "t1", key: "abc", method: "POST", path: "/orders", body: { a: 1, b: 2 },
              createdAt: 1000, response: { status: 201, body: { id: "o1" } } }

checkIdempotency([rec], { tenantId: "t1", key: "abc", method: "post", path: "/orders", body: { b: 2, a: 1 } }, 2000, 60000)
→ { action: "replay", status: 201, body: { id: "o1" } }

checkIdempotency([rec], { tenantId: "t2", key: "abc", method: "POST", path: "/orders", body: {} }, 2000, 60000)
→ { action: "proceed" }
```

### evaluatePreconditions

```
evaluatePreconditions("GET", { ifNoneMatch: 'W/"v3"' }, { version: 3 })   → "not_modified"
evaluatePreconditions("PATCH", { ifMatch: '"v1", "v2"' }, { version: 3 }) → "precondition_failed"
```

### applyPatch

```
applyPatch({ id: "p1", name: "Old", meta: { a: 1, b: 2 }, version: 4 },
           { name: "New", meta: { a: null, c: 3 } },
           { writable: ["name", "meta"], nullable: [] })
→ { resource: { id: "p1", name: "New", meta: { b: 2, c: 3 }, version: 5 }, changed: ["meta", "name"] }

applyPatch({ id: "p1", name: "Old" }, { name: null, id: "p2" }, { writable: ["name"], nullable: [] })
→ throws code "invalid_patch", fields:
  [{ field: "id", reason: "read_only" }, { field: "name", reason: "not_nullable" }]
```

### checkQuota

```
checkQuota({ free: { projects: 3 } }, { plan: "free", status: "active" }, "projects", 2)
→ { allowed: true, limit: 3, remaining: 1 }

checkQuota({ free: { projects: 3 } }, { plan: "free", status: "active" }, "projects", 3)
→ { allowed: false, limit: 3, remaining: 0, reason: "limit_exceeded" }
```
