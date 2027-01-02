# Core logic for a multi-tenant resource API

Implement the pure logic behind a REST API that serves resources to many customer organizations. There is no server, database or clock: every function takes values and returns values.

Create `src/index.ts` and export everything listed below from it (you may add other files under `src/`). Use only the TypeScript/JavaScript standard library, including Node's built-ins. The code is run directly by Node with type stripping, so relative imports need the `.ts` extension, type-only imports need `import type`, and `enum`, `namespace` and constructor parameter properties cannot be used.

## Shared types and errors

```ts
type Role = "viewer" | "member" | "admin";
interface Principal { userId: string; orgId: string; role: Role }
interface Session { token: string; userId: string; orgId: string; role: Role; expiresAt: number; revoked?: boolean }
interface Resource { id: string; orgId: string; ownerId: string; name: string; createdAt: number }
interface PageQuery { limit: number; sortField: "createdAt" | "name"; direction: "asc" | "desc"; cursor: string | null }
```

`ApiError` is an exported class extending `Error`, with a numeric `status` (the HTTP status), a string `code`, and an optional `details`. Every failure described below is thrown as an `ApiError` with the stated status and code. Messages are free.

## 1. `parseBearerToken(header: string | undefined): string`

Takes the value of the `Authorization` header and returns the token.

- Leading and trailing whitespace of the header is ignored.
- If the header is `undefined`, empty or only whitespace: 401 `missing_token`.
- Otherwise it must be the word `Bearer` (any letter case), one or more spaces, then the token. The token is one or more of the characters `A-Z a-z 0-9 . _ ~ + / -`, optionally followed by any number of `=`. Anything else (another scheme, no token, extra words, other characters): 401 `invalid_token`.
- The token is returned exactly as written.

Examples:
- `parseBearerToken("Bearer abc.def")` → `"abc.def"`
- `parseBearerToken("  bearer   x1y2==  ")` → `"x1y2=="`
- `parseBearerToken("Basic abc")` → throws 401 `invalid_token`

## 2. `authenticate(token: string, sessions: Session[], now: number): Principal`

Finds the session whose token equals `token` exactly (case-sensitive; tokens are unique) and returns `{ userId, orgId, role }` with no other properties.

- No such session, or the session is revoked: 401 `invalid_token`. This applies to a revoked session even if it has also expired.
- Otherwise, if `now >= expiresAt`: 401 `token_expired`.

Examples, with `sessions = [{ token: "t1", userId: "u1", orgId: "o1", role: "member", expiresAt: 1000 }]`:
- `authenticate("t1", sessions, 999)` → `{ userId: "u1", orgId: "o1", role: "member" }`
- `authenticate("t1", sessions, 1000)` → throws 401 `token_expired`
- `authenticate("T1", sessions, 0)` → throws 401 `invalid_token`

## 3. `authorize(principal: Principal, action: "read" | "create" | "update" | "delete", resource: { orgId: string; ownerId: string }): void`

Returns nothing if the action is allowed, and throws otherwise.

- A resource belonging to another organization is reported as 404 `not_found`, whatever the role or action, so that its existence is not revealed. This check comes first.
- `viewer` may only `read`.
- `member` may `read` and `create`, and may `update` or `delete` only resources whose `ownerId` is their own `userId`.
- `admin` may do everything within their organization.
- Anything not allowed, including any action by a role not listed here (possible in bad data): 403 `forbidden`.

Examples, with `p = { userId: "u1", orgId: "o1", role: "member" }`:
- `authorize(p, "update", { orgId: "o1", ownerId: "u1" })` → returns `undefined`
- `authorize(p, "delete", { orgId: "o1", ownerId: "u2" })` → throws 403 `forbidden`
- `authorize(p, "read", { orgId: "o2", ownerId: "u1" })` → throws 404 `not_found`

## 4. `validateResourceInput(body: unknown, mode: "create" | "update"): { name?: string; description?: string; tags?: string[] }`

Validates and normalizes a parsed JSON request body.

- If the body is not a plain object (for example `null`, an array, a string or a number): 400 `invalid_body`.
- In `update` mode, an object with no keys at all: 400 `empty_update`.
- `name`: a string, trimmed; the trimmed length must be 1 to 80. Required in `create` mode.
- `description`: a string, trimmed; the trimmed length must be 0 to 500. In `create` mode it defaults to `""`.
- `tags`: an array of strings. Each is trimmed and lowercased and must then be 1 to 30 long. Duplicates (after normalizing) are removed, keeping the first occurrence. At most 10 tags may remain after removing duplicates. In `create` mode it defaults to `[]`.
- Any other key (including `id`, `orgId` and `ownerId`) is an error.
- In `update` mode the result contains only the keys present in the body. In `create` mode it contains exactly `name`, `description` and `tags`.

Field problems give 422 `validation_failed`. All problems are collected into `details`, an array of `{ field, reason }`, at most one per field, sorted by `field` in plain string (code unit) order. The reasons are:
- `"unknown"`: a key that is not allowed;
- `"required"`: `name` is absent in `create` mode;
- `"type"`: wrong type (for `tags`: not an array, or any element is not a string; this wins over a length problem);
- `"length"`: a length or count limit is broken (including a `name` that is blank after trimming).

