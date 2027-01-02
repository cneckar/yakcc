# Mock API server: the core logic

Build the pure logic behind a mock API server, which serves fake responses from a specification or recorded fixtures. There is no HTTP server, file access, clock or randomness: every function takes values and returns values.

Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use TypeScript with only the standard library. The code is run directly by Node 22 with type stripping, so use `.ts` extensions in relative imports, `import type` for type-only imports, and no `enum`, `namespace` or constructor parameter properties.

Objects you return must be ordinary objects (as made by `{}`), not class instances or null-prototype objects. Functions must not mutate their arguments. Inputs have the declared types; you need not validate them unless a rule says so.

"Percent-decoding" below means decoding `%XX` sequences as UTF-8. If a piece of text cannot be decoded (for example `100%` or `%zz`), keep that whole piece as it was.

## 1. `parseRequestUrl(url: string): { path: string; query: Record<string, string[]> }`

Splits a request target such as `/users?page=2` into path and query.

- Anything from the first `#` onwards is discarded.
- The path is everything before the first `?`, returned exactly as written (not decoded).
- The rest is split on `&`; empty pieces are ignored. Each piece is split at its first `=`; a piece with no `=` has the value `""`.
- In both names and values, `+` becomes a space and then percent-decoding is applied (each name and each value separately).
- Every name maps to an array of its values in order of appearance. With no query, `query` is `{}`.

Examples:

- `parseRequestUrl("/users?tag=a&tag=b+c&flag#top")` → `{ path: "/users", query: { tag: ["a", "b c"], flag: [""] } }`
- `parseRequestUrl("/a%20b?q=x%3Dy=z&&bad=100%")` → `{ path: "/a%20b", query: { q: ["x=y=z"], bad: ["100%"] } }`

## 2. `matchPath(pattern: string, path: string): Record<string, string> | null`

Matches a request path (no query string) against a route pattern.

- Both are split on `/` and empty segments are dropped, so leading, trailing and repeated slashes do not matter.
- A pattern segment `:name` matches exactly one path segment and captures it under `name`.
- A pattern segment `*`, which only appears last, matches all remaining path segments, including none. They are captured under the key `*`, joined with `/` (`""` if none).
- Any other pattern segment is a literal and must equal the path segment, case-sensitively.
- Each path segment is percent-decoded after splitting, both for comparing with literals and for captured values.
- Returns the captures (`{}` if there are none), or `null` if the path does not match.

Examples:

- `matchPath("/users/:id", "/users/a%2Fb/")` → `{ id: "a/b" }`
- `matchPath("/files/*", "/files/x/y.txt")` → `{ "*": "x/y.txt" }`

## 3. `findRoute(routes, method: string, path: string)`

`routes` is an array of `{ method: string; path: string }` objects (they may carry other properties). The `path` of a route is a pattern as in section 2. A route's `method` is a method name or `*`, meaning any method. Methods compare case-insensitively.

The result is one of:

- `{ status: "matched", route, params }`: `route` is the chosen object from the array (the same reference) and `params` is its `matchPath` result.
- `{ status: "method_not_allowed", allow }`: some routes match the path but none of them accepts the method. `allow` lists the methods of the path-matching routes, upper-cased, without duplicates, sorted alphabetically.
- `{ status: "not_found" }`: no route matches the path.

When several routes match both path and method, choose as follows:

1. Compare their patterns segment by segment from the left. At the first position where they differ in kind, a literal beats `:name`, which beats `*`. A pattern that has ended beats one that has a `*` at that position.
2. If the patterns are equal in kind throughout, a route naming the method beats a `*`-method route.
3. Otherwise the route earliest in the array wins.

Examples:

- With `routes = [{ method: "GET", path: "/users/:id" }, { method: "GET", path: "/users/me" }]`, `findRoute(routes, "get", "/users/me")` → `{ status: "matched", route: routes[1], params: {} }`
- With `routes = [{ method: "put", path: "/a" }, { method: "GET", path: "/a" }]`, `findRoute(routes, "DELETE", "/a")` → `{ status: "method_not_allowed", allow: ["GET", "PUT"] }`

## 4. `matchesRequest(conditions, request): boolean`

Decides whether a recorded fixture applies to a request.

- `conditions`: `{ query?: Record<string, string>; headers?: Record<string, string>; body?: unknown }`
- `request`: `{ query: Record<string, string[]>; headers: Record<string, string>; body?: unknown }`

All conditions that are present must hold; `{}` matches every request. Anything extra in the request is ignored.

- `query`: each listed name must be present in the request, and the expected value must be one of its values.
- `headers`: each listed header must be present. Header names compare case-insensitively; values must be exactly equal.
- `body` (checked only when `conditions.body` is not `undefined`) is a partial match, applied recursively:
  - an expected object requires an actual object (not `null`, not an array) that has every expected key, each value matching; extra keys are allowed;
  - an expected array requires an actual array of the same length, matching element by element under these same rules;
  - any other expected value, including `null`, must be strictly equal (`===`).

Examples:

