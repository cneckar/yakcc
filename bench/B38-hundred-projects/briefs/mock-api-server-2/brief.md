# Mock API server core: choosing and shaping the fake response

Implement the pure logic a mock API server uses once it knows which endpoint was called. Create `src/index.ts` (you may add other files under `src/`) and export the six functions below from it. Use only the TypeScript/JavaScript standard library. There is no HTTP, file access, clock or randomness: every function takes values and returns values, and none may modify its arguments.

"JSON value" means null, boolean, number, string, array or plain object.

## 1. `parsePrefer(header: string | undefined): Preferences`

`Preferences` is `{ code?: number; example?: string; delay?: number; dynamic?: boolean }`. It reads a `Prefer` request header that clients use to steer the mock.

- The header is a list of items separated by commas (a comma always separates, even inside quotes). Each item is `key=value` or just `key`, split at the first `=`. Whitespace around keys and values is ignored.
- Keys are case-insensitive. If a value is wrapped in double quotes, remove that one pair of quotes.
- `code`: exactly three digits, from 100 to 599; returned as a number.
- `example`: any non-empty string, case preserved.
- `delay`: one or more digits (milliseconds); returned as a number.
- `dynamic`: `true` or `false` (lowercase only); a bare `dynamic` with no `=` means `true`.
- Unknown keys and invalid values are ignored. If a key occurs more than once, the first occurrence with a valid value wins.
- The result has only the keys that were set (no keys holding `undefined`). A missing or empty header gives `{}`.

Examples:
- `parsePrefer('code=404, example="not found"')` → `{ code: 404, example: "not found" }`
- `parsePrefer('Dynamic, delay=250, code=99, foo=1')` → `{ dynamic: true, delay: 250 }`

## 2. `negotiate(accept: string | undefined, available: string[]): string | null`

Picks which of the available media types (each a plain `type/subtype`) to serve for an `Accept` header.

- If `available` is empty, return `null`. Otherwise, if `accept` is missing or blank, return the first available type.
- `accept` is a comma-separated list of ranges: `type/subtype`, `type/*` or `*/*`, each optionally followed by `;name=value` parameters. Whitespace around the parts is ignored. Matching and parameter names are case-insensitive.
- The `q` parameter is the quality, default 1. A valid `q` is `0` or `1`, optionally followed by a dot and up to three digits, and no greater than 1. An entry with an invalid `q` is ignored entirely. Other parameters are ignored.
- Entries without a `/`, and entries of the form `*/subtype`, are ignored.
- Each available type takes its quality from the most specific range that matches it (exact, then `type/*`, then `*/*`); among equally specific matches the first listed counts. A type with no match, or quality 0, is not acceptable.
- Return the acceptable type with the highest quality. Break ties by the more specific matching range, then by position in `available`. Return the string exactly as written in `available`.
- If nothing is acceptable (including a non-blank header with no usable entries), return `null`.

Examples:
- `negotiate("text/*;q=0.5, application/json", ["text/html", "application/json"])` → `"application/json"`
- `negotiate("application/json;q=0, */*", ["application/json", "text/plain"])` → `"text/plain"`

## 3. `exampleFromSchema(schema: Schema): unknown`

Builds a deterministic example body from a small JSON-Schema-like object. `Schema` is a plain object that may have: `$ref`, `definitions`, `example`, `default`, `const`, `enum`, `oneOf`, `anyOf`, `type`, `format`, `minLength`, `maxLength`, `minimum`, `maximum`, `items`, `minItems`, `maxItems`, `properties`.

For each schema (including nested ones) apply the first rule that fits:

1. `$ref`: it has the form `#/definitions/Name` and refers to `definitions.Name` of the **root** schema; other keys beside `$ref` are ignored. An unknown name throws an `Error`. If that name is already being expanded further up the current branch (recursion), the result is `null`. The same name used in separate sibling places is expanded each time.
2. The key `example` is present: return its value (even if it is `null`, `0` or `false`). Then likewise for `default`, then `const`.
3. A non-empty `enum`: its first element.
4. A non-empty `oneOf`, otherwise a non-empty `anyOf`: the example of its first member.
5. Otherwise go by `type`. Without `type`, a schema with `properties` is an object, one with `items` is an array, and anything else gives `null`.

Types:
- `string`: with `format` `date-time` → `"2000-01-01T00:00:00Z"`, `date` → `"2000-01-01"`, `uuid` → `"00000000-0000-0000-0000-000000000000"`, `email` → `"user@example.com"`; length limits do not apply to these. Any other string starts as `"string"`. If it is shorter than `minLength`, repeat `string` and cut to exactly `minLength` characters. If it is longer than `maxLength`, cut to `maxLength`.
- `integer` / `number`: `minimum` if given; otherwise `maximum` if it is given and below 0; otherwise `0`.
- `boolean`: `true`. `null`: `null`.
- `array`: without `items`, `[]`. Otherwise the item count is `minItems` or 1, whichever is larger, then limited to `maxItems` if given. Each element is the example of `items`.
- `object`: one key for every entry in `properties`, each with its example; no `properties` gives `{}`.

