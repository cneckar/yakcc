# Password manager extension: vault core logic

Create `src/index.ts` (TypeScript) exporting the six functions and the types below. You may add other files under `src/`. Use only the standard library. All functions are pure: no network, storage, system clock or built-in randomness, and they must not modify their arguments. The code must run directly under Node's TypeScript type stripping (no enums, namespaces or parameter properties; use `import type` for type-only imports and `.ts` extensions in relative imports).

## Shared definitions

```ts
export interface Entry {
  id: string;
  title: string;
  url: string;
  username: string;
  password: string;
  updatedAt: number;   // milliseconds
  deleted?: boolean;   // true marks a deleted entry; missing means false
}
```

**Host of a URL** (used by search, audit and import): lowercase the string; if it contains `://`, drop everything up to and including it; cut at the first `/`, `?` or `#`; drop everything up to and including the last `@`; drop a trailing `:` followed by digits; drop one leading `www.`. Example: `https://me@WWW.Example.com:8080/a` gives `example.com`.

"Sorted by" a string means plain code-unit order (the `<` operator), not locale order.

## 1. `generatePassword(options, randomInt): string`

`options` is `{ length: number; lowercase: boolean; uppercase: boolean; digits: boolean; symbols: boolean; excludeAmbiguous?: boolean }`. `randomInt(max)` returns an integer from 0 to `max - 1`.

The character sets, in this order, are: lowercase `a`–`z`, uppercase `A`–`Z`, digits `0`–`9` (each in ascending order), and symbols `!@#$%^&*-_=+?` (in that order). With `excludeAmbiguous`, the characters `I l 1 O 0 o` are removed from the sets; the order of the rest is unchanged.

The password is built in exactly this way, so that the result is determined by `randomInt`:

1. For each enabled set, in the order above, take `set[randomInt(set.length)]`.
2. Until there are `length` characters, append `pool[randomInt(pool.length)]`, where `pool` is the enabled sets joined in the order above.
3. For each position `i` from `length - 1` down to `1`, swap the characters at `i` and `randomInt(i + 1)`.

Throw a `RangeError` if no set is enabled, or if `length` is not an integer, is smaller than the number of enabled sets, or is greater than 128.

Examples:
- all four sets, `length: 4`, `randomInt = () => 0` → `"A0!a"`
- lowercase and digits, `length: 3`, `randomInt = max => max - 1` → `"z99"`

## 2. `lockStatus(session, settings, now)`

- `session`: `{ unlockedAt: number | null; lastActivityAt: number | null; manuallyLocked: boolean }`
- `settings`: `{ idleTimeoutMs: number; maxSessionMs: number }`; a value of `0` disables that limit.
- Returns `{ locked: boolean; reason: "never-unlocked" | "manual" | "session-expired" | "idle" | null; msUntilLock: number | null }`.

The first matching rule locks the vault and gives the reason:

1. `unlockedAt` is `null`: `never-unlocked`.
2. `manuallyLocked` is true: `manual`.
3. The maximum session is enabled and `now - unlockedAt >= maxSessionMs`: `session-expired`.
4. The idle limit is enabled and `now - last >= idleTimeoutMs`: `idle`. `last` is the later of `unlockedAt` and `lastActivityAt` (just `unlockedAt` if `lastActivityAt` is `null`).

When locked, `msUntilLock` is `0`. Otherwise `locked` is `false`, `reason` is `null`, and `msUntilLock` is the smallest time remaining among the enabled limits, or `null` if both are disabled.

Examples, with `settings = { idleTimeoutMs: 100, maxSessionMs: 1000 }`:
- `{ unlockedAt: 0, lastActivityAt: 50, manuallyLocked: false }`, `now = 120` → `{ locked: false, reason: null, msUntilLock: 30 }`
- the same session, `now = 150` → `{ locked: true, reason: "idle", msUntilLock: 0 }`

## 3. `searchEntries(entries: Entry[], query: string): Entry[]`

Deleted entries are never returned. Split the query on whitespace into terms, ignoring leading and trailing whitespace; all matching ignores case. An entry matches only if every term is a substring of its title, its username, or the host of its URL (other parts of the URL are not searched).

Each term scores the best of: 3 if the title starts with it; 2 if the title contains it; 1 if only the username or host contains it. Results are sorted by total score (highest first), then lowercased title, then `id`. A query with no terms returns all non-deleted entries, sorted by lowercased title, then `id`.

