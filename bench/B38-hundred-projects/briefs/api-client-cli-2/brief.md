# Core request and response logic for a web-service CLI

Create `src/index.ts` (TypeScript) exporting the six functions below. Use only the standard library. All functions are pure: no network, files, environment access or clock reads. Anything external arrives as an argument. The code must run under Node's built-in TypeScript type stripping (no enums, namespaces or parameter properties). Do not mutate arguments.

## 1. `buildUrl(base, path, pathParams, query): string`

- `base: string` (e.g. `https://api.example.com/v1`, never contains `?` or `#`), `path: string`, `pathParams: Record<string, string | number>`, `query: Record<string, string | number | boolean | Array<string | number | boolean> | null | undefined>`.
- Remove all trailing `/` from `base` and all leading `/` from `path`, then join them with exactly one `/`. If the remaining path is empty, no `/` is added. Other slashes are left as they are.
- Each `{name}` in `path` is replaced by the encoded value of `pathParams[name]`. If it is missing or is the empty string, throw an `Error` whose message contains the name. `0` is a valid value. Unused path params are ignored.
- Encoding (path values, query keys and query values): every character except `A-Z a-z 0-9 - _ . ! ~ * ' ( )` is percent-encoded from its UTF-8 bytes with uppercase hex. So a space is `%20` and `/` is `%2F`.
- Query entries appear in the object's key order as `key=value`, joined by `&`. An array repeats the key once per element, in order. `null`, `undefined` and empty arrays are omitted. `false`, `0` and `""` are kept (`""` gives `key=`).
- Add `?` only if at least one entry remains.

Examples:
- `buildUrl("https://api.example.com/v1/", "/users/{id}/repos", { id: "a b/c" }, { page: 2, tag: ["x", "y"], q: undefined })` → `"https://api.example.com/v1/users/a%20b%2Fc/repos?page=2&tag=x&tag=y"`
- `buildUrl("https://api.example.com", "search", {}, { q: "a&b", all: false, empty: "" })` → `"https://api.example.com/search?q=a%26b&all=false&empty="`

## 2. `parseLinkHeader(header): Record<string, string>`

Parses a pagination `Link` header (`header: string | null | undefined`) into a map from relation name to URL.

- The header is a comma-separated list of entries. Each is `<url>` followed by zero or more `; name=value` parameters. Whitespace around entries, `;` and `=` is ignored.
- The URL is everything between `<` and `>`, and may contain commas and semicolons.
- A value may be bare or in double quotes. Quoted values may contain commas and semicolons, but never a double quote.
- Parameter names are case-insensitive. Only `rel` matters. Its value may hold several space-separated relations, each of which maps to that URL. Relation names are lowercased in the result.
- If a relation occurs more than once, the first occurrence wins.
- Entries without `rel` are ignored. An entry that does not start with `<` is ignored, up to the next comma.
- A missing or empty header gives `{}`.

Examples:
- `parseLinkHeader('<https://a.test/i?page=2>; rel="next", <https://a.test/i?page=9>; rel="last"')` → `{ next: "https://a.test/i?page=2", last: "https://a.test/i?page=9" }`
- `parseLinkHeader('<https://a.test/i?ids=1,2>; title="x, y"; REL=Prev')` → `{ prev: "https://a.test/i?ids=1,2" }`

## 3. `retryDelay(request): number | null`

`request` is `{ method: string; status: number; attempt: number; headers: Record<string, string>; nowMs: number }`. `headers` are the response headers. `attempt` is the number of attempts already made (1 after the first). Returns the milliseconds to wait before retrying, or `null` for no retry.

- At most 4 attempts are made in total: if `attempt >= 4`, return `null`.
- Status 429 is retried for any method. Statuses 502, 503 and 504 are retried only for `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` (method is case-insensitive). No other status is retried.
- The `Retry-After` header (name case-insensitive, value trimmed) takes priority:
  - digits only: that many seconds;
  - a date in the form `Wed, 21 Oct 2015 07:28:00 GMT`: the time from `nowMs` until then, or 0 if it is past.
- If the delay from `Retry-After` is more than 60000 ms, return `null`. Exactly 60000 is allowed.
- If the header is absent or in any other form, the delay is `500 * 2^(attempt - 1)`.

