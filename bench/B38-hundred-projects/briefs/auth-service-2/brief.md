# OAuth sign-in and account security core

Implement the pure decision logic behind an authentication service's OAuth sign-in, account linking and session limits.

Create `src/index.ts` (TypeScript) and export the seven functions below from it. You may add other files under `src/`. Use only the standard library. There is no network, database, clock or randomness: everything a function needs is passed as an argument. No function may modify its arguments. Only `limitSessions` throws, as described there. All times are numbers in milliseconds.

## 1. Safe return path

`safeReturnPath(raw: string | undefined, fallback: string): string`

Decides where to send a user after login without allowing a redirect to another site. Returns `raw` unchanged if all of these hold, and otherwise returns `fallback`:

- `raw` is a string that begins with `/`;
- its second character is not `/`;
- it contains no backslash anywhere;
- it contains no space, no control character (code 0–31) and no DEL (code 127) anywhere.

No decoding or normalising is done: percent sequences are ordinary characters.

- `safeReturnPath("/settings?tab=2#top", "/")` → `"/settings?tab=2#top"`
- `safeReturnPath("//evil.example", "/home")` → `"/home"`

## 2. Redirect URI matching

`matchRedirectUri(registered: string[], requested: string): boolean`

Returns whether `requested` is an acceptable redirect URI for a client with the `registered` URIs.

- A `requested` value containing `#` is never accepted.
- Otherwise it is accepted if it is identical, character for character, to a registered URI (no case folding, no trailing-slash tolerance).
- Loopback exception: a URI is a *loopback URI* if it is `http://`, then the host `127.0.0.1` or `[::1]`, then optionally `:` and a port (decimal digits, value 1–65535), then a remainder that is either empty or begins with `/` or `?`. If both `requested` and a registered URI are loopback URIs with the same host and an identical remainder, it is accepted whatever the two ports are (including when either has no port). `localhost` and `https` get no such exception.

- `matchRedirectUri(["http://127.0.0.1/cb"], "http://127.0.0.1:51234/cb")` → `true`
- `matchRedirectUri(["https://app.example/cb"], "https://app.example/cb/")` → `false`

## 3. Scope resolution

`resolveScopes(requested: string | undefined, allowed: string[], defaults: string[]): { ok: true; scopes: string[] } | { ok: false; invalid: string[] }`

`requested` is a list of scope names separated by one or more space characters; leading and trailing spaces are ignored. Duplicates are removed, keeping the first occurrence. Names are case-sensitive.

- If `requested` is undefined or names no scopes, the result is `ok: true` with the `defaults` in their given order (you may assume they are allowed and unique).
- If any named scope is not in `allowed`, the result is `ok: false`, with `invalid` listing those scopes, without duplicates, in the order they first appear in the request.
- Otherwise the result is `ok: true` with the scopes in request order.

- `resolveScopes("email  openid email", ["openid", "email"], ["openid"])` → `{ ok: true, scopes: ["email", "openid"] }`
- `resolveScopes("openid admin", ["openid"], ["openid"])` → `{ ok: false, invalid: ["admin"] }`

## 4. OAuth callback check

`checkCallback(params: { state?: string; code?: string; error?: string }, pending: { state: string; provider: string; createdAt: number } | null, provider: string, now: number, ttlMs: number): { ok: true; code: string } | { ok: false; reason: "state_mismatch" | "provider_mismatch" | "expired" | "access_denied" | "provider_error" | "missing_code" }`

Validates the query parameters a provider sent back against the pending login attempt. `provider` is the provider whose callback address received the request. The checks run in this order and the first failure wins:

1. `state_mismatch`: there is no pending attempt, or `params.state` is missing, empty or not identical to `pending.state`.
2. `provider_mismatch`: `pending.provider` differs from `provider`.
3. `expired`: `ttlMs` or more has passed since `createdAt`.
4. If `params.error` is a non-empty string: `access_denied` when it is exactly `"access_denied"`, otherwise `provider_error`. An empty `error` counts as absent.
5. `missing_code`: `params.code` is missing or empty.