- `matchesRequest({ query: { tag: "b" }, headers: { "X-Env": "test" } }, { query: { tag: ["a", "b"] }, headers: { "x-env": "test" } })` → `true`
- `matchesRequest({ body: { items: [{ id: 1 }] } }, { query: {}, headers: {}, body: { items: [{ id: 1 }, { id: 2 }] } })` → `false`

## 5. `renderTemplate(template: unknown, context): unknown`

Fills placeholders in a fixture body. `context` is `{ params: Record<string, string>; query: Record<string, string[]>; body?: unknown }`.

- `template` is a JSON-like value. Arrays and objects are processed recursively; object keys are left alone; non-string values are returned unchanged.
- A placeholder is `{{`, then one or more characters other than `{` and `}`, then `}}`. Whitespace just inside the braces is ignored.
- The content is a dot-separated path starting with `params`, `query` or `body`, such as `body.user.tags.0`. Objects are traversed by their own keys only, arrays by non-negative integer index only (so `length` does not resolve). A path of just the root gives that whole value.
- `query.<name>` means the **first** value of that query name.
- A path that leads nowhere, or starts with any other word, is unresolved.
- If a string consists of exactly one placeholder and nothing else, the result is the referenced value with its own type (number, object, `null`, ...), or `null` if unresolved.
- Otherwise each placeholder is replaced within the string: strings are inserted as they are, numbers and booleans in their usual text form, `null`, objects and arrays as compact JSON, and unresolved ones as `""`.
- Inserted text is not scanned again for placeholders.

Examples:

- With `context = { params: { id: "7" }, query: { page: ["2", "3"] }, body: { n: 5 } }`, `renderTemplate({ url: "/u/{{params.id}}?p={{ query.page }}", n: "{{body.n}}" }, context)` → `{ url: "/u/7?p=2", n: 5 }`
- With the same context, `renderTemplate(["{{body.missing}}", "x{{body.missing}}y", "got {{body}}"], context)` → `[null, "xy", "got {\"n\":5}"]`

## 6. `exampleFromSchema(schema, schemas?): unknown`

Generates a deterministic fake value from an OpenAPI-style schema object. `schemas` is a record of named schemas (default `{}`). The first rule that applies wins, at every level of nesting:

1. `$ref`: must have the form `#/components/schemas/<Name>`, and the result is the example for `schemas[<Name>]`. Throw an `Error` if the form is different or the name does not exist. If that name is already being expanded higher up on the same branch (recursion), the result is `null` at that point. Using the same name in sibling positions is not recursion.
2. An `example` property: its value (even if `null`, `false` or `0`).
3. A `default` property: its value (likewise).
4. A non-empty `enum`: its first entry.
5. A non-empty `oneOf`, or else a non-empty `anyOf`: the example for its first member.
6. Otherwise by `type`. If `type` is an array, use its first entry that is not `"null"`. If `type` is absent, a schema with `properties` is an `object` and one with `items` is an `array`.
   - `string`: by `format`: `date-time` → `"1970-01-01T00:00:00Z"`, `date` → `"1970-01-01"`, `email` → `"user@example.com"`, `uuid` → `"00000000-0000-0000-0000-000000000000"` (length limits are ignored for these four). Any other or no format gives `"string"`, padded at the end with `x` up to `minLength`, or cut down to `maxLength`.
   - `integer` and `number`: `0`, unless `minimum` is above 0 (then `minimum`) or `maximum` is below 0 (then `maximum`).
   - `boolean`: `true`. `null`: `null`.
   - `array`: without `items`, `[]`. With `items`, as many item examples as `minItems` (default 1), but no more than `maxItems`.
   - `object`: an object with an example for every entry in `properties` (`{}` if there are none).
   - anything else, or no type at all: `null`.

Examples:

- `exampleFromSchema({ type: "object", properties: { id: { type: "integer", minimum: 1 }, tags: { type: "array", items: { type: "string", maxLength: 3 } } } })` → `{ id: 1, tags: ["str"] }`
- `exampleFromSchema({ $ref: "#/components/schemas/Node" }, { Node: { type: "object", properties: { next: { $ref: "#/components/schemas/Node" } } } })` → `{ next: null }`

## 7. `nextResponse(responses, callIndex: number, mode?: "stick" | "cycle")`

Picks the response for a route that returns a sequence (for example fail twice, then succeed). `responses` is an array of objects, each optionally with `repeat` (a positive integer, default 1): the number of consecutive calls it serves. `callIndex` counts earlier calls, starting at 0.

- Returns the element (the same reference) that serves that call.
- Once the sequence is used up, `"stick"` (the default) keeps returning the last element, and `"cycle"` starts again from the beginning, honouring `repeat` again.
- Throws a `RangeError` if `responses` is empty, or if `callIndex` is not a non-negative integer.

Examples:

- With `r = [{ status: 500, repeat: 2 }, { status: 200 }]`, `nextResponse(r, 1)` → `r[0]`, and `nextResponse(r, 9)` → `r[1]`
- With the same `r`, `nextResponse(r, 3, "cycle")` → `r[0]`, and `nextResponse(r, 5, "cycle")` → `r[1]`
