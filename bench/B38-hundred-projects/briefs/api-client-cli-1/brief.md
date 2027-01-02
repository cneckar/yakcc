# Core logic for a web service command-line client

Write the pure logic behind a command-line client that wraps a web service's API. Create `src/index.ts` (you may add more files under `src/`) and export everything below from `src/index.ts`. Use TypeScript and only the standard library. There is no network, disk, environment or clock access: everything arrives as an argument. The files must run directly under Node 22's type stripping, so import local files with their `.ts` extension, use `import type` for type-only imports, and avoid `enum`, namespaces and constructor parameter properties.

Export three error classes, `UsageError`, `ConfigError` and `PaginationError`. Each extends `Error` and has a `name` equal to its class name. Error message wording is free unless stated.

## 1. `parseArgs(argv, spec)`

`argv: string[]`, `spec: Record<string, { type: "string" | "number" | "boolean"; short?: string }>`. The spec keys are long flag names (none starts with `no-`); `short` is a single letter.

Returns `{ command: string | null, args: string[], flags: Record<string, string | number | boolean> }`.

- Tokens are read left to right. A positional is any token that is not a flag or a flag's value; a lone `-` is a positional. The first positional is `command` (`null` if there is none) and the rest are `args`, in order.
- A token `--` that is not consumed as a flag's value is dropped, and every token after it is a positional.
- Long flags are `--name` or `--name=value` (split at the first `=`). Short flags are exactly `-x`, with any value in the next token. Any other token starting with a single `-` and longer than two characters (such as `-abc` or `-n=5`) is an error.
- `string` and `number` flags take the text after `=`, or else the next token, even if it starts with `-`. If there is no next token, or it is `--`, that is an error. `--name=` gives an empty string for a string flag.
- A `number` value must be an optional `-`, one or more digits, and optionally `.` followed by one or more digits. Anything else (including empty) is an error. The result is a number.
- `boolean` flags never consume the next token. `--name` and `-x` give `true`, `--no-name` gives `false`, and `--name=true` / `--name=false` give that value. Any other `=value` is an error, as is `--no-name=...`.
- `--no-name` where `name` is not a boolean flag is an error, as is any unknown flag.
- `flags` is keyed by long name and holds only the flags that were given. A repeated flag keeps the last value.

All errors are `UsageError`.

With `spec = { limit: { type: "number", short: "l" }, json: { type: "boolean" }, org: { type: "string" } }`:

- `["repos", "list", "--limit", "5", "--json"]` → `{ command: "repos", args: ["list"], flags: { limit: 5, json: true } }`
- `["--org=a=b", "-l", "-2", "--no-json", "--", "--x"]` → `{ command: "--x", args: [], flags: { org: "a=b", limit: -2, json: false } }`

## 2. `resolveConfig(flags, env, fileText)`

`flags: { baseUrl?: string; output?: string; pageSize?: number }`, `env: Record<string, string | undefined>`, `fileText: string | null` (contents of the config file, `null` if there is none).

Returns `{ baseUrl: string, output: "table" | "json", pageSize: number }`.

Each setting is taken on its own from the first source that provides it: flags, then env (`API_BASE_URL`, `API_OUTPUT`, `API_PAGE_SIZE`), then the file (a JSON object with keys `baseUrl`, `output`, `pageSize`), then the default (`"https://api.example.com"`, `"table"`, `30`).

- An `undefined` flag, an unset or empty-string env variable, and a missing or `null` file key do not provide a value.
- If `fileText` is not `null` it must be valid JSON whose top level is an object (not an array or `null`), otherwise `ConfigError`, even when flags or env would override everything. Unknown keys are ignored.
- Only the value that wins is validated. A bad value throws `ConfigError` whose message contains the setting's key (`baseUrl`, `output` or `pageSize`); there is no fallback to a later source.
- `baseUrl`: a string starting with `http://` or `https://` with at least one character other than `/` after that. All trailing slashes are removed.
- `output`: exactly `"table"` or `"json"`.
- `pageSize`: an integer from 1 to 100. From env it must consist of digits only; from the file it must be a JSON number, not a string.

Examples:

- `resolveConfig({}, {}, null)` → `{ baseUrl: "https://api.example.com", output: "table", pageSize: 30 }`
- `resolveConfig({ output: "json" }, { API_PAGE_SIZE: "50", API_OUTPUT: "xml" }, '{"baseUrl":"http://localhost:8080/","pageSize":10}')` → `{ baseUrl: "http://localhost:8080", output: "json", pageSize: 50 }`

## 3. `buildUrl(baseUrl, path, query?)`

`query?: Record<string, string | number | boolean | string[] | null | undefined>`. Returns a string.

- Remove trailing slashes from `baseUrl` and leading slashes from `path`, then join them with one `/`. If the remaining path is empty, add no `/`. The path is otherwise used as is (it never contains `?`).
- Keys whose value is `null`, `undefined` or an empty array are omitted. An array repeats its key once per element, in array order. Empty strings, `0` and `false` are kept.
- Keys appear in ascending order by plain string comparison (not locale-aware). Keys and values are encoded as `encodeURIComponent` does.
- With no pairs there is no `?`.

Examples:

- `buildUrl("https://x.dev/api/", "/repos", { q: "a b", page: 2 })` → `"https://x.dev/api/repos?page=2&q=a%20b"`
- `buildUrl("https://x.dev", "", { tag: ["b", "a"], n: null })` → `"https://x.dev?tag=b&tag=a"`