Examples:
- `validateResourceInput({ name: "  Report ", tags: ["A", "a ", "b"] }, "create")` → `{ name: "Report", description: "", tags: ["a", "b"] }`
- `validateResourceInput({ description: " hi " }, "update")` → `{ description: "hi" }`
- `validateResourceInput({ orgId: "o2", description: 5 }, "create")` → throws 422 `validation_failed` with details `[{ field: "description", reason: "type" }, { field: "name", reason: "required" }, { field: "orgId", reason: "unknown" }]`

## 5. `parsePageQuery(query: Record<string, string | undefined>): PageQuery`

Reads the `limit`, `sort` and `cursor` query parameters. Other parameters are ignored.

- `limit`: defaults to 20 when absent. When present it must consist only of digits and be at least 1, otherwise 400 `invalid_limit` (so `""`, `"0"`, `"-1"`, `"2.5"` and `"10a"` all fail). Values above 100 become 100.
- `sort`: defaults to `-createdAt` when absent. It is `createdAt` or `name` (ascending), optionally prefixed with `-` (descending). Anything else, including `""`: 400 `invalid_sort`.
- `cursor`: absent or `""` gives `null`; otherwise the string is passed through unchanged (it is not checked here).

Examples:
- `parsePageQuery({})` → `{ limit: 20, sortField: "createdAt", direction: "desc", cursor: null }`
- `parsePageQuery({ limit: "500", sort: "name", cursor: "xyz" })` → `{ limit: 100, sortField: "name", direction: "asc", cursor: "xyz" }`

## 6. `listResources(records: Resource[], principal: Principal, query: PageQuery): { data: Resource[]; nextCursor: string | null }`

Returns one page of the principal's organization's resources. Roles are not checked here.

- Only records whose `orgId` equals `principal.orgId` are ever returned.
- They are ordered by `sortField` in the given direction. Names are compared in plain string (code unit) order, not locale order. Records with equal sort values are ordered by `id` ascending (code unit order), in **both** directions.
- `data` holds at most `limit` records. The input array is not modified.
- `nextCursor` is `null` when no records follow this page (including when the last page is exactly full, or there are no records). Otherwise it is a non-empty string using only `A-Z a-z 0-9 - _`. Its content is otherwise up to you. Names and ids may contain any characters.
- Passing a `nextCursor` back as `query.cursor` returns the records that come after the last record of the previous page in the ordering. This is based on that record's sort value and id, not on a count: it still works if that record or earlier ones have since been removed, and records added before that position do not appear. `limit` may differ between requests.
- A cursor is only valid for the same organization, `sortField` and `direction` it was issued for. Using it with any of these different, or passing a malformed string that is not a cursor at all, gives 400 `invalid_cursor`.

Examples, with `p = { userId: "u1", orgId: "o1", role: "viewer" }` and records (all with `ownerId: "u1"`):
`a` = (id `"a"`, org `o1`, name `"beta"`, createdAt 1), `b` = (id `"b"`, org `o1`, name `"Zed"`, createdAt 2), `c` = (id `"c"`, org `o2`, name `"aaa"`, createdAt 3).
- `listResources([a, b, c], p, { limit: 10, sortField: "name", direction: "asc", cursor: null })` → `{ data: [b, a], nextCursor: null }`
- `listResources([a, b, c], p, { limit: 1, sortField: "createdAt", direction: "desc", cursor: null })` → `data` is `[b]` and `nextCursor` is a string; the same query with that cursor → `{ data: [a], nextCursor: null }`

## 7. `checkRateLimit(state: Record<string, number[]>, key: string, now: number, rule: { limit: number; windowMs: number }): { allowed: boolean; remaining: number; retryAfterSeconds: number; state: Record<string, number[]> }`

A sliding-window limiter, typically keyed by organization. `state` maps each key to the times (in milliseconds) of its accepted requests; start with `{}` and pass the returned `state` into the next call. `limit` and `windowMs` are positive integers, and `now` never goes backwards between calls.

- An earlier accepted request at time `t` still counts if `t > now - windowMs` (one exactly `windowMs` old no longer counts).
- If fewer than `limit` requests count, the request is accepted: `allowed: true`, its time is appended to the key's array, `remaining` is how many more would be accepted at this same instant, and `retryAfterSeconds` is 0.
- Otherwise it is rejected: `allowed: false`, it is **not** recorded, `remaining` is 0, and `retryAfterSeconds` is the time until the oldest counting request stops counting, in seconds, rounded up.
- The given `state` object and its arrays are not modified. Other keys are carried over unchanged to the returned state, and each key is limited independently. Times that no longer count may be dropped or kept.

Examples, with `rule = { limit: 2, windowMs: 10000 }`:
- `checkRateLimit({}, "o1", 1000, rule)` → `{ allowed: true, remaining: 1, retryAfterSeconds: 0, state: { o1: [1000] } }`
- `checkRateLimit({ o1: [1000, 2000] }, "o1", 2500, rule)` → `allowed: false`, `remaining: 0`, `retryAfterSeconds: 9`