Examples:
- `exampleFromSchema({ type: "object", properties: { id: { type: "integer", minimum: 5 }, tag: { type: "string", minLength: 8 } } })` → `{ id: 5, tag: "stringst" }`
- `exampleFromSchema({ $ref: "#/definitions/Node", definitions: { Node: { type: "object", properties: { next: { $ref: "#/definitions/Node" } } } } })` → `{ next: null }`

## 4. `renderTemplate(template: unknown, context: Record<string, unknown>): unknown`

Fills placeholders in a JSON fixture with request data.

- Walk the template: arrays and objects are rebuilt with their elements and values rendered (object keys are left as they are); numbers, booleans and null are returned unchanged.
- A placeholder is `{{path}}`, with optional whitespace inside the braces. `path` is one or more dot-separated segments made of letters, digits, `_` or `-`. Anything else (such as `{{}}` or `{{a b}}`) is ordinary text.
- A path is looked up from `context`. A segment can step into a plain object (own properties only) or into an array (a decimal index such as `0` or `2`). Nothing else can be stepped into, so `length` of a string or array does not resolve. A missing value, or `undefined`, is unresolved.
- If a string is exactly one placeholder and nothing else (no surrounding characters, not even spaces), the result is the looked-up value with its type kept; unresolved gives `null`.
- Otherwise each placeholder is replaced inside the string: strings as they are, numbers, booleans and null as text (`null` → `"null"`), arrays and objects as compact JSON, unresolved as an empty string.
- Inserted values are not scanned again for placeholders.

Examples:
- `renderTemplate({ id: "{{params.id}}", msg: "User {{ params.id }}!" }, { params: { id: 7 } })` → `{ id: 7, msg: "User 7!" }`
- `renderTemplate(["{{body.tags.1}}", "x={{nope}};", "{{nope}}"], { body: { tags: ["a", "b"] } })` → `["b", "x=;", null]`

## 5. `pickFromSequence<T>(steps: { response: T; times?: number }[], callIndex: number, mode: "stick" | "cycle" | "exhaust"): T | null`

Serves scripted response sequences (for example, fail twice then succeed). `callIndex` is the zero-based number of earlier calls to this endpoint.

- Each step covers `times` consecutive calls (default 1), in order.
- After all steps are used up: `stick` keeps returning the last step's response, `cycle` starts again from the first step, `exhaust` returns `null`.
- Throw a `RangeError` if `callIndex` is not a non-negative integer, or if any step's `times` is given and is not a positive integer (even a step that would not be reached).
- With valid arguments, an empty `steps` gives `null`.

Examples (with `s = [{ response: "fail", times: 2 }, { response: "ok" }]`):
- `pickFromSequence(s, 1, "stick")` → `"fail"`; `pickFromSequence(s, 9, "stick")` → `"ok"`
- `pickFromSequence(s, 3, "cycle")` → `"fail"`; `pickFromSequence(s, 3, "exhaust")` → `null`

## 6. `redactExchange(exchange: Exchange, rules: Rules): Exchange`

Scrubs secrets from a recorded request/response pair before it is saved as a fixture.

- `Exchange` is `{ request: { method: string; url: string; headers: Record<string, string>; body?: unknown }; response: { status: number; headers: Record<string, string>; body?: unknown } }`.
- `Rules` is `{ headers?: string[]; queryParams?: string[]; bodyKeys?: string[] }`.
- Every redacted value becomes the string `"[REDACTED]"`.
- `headers`: names match case-insensitively, in both request and response; the header keeps its original spelling.
- `queryParams`: applies to the query string of `request.url` (after the first `?`, before any `#`). Parameters are separated by `&`; the name is the part before the first `=`, compared exactly and case-sensitively, with no percent-decoding. The text after `=` (even if empty) is replaced by `[REDACTED]`, not encoded. Every repeat is redacted. A parameter without `=` is unchanged. Everything else in the URL stays exactly as it was.
- `bodyKeys`: in both bodies, any object key matching case-insensitively, at any depth (including objects inside arrays), has its whole value replaced, whatever its type. Bodies that are strings or other non-containers are unchanged, and a missing `body` stays missing (no `body` key is added).

Examples:
- With rules `{ queryParams: ["token"] }`, a request URL `/a?token=abc&x=1#top` becomes `/a?token=[REDACTED]&x=1#top`; the rest of the exchange is unchanged.
- With rules `{ headers: ["authorization"], bodyKeys: ["password"] }`, the exchange `{ request: { method: "POST", url: "/login", headers: { Authorization: "Bearer z" }, body: { user: "a", Password: "p" } }, response: { status: 200, headers: {} } }` becomes `{ request: { method: "POST", url: "/login", headers: { Authorization: "[REDACTED]" }, body: { user: "a", Password: "[REDACTED]" } }, response: { status: 200, headers: {} } }`.