Examples, with entries (id, title, url, username): `("1", "My GitHub", "https://github.com", "ann")`, `("2", "GitHub work", "https://github.com/login", "bob")`, `("3", "Mail", "https://mail.example.com", "gitfan")`:
- query `"git"` → ids `["2", "1", "3"]`
- query `" GIT  bob "` → ids `["2"]`

## 4. `auditVault(entries: Entry[], now: number, maxAgeDays: number)`

Returns `{ id: string; issues: ("weak" | "reused" | "old" | "insecure-url")[] }[]` for the non-deleted entries that have at least one issue, in input order. `issues` lists those that apply, in this order:

- `"weak"`: the password is shorter than 8 characters, or it is shorter than 16 and uses fewer than 3 of these 4 kinds: `a`–`z`, `A`–`Z`, `0`–`9`, anything else.
- `"reused"`: another non-deleted entry has exactly the same password.
- `"old"`: `now - updatedAt` is strictly more than `maxAgeDays` days (of 86 400 000 ms each).
- `"insecure-url"`: the URL starts with `http://` (any case) and its host is not `localhost` or `127.0.0.1`.

Examples, with `now = 0`, `maxAgeDays = 90` and every `updatedAt = 0`:
- one entry `a` with password `"abc"` and URL `"http://x.com"` → `[{ id: "a", issues: ["weak", "insecure-url"] }]`
- entries `a` and `b`, both with password `"Str0ng!pass"` and `https` URLs → `[{ id: "a", issues: ["reused"] }, { id: "b", issues: ["reused"] }]`

## 5. `parseImportCsv(text: string)`

Returns `{ entries: { title: string; url: string; username: string; password: string }[]; skipped: number[] }`.

CSV format: fields are separated by commas and records by LF or CRLF. A field that begins with `"` is quoted: it may contain commas and line breaks (kept as written), and `""` stands for one quote. A quote elsewhere in an unquoted field is an ordinary character. A leading byte-order mark is ignored. Completely empty lines between records are ignored and are not counted.

The first record is the header. Column names are matched ignoring case and surrounding whitespace:
- title: `name` or `title`
- url: `url` or `login_uri`
- username: `username` or `login_username`
- password: `password` or `login_password`

If several columns match one field, the leftmost is used. Other columns are ignored. Throw an `Error` if there is no header, if there is no url column or no password column, or if a quoted field is never closed.

Values are not trimmed. A missing title or username column, or a short record, gives `""`; extra fields are ignored. A record whose password is empty is not imported; its number is added to `skipped` (the first record after the header is number 1). An empty title is replaced by the host of the URL.

Examples:
- `'name,url,username,password\nSite,https://a.com,ann,"p,1"\nX,https://b.com,bob,\n'` → `{ entries: [{ title: "Site", url: "https://a.com", username: "ann", password: "p,1" }], skipped: [2] }`
- `'login_uri,login_password\r\nhttps://www.B.com/x,s""t'` → `{ entries: [{ title: "b.com", url: "https://www.B.com/x", username: "", password: 's""t' }], skipped: [] }`

## 6. `mergeVaults(local: Entry[], remote: Entry[])`

Returns `{ entries: Entry[]; conflicts: string[] }`. Ids are unique within each input. The result has one entry per id found in either input, including deleted entries, sorted by `id`.

An id present on one side only is taken as is. If it is on both sides:
- the one with the larger `updatedAt` wins;
- if they are equal and exactly one is deleted, the deleted one wins;
- if they are equal and both are deleted, take the local one;
- if they are equal and neither is deleted, take the local one; if `title`, `url`, `username` or `password` differ, also add the id to `conflicts`.

The winning entry is returned unchanged. `conflicts` is sorted.

Examples (fields not shown are identical):
- local `[{id: "b", updatedAt: 1, password: "old"}]`, remote `[{id: "b", updatedAt: 2, password: "new"}, {id: "a", updatedAt: 1}]` → entries `a`, then `b` with password `"new"`; `conflicts: []`
- local `[{id: "a", updatedAt: 5, password: "x"}]`, remote `[{id: "a", updatedAt: 5, password: "y"}]` → the entry with password `"x"`; `conflicts: ["a"]`
