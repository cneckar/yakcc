# Authentication and session core logic

Create `src/index.ts` (TypeScript) and export the seven functions below from it. Use only the standard library.

General rules:
- All functions are pure. They never read the clock, never do I/O, and never modify their arguments.
- All times (`now`, `createdAt`, and so on) are numbers of seconds.
- Failures are reported through return values. No function throws for arguments of the declared types.
- Returned objects contain exactly the properties shown, with no extra ones.

## 1. Email normalisation

`normalizeEmail(input: string): string | null`

Trim surrounding whitespace and lowercase the whole address. Return the result if it is valid, otherwise `null`. It is valid when all of these hold:
- it is at most 254 characters long;
- it has exactly one `@`;
- the part before `@` (local part) is 1 to 64 characters from `a-z 0-9 . _ % + -`, does not start or end with `.`, and does not contain `..`;
- the part after `@` (domain) has at least two labels separated by `.`; each label is 1 to 63 characters from `a-z 0-9 -` and does not start or end with `-`.

Examples:
- `normalizeEmail("  Ada.Lovelace@Example.COM ")` → `"ada.lovelace@example.com"`
- `normalizeEmail("ada@localhost")` → `null`

## 2. Password policy

`checkPassword(password: string, email: string): PasswordProblem[]`

`email` is an already normalised address. Return every problem that applies, in the order listed here (an empty array means the password is acceptable):
- `"too_short"`: fewer than 10 characters;
- `"too_long"`: more than 128 characters;
- `"missing_letter"`: no ASCII letter (`a-z` or `A-Z`);
- `"missing_digit"`: no ASCII digit;
- `"contains_email"`: the password contains the local part of the email, ignoring case. This rule applies only if the local part is at least 3 characters long;
- `"surrounding_space"`: the password starts or ends with whitespace.

Length is counted in Unicode code points, so an emoji such as `😀` counts as one. The password is never trimmed before checking.

Examples:
- `checkPassword("correct7horse", "ada@example.com")` → `[]`
- `checkPassword(" ADA ", "ada@example.com")` → `["too_short", "missing_digit", "contains_email", "surrounding_space"]`

## 3. Login lockout

`attemptLogin(state: LoginState, passwordCorrect: boolean, now: number): { outcome: "ok" | "failed" | "locked"; state: LoginState }`

`type LoginState = { failures: number[]; lockedUntil: number | null }`, where `failures` holds the times of recent failed attempts, oldest first.

- If `lockedUntil` is not `null` and `now < lockedUntil`, the outcome is `"locked"` and the returned state equals the input state, whether or not the password is correct. The lock is not extended.
- If `lockedUntil` is not `null` and `now >= lockedUntil`, the lock is over: continue as if the state were `{ failures: [], lockedUntil: null }`.
- A correct password gives `"ok"` and the state `{ failures: [], lockedUntil: null }`.
- A wrong password first discards failures that are 900 seconds old or older (`now - t >= 900`), then adds `now`. If there are now 5 or more failures, the outcome is `"locked"` and the state is `{ failures: [], lockedUntil: now + 900 }`. Otherwise the outcome is `"failed"` and `lockedUntil` is `null`.

Examples:
- `attemptLogin({ failures: [100], lockedUntil: null }, false, 200)` → `{ outcome: "failed", state: { failures: [100, 200], lockedUntil: null } }`
- `attemptLogin({ failures: [10, 20, 30, 40], lockedUntil: null }, false, 50)` → `{ outcome: "locked", state: { failures: [], lockedUntil: 950 } }`

## 4. Password reset

`redeemResetToken(record: ResetRecord | undefined, now: number): { ok: true; userId: string } | { ok: false; reason: "not_found" | "used" | "superseded" | "expired" }`

`type ResetRecord = { userId: string; createdAt: number; usedAt: number | null; passwordChangedAt: number | null }`

`record` is what was found for the presented token. Check in this order and report the first that applies:
1. `"not_found"`: `record` is `undefined`;
2. `"used"`: `usedAt` is not `null`;
3. `"superseded"`: `passwordChangedAt` is not `null` and is greater than or equal to `createdAt`;
4. `"expired"`: `now >= createdAt + 3600`.

Otherwise succeed with the record's `userId`.

Examples:
- `redeemResetToken({ userId: "u1", createdAt: 1000, usedAt: null, passwordChangedAt: 500 }, 2000)` → `{ ok: true, userId: "u1" }`
- `redeemResetToken(undefined, 2000)` → `{ ok: false, reason: "not_found" }`