Otherwise the result is `ok: true` with the code.

With `p = { state: "abc", provider: "github", createdAt: 1000 }`:

- `checkCallback({ state: "abc", code: "xyz" }, p, "github", 2000, 5000)` → `{ ok: true, code: "xyz" }`
- `checkCallback({ state: "abc", error: "access_denied" }, p, "github", 2000, 5000)` → `{ ok: false, reason: "access_denied" }`

## 5. Resolving an external identity

`resolveIdentity(identity: { provider: string; subject: string; email: string | null; emailVerified: boolean }, users: { id: string; email: string; emailVerified: boolean; identities: { provider: string; subject: string }[] }[]): { action: "login"; userId: string } | { action: "link"; userId: string } | { action: "create" } | { action: "reject"; reason: "email_required" | "email_conflict" }`

Decides what an OAuth sign-in does. Apply in order:

1. If a user already has an identity with the same `provider` and `subject` (both exact, case-sensitive): `login` as that user, whatever the emails or verification flags say.
2. Else if `identity.email` is `null`, empty or only whitespace: reject with `email_required`.
3. Else look for a user with the same email, comparing both sides after trimming surrounding whitespace and lower-casing (at most one user can match). If none: `create`.
4. Else `link` to that user only if `identity.emailVerified` is true, the user's `emailVerified` is true, and the user has no identity from this provider yet. Otherwise reject with `email_conflict`.

With `users = [{ id: "u1", email: "Ann@x.io", emailVerified: true, identities: [{ provider: "google", subject: "g1" }] }]`:

- `resolveIdentity({ provider: "github", subject: "7", email: "ann@x.io", emailVerified: true }, users)` → `{ action: "link", userId: "u1" }`
- `resolveIdentity({ provider: "github", subject: "7", email: "bob@x.io", emailVerified: false }, users)` → `{ action: "create" }`

## 6. Unlinking a provider

`unlinkProvider(account: { hasPassword: boolean; identities: { provider: string; subject: string }[] }, provider: string): { ok: true; identities: { provider: string; subject: string }[] } | { ok: false; reason: "not_linked" | "last_method" }`

Removes every identity belonging to `provider`.

- If the account has none from that provider: `not_linked`.
- Else if removing them would leave no way to sign in (no password and no identities left): `last_method`.
- Otherwise `ok: true` with the remaining identities in their original order.

- `unlinkProvider({ hasPassword: true, identities: [{ provider: "google", subject: "g1" }] }, "google")` → `{ ok: true, identities: [] }`
- `unlinkProvider({ hasPassword: false, identities: [{ provider: "google", subject: "g1" }] }, "google")` → `{ ok: false, reason: "last_method" }`

## 7. Concurrent session limit

`limitSessions(sessions: { id: string; createdAt: number; lastSeenAt: number; expiresAt: number }[], now: number, max: number): { keep: string[]; evict: string[] }`

Splits a user's sessions (ids are unique) into those to keep and those to end.

- A session with `expiresAt <= now` is expired: it is always evicted and does not count towards the limit.
- Of the remaining sessions, at most `max` are kept, preferring the greatest `lastSeenAt`; on a tie the greater `createdAt`; on a further tie the id that sorts first (ordinary `<` string comparison).
- Both `keep` and `evict` list ids in the order the sessions appear in the input.
- `max` must be a non-negative integer (0 keeps nothing); otherwise throw a `RangeError`.

With `s = [{ id: "a", createdAt: 1, lastSeenAt: 10, expiresAt: 100 }, { id: "b", createdAt: 2, lastSeenAt: 30, expiresAt: 100 }, { id: "c", createdAt: 3, lastSeenAt: 20, expiresAt: 100 }]`:

- `limitSessions(s, 50, 2)` → `{ keep: ["b", "c"], evict: ["a"] }`
- `limitSessions(s, 100, 2)` → `{ keep: [], evict: ["a", "b", "c"] }`