## 4. `collectPages(fetchPage, options?)`

`fetchPage: (cursor: string | null) => Promise<{ items: T[]; nextCursor?: string | null }>`, `options?: { limit?: number; maxPages?: number }`.

Returns `Promise<{ items: T[], pages: number, truncated: boolean }>`, where `pages` is the number of calls made to `fetchPage`.

- The first call gets `null`; each later call gets the previous `nextCursor`. Items are concatenated in order.
- After each page, apply the first rule that matches:
  1. If `limit` is set and at least `limit` items are collected, stop and keep only the first `limit`. `truncated` is `true` if any item was dropped or this page had a next cursor, else `false`.
  2. If there is no next cursor (`undefined`, `null` or `""`), stop with `truncated: false`.
  3. If `maxPages` calls have been made (default 100), stop with `truncated: true`.
  4. If the next cursor has already been passed to `fetchPage`, reject with `PaginationError`.
- `limit` must be an integer of 0 or more and `maxPages` an integer of 1 or more; otherwise reject with `RangeError` without calling `fetchPage`.
- With `limit: 0`, resolve to `{ items: [], pages: 0, truncated: false }` without calling.
- A rejection from `fetchPage` is passed through.

Examples, where `fetchPage` returns `{ items: [1, 2], nextCursor: "b" }` for `null` and `{ items: [3] }` for `"b"`:

- `collectPages(fetchPage)` → `{ items: [1, 2, 3], pages: 2, truncated: false }`
- `collectPages(fetchPage, { limit: 2 })` → `{ items: [1, 2], pages: 1, truncated: true }`

## 5. `formatTable(rows, columns)`

`rows: Record<string, unknown>[]`, `columns: { key: string; header: string; align?: "left" | "right"; maxWidth?: number }[]` (`maxWidth` is a positive integer). Returns a string.

- `key` is a dot-separated path (`"owner.login"`). If any step is missing, or a value to be stepped into is not an object, the cell is empty.
- `null` and `undefined` show as empty; strings as they are; numbers and booleans via `String`; objects and arrays as compact `JSON.stringify`.
- In headers and cells, each run of carriage returns, newlines and tabs becomes one space.
- Then, if a header or cell is longer than its column's `maxWidth`, it becomes its first `maxWidth - 1` characters followed by `…` (U+2026).
- A column is as wide as its longest header or cell (by `.length`). Pad on the right for `left` (the default) and on the left for `right`; headers follow the column's alignment.
- Join columns with two spaces, then remove trailing spaces from each line.
- The output is the header line and one line per row, joined with `\n`, with no final newline and no separator line. With no columns the result is `""`.

Examples:

- `formatTable([{ name: "api", stars: 5 }, { name: "web", stars: 120 }], [{ key: "name", header: "NAME" }, { key: "stars", header: "STARS", align: "right" }])` → `"NAME  STARS\napi       5\nweb     120"`
- `formatTable([{ o: { l: "bartholomew" }, t: ["a"] }], [{ key: "o.l", header: "OWNER", maxWidth: 6 }, { key: "t", header: "TAGS" }])` → `'OWNER   TAGS\nbarth…  ["a"]'`

## 6. `renderOutput(rows, columns, format)`

`rows` and `columns` as above, `format: "table" | "json"`. Returns a string.

- `"table"` returns exactly what `formatTable` returns.
- `"json"` returns an array with one object per row, serialised with two-space indentation and no final newline. Each object's keys are the column `key` strings (a dotted key stays a single flat key), in column order. Values are looked up by path as above and keep their original JSON types, untruncated and unaltered; a missing value is `null`. `header`, `align` and `maxWidth` are ignored.

Examples:

- `renderOutput([{ a: { b: 1 }, z: 9 }], [{ key: "a.b", header: "B" }], "json")` → `'[\n  {\n    "a.b": 1\n  }\n]'`
- `renderOutput([], [{ key: "id", header: "ID" }], "json")` → `"[]"`
- `renderOutput([], [{ key: "id", header: "ID" }], "table")` → `"ID"`

## 7. `authStatus(credentials, nowMs)`

`credentials: { accessToken: string; expiresAt?: number | null; refreshToken?: string | null } | null`. `expiresAt` is in **seconds** since the Unix epoch; `nowMs` is in **milliseconds**.

Returns `{ state: "logged-out" | "valid" | "refresh" | "expired", header: string | null, maskedToken: string | null }`.

- `logged-out`: `credentials` is `null` or `accessToken` is empty. Both other fields are `null`.
- `valid`: `expiresAt` is absent or `null`, or more than 60 seconds remain.
- Otherwise `refresh` if `refreshToken` is a non-empty string, else `expired`.
- `header` is `"Bearer <accessToken>"` when `valid`, else `null`.
- When logged in, `maskedToken` is the first 4 characters, `****`, and the last 4 if the token is longer than 8 characters; otherwise just `****`.

Examples:

- `authStatus({ accessToken: "abcd1234wxyz" }, 0)` → `{ state: "valid", header: "Bearer abcd1234wxyz", maskedToken: "abcd****wxyz" }`
- `authStatus({ accessToken: "short", expiresAt: 100, refreshToken: "r" }, 40000)` → `{ state: "refresh", header: null, maskedToken: "****" }`