## 5. Refresh token rotation

`rotateRefreshToken(tokens: RefreshToken[], presentedId: string, newId: string, now: number): RotateResult`

```ts
type RefreshToken = {
  id: string; familyId: string; userId: string;
  status: "active" | "rotated" | "revoked";
  expiresAt: number; familyExpiresAt: number;
};
type RotateResult =
  | { ok: true; tokens: RefreshToken[] }
  | { ok: false; error: "unknown" | "revoked" | "reused" | "expired"; tokens: RefreshToken[] };
```

`tokens` is the whole token store; `newId` is not already in it. The returned `tokens` is the store after the operation, in the same order. Find the token whose `id` is `presentedId` and apply the first rule that matches:
1. No such token: `"unknown"`, store unchanged.
2. Its status is `"revoked"`: `"revoked"`, store unchanged.
3. Its status is `"rotated"`: `"reused"`. Every token with the same `familyId` (whatever its status or expiry) becomes `"revoked"`; other families are untouched. This applies even if the presented token has expired.
4. `now >= expiresAt` or `now >= familyExpiresAt`: `"expired"`, store unchanged.
5. Success: the presented token becomes `"rotated"` and a new token is appended at the end with `id: newId`, the same `familyId`, `userId` and `familyExpiresAt`, status `"active"`, and `expiresAt` equal to the smaller of `now + 1209600` and `familyExpiresAt`.

Examples, with `t = { id: "a", familyId: "f", userId: "u", status: "active", expiresAt: 500, familyExpiresAt: 900 }`:
- `rotateRefreshToken([t], "a", "b", 100)` → `{ ok: true, tokens: [{ ...t, status: "rotated" }, { id: "b", familyId: "f", userId: "u", status: "active", expiresAt: 900, familyExpiresAt: 900 }] }`
- `rotateRefreshToken([t], "zzz", "b", 100)` → `{ ok: false, error: "unknown", tokens: [t] }`

## 6. Session expiry

`sessionStatus(session: { createdAt: number; lastSeenAt: number }, now: number): { active: true; expiresAt: number } | { active: false; reason: "idle" | "absolute" }`

A session ends 1800 seconds after `lastSeenAt` (idle limit) or 43200 seconds after `createdAt` (absolute limit), whichever comes first. That moment is `expiresAt`. The session is active while `now < expiresAt`. Once inactive, the reason is `"absolute"` if `now >= createdAt + 43200` (even if the idle limit has also passed), otherwise `"idle"`.

Examples:
- `sessionStatus({ createdAt: 0, lastSeenAt: 100 }, 200)` → `{ active: true, expiresAt: 1900 }`
- `sessionStatus({ createdAt: 0, lastSeenAt: 100 }, 1900)` → `{ active: false, reason: "idle" }`

## 7. OAuth sign-in resolution

`resolveOAuthLogin(users: User[], profile: OAuthProfile): OAuthDecision`

```ts
type User = { id: string; email: string; emailVerified: boolean; identities: { provider: string; subject: string }[] };
type OAuthProfile = { provider: string; subject: string; email: string | null; emailVerified: boolean };
type OAuthDecision =
  | { action: "login"; userId: string }
  | { action: "link"; userId: string }
  | { action: "create"; email: string }
  | { action: "reject"; reason: "invalid_email" | "unverified_email" | "account_unverified" };
```

Decide with the first rule that matches:
1. A user has an identity with the same `provider` and `subject` (both compared exactly): `"login"` as that user. The profile's email and verification flag do not matter.
2. The profile email is `null` or `normalizeEmail` rejects it: reject with `"invalid_email"`.
3. The profile's `emailVerified` is `false`: reject with `"unverified_email"`.
4. A user's email, after normalisation, equals the normalised profile email: if that user's `emailVerified` is `true`, `"link"` to them; otherwise reject with `"account_unverified"`.
5. Otherwise `"create"`, with the normalised profile email.

Stored users have valid emails, unique after normalisation.

Examples, with `users = [{ id: "u1", email: "ada@example.com", emailVerified: true, identities: [] }]`:
- `resolveOAuthLogin(users, { provider: "github", subject: "42", email: "ADA@example.com", emailVerified: true })` → `{ action: "link", userId: "u1" }`
- `resolveOAuthLogin(users, { provider: "github", subject: "43", email: "Bob@Example.com", emailVerified: true })` → `{ action: "create", email: "bob@example.com" }`