Examples:
- `retryDelay({ method: "GET", status: 503, attempt: 3, headers: {}, nowMs: 0 })` → `2000`
- `retryDelay({ method: "POST", status: 429, attempt: 1, headers: { "retry-after": "7" }, nowMs: 0 })` → `7000`

## 4. `authState(credentials, envToken, nowMs)`

Decides how to authenticate the next request. `credentials` is `{ accessToken?: string; expiresAt?: number; refreshToken?: string } | null`, where `expiresAt` is in Unix **seconds**. `envToken` is `string | undefined`, and `nowMs` is in milliseconds.

Returns the first that applies:

1. `envToken`, trimmed, is non-empty: `{ action: "use", token: <trimmed envToken>, source: "env" }`.
2. There is a non-empty stored `accessToken`, and either `expiresAt` is undefined or it is **more than** 60 seconds after now: `{ action: "use", token: accessToken, source: "stored" }`.
3. There is a non-empty `refreshToken`: `{ action: "refresh", refreshToken }`.
4. Otherwise: `{ action: "login" }`.

The result has exactly the properties shown.

Examples:
- `authState({ accessToken: "abc", expiresAt: 2000 }, undefined, 1000000)` → `{ action: "use", token: "abc", source: "stored" }`
- `authState({ accessToken: "abc", expiresAt: 1030, refreshToken: "r1" }, "  ", 1000000)` → `{ action: "refresh", refreshToken: "r1" }`

## 5. `describeError(status, body): { message: string; exitCode: number }`

Turns a failed response (`status: number`, raw `body: string`) into what the CLI prints and exits with.

Exit code: 401 and 403 → 3; 404 → 4; 429 → 5; any other 4xx → 2; 5xx → 6; anything else → 1.

Finding the detail text:
- If `body` parses as JSON and is an object (not an array), take the first of these that is a string that is non-empty after trimming: `error.message` (when `error` is an object), `error`, `message`, `detail`. If none qualifies and `errors` is an array, collect each element that is a non-blank string, or an object with a non-blank string `message`; trim each and join with `"; "`. Other elements are skipped.
- JSON that is not an object, or an object yielding nothing, has no detail.
- If `body` is not valid JSON, the detail is its first line that is non-blank, trimmed. If that line starts with `<` (an HTML page), there is no detail.
- If the detail is longer than 200 characters, keep the first 199 and append `…` (U+2026).

The message is `HTTP <status>: <detail>`, or `HTTP <status>` with no detail. For status 401 only, then append ` (run `` `login` `` to authenticate)`, with backticks around `login`.

Examples:
- `describeError(404, '{"error":{"message":"No such repo"}}')` → `{ message: "HTTP 404: No such repo", exitCode: 4 }`
- `describeError(401, "")` → `` { message: "HTTP 401 (run `login` to authenticate)", exitCode: 3 } ``

## 6. `selectFields(records, fields): { columns: string[]; rows: unknown[][] }`

Implements a `--fields` option that picks columns for table or JSON output. `records` is `Array<Record<string, unknown>>` and `fields` is a string such as `"id,owner.name"`.

- Split `fields` on commas, trim each, drop empty ones, and remove duplicates (keeping the first). The result is `columns`.
- Throw an `Error` if no field remains, or if a field has an empty dot-separated segment (e.g. `a..b`, `.a`).
- Each field is a dot path. A segment names an own property of an object. On an array, a segment made of digits is a zero-based index; any other segment on an array is missing. Stepping into a string, number, boolean or `null` is missing.
- `rows` has one array per record, with values in column order. A missing value is `null`. Found values are returned unchanged.
- If `records` is non-empty and some field is missing from **every** record, throw an `Error` whose message contains that field. A value that is present but `null` is not missing. With no records, return the columns and `rows: []`.

Examples:
- `selectFields([{ id: 1, owner: { name: "ann" } }, { id: 2 }], "id, owner.name")` → `{ columns: ["id", "owner.name"], rows: [[1, "ann"], [2, null]] }`
- `selectFields([{ tags: ["a", "b"] }], "tags.1,tags,tags.1")` → `{ columns: ["tags.1", "tags"], rows: [["b", ["a", "b"]]] }`
