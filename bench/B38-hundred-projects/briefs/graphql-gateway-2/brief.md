# GraphQL gateway core: cache keys, cache policy, limits, and result assembly

Create `src/index.ts` (TypeScript). You may add other files under `src/`, but every entry point below must be exported from `src/index.ts`. Use only the language's standard library. All functions are pure: they take values and return values, and must not modify their arguments.

A **path** is an array of strings (field names) and numbers (list indexes), for example `["me", "orders", 0, "total"]`.

## 1. `cacheKey(request, scope?)`

```ts
cacheKey(
  request: { query: string; variables?: Record<string, unknown>; operationName?: string | null },
  scope?: string | null
): string
```

Returns the response-cache key: exactly the string `JSON.stringify([normalizedQuery, operationName, variables, scope])`.

- `operationName` and `scope` are `null` when not supplied.
- `variables` is `{}` when not supplied. Otherwise the keys of every object, at every depth, appear in ascending code-unit order (the default string sort). Array order is kept. Object properties whose value is `undefined` are left out; `undefined` array elements become `null`. Values are JSON values or `undefined` only. Variable names and object keys are never integer-like strings such as `"1"`.

**Query normalization.** Queries contain only ordinary double-quoted strings (with backslash escapes such as `\"`), never block strings, and every string is terminated.

- The contents of string literals are kept exactly, including spaces, commas and `#`.
- Outside strings, `#` starts a comment that runs to the end of the line (or of the query).
- Outside strings, spaces, tabs, line breaks (`\r`, `\n`), commas and comments are *ignored text*. Each maximal run of ignored text is replaced by a single space if the character just before it and the character just after it are both *word characters*; otherwise it is removed. So leading and trailing ignored text is always removed.
- Word characters are ASCII letters, digits, `_`, `-` and `"`.

Examples:

- `cacheKey({ query: "query  Q {\n  user(id: 1) { name, age } # c\n}" })` returns `'["query Q{user(id:1){name age}}",null,{},null]'`
- `cacheKey({ query: '{ f(s: "a, #b") }', variables: { b: 1, a: { d: undefined, c: [2, 1] } }, operationName: "X" }, "u1")` returns `'["{f(s:\\"a, #b\\")}","X",{"a":{"c":[2,1]},"b":1},"u1"]'` (written as a JavaScript single-quoted literal)

## 2. `cachePolicy(hints, defaultMaxAge)`

```ts
cachePolicy(
  hints: { maxAge?: number; scope?: "PUBLIC" | "PRIVATE" }[],
  defaultMaxAge: number
): { maxAge: number; scope: "PUBLIC" | "PRIVATE"; header: string }
```

Combines the cache hints of all fields in a response. Ages are non-negative integers (seconds).

- A hint without `maxAge` counts as having `defaultMaxAge`.
- The result `maxAge` is the smallest over all hints. With no hints at all it is `0`.
- `scope` is `"PRIVATE"` if any hint says `"PRIVATE"`, otherwise `"PUBLIC"`.
- `header` is `"no-store"` when `maxAge` is `0`; otherwise `"max-age=N, public"` or `"max-age=N, private"` according to the scope.

Examples:

- `cachePolicy([{ maxAge: 60 }, { maxAge: 30, scope: "PRIVATE" }], 100)` returns `{ maxAge: 30, scope: "PRIVATE", header: "max-age=30, private" }`
- `cachePolicy([{ maxAge: 60 }, {}], 0)` returns `{ maxAge: 0, scope: "PUBLIC", header: "no-store" }`

## 3. `checkLimits(fields, limits)`

```ts
type Field = { name: string; weight?: number; listSize?: number; children?: Field[] };

checkLimits(
  fields: Field[],
  limits: { maxDepth: number; maxCost: number }
): { depth: number; cost: number; violations: ("DEPTH" | "COST")[] }
```

Measures an operation, given as its top-level selected fields.

- Any field whose name starts with `__` (introspection) is ignored completely, together with everything under it.
- `depth` is the number of fields on the longest chain from a top-level field downwards. A top-level field with no children has depth 1. With no counted fields it is 0.
- The cost of a field is `weight + listSize × (sum of the costs of its children)`. `weight` defaults to 1 and `listSize` defaults to 1. `listSize` multiplies only the children, never the field's own weight. `0` is a valid value for both. `cost` is the sum over the top-level fields.
- `violations` contains `"DEPTH"` if `depth` is strictly greater than `maxDepth`, and `"COST"` if `cost` is strictly greater than `maxCost`, in that order.

Examples:

- `checkLimits([{ name: "users", listSize: 10, children: [{ name: "id" }, { name: "posts", weight: 2, listSize: 5, children: [{ name: "title" }] }] }], { maxDepth: 2, maxCost: 100 })` returns `{ depth: 3, cost: 81, violations: ["DEPTH"] }`
- `checkLimits([{ name: "a" }, { name: "__schema", children: [{ name: "types" }] }], { maxDepth: 1, maxCost: 0 })` returns `{ depth: 1, cost: 1, violations: ["COST"] }`

## 4. `mergeEntities(parents, entities, options)`

```ts
type Obj = Record<string, unknown>;

mergeEntities(
  parents: (Obj | null)[],
  entities: (Obj | null)[],
  options: { keyFields: string[]; fields: string[] }
): (Obj | null)[]
```

Joins objects fetched from one service (`parents`) with extra data fetched from another (`entities`).

- If `keyFields` is empty, throw an `Error`.
- The result has the same length and order as `parents`. A `null` parent stays `null`.
- A parent matches an entity when, for every name in `keyFields`, both have a value that is not `null` or `undefined` and the two values are strictly equal (`===`, so `1` does not match `"1"`). Key values are strings, finite numbers or booleans. Keys made of several fields must not be confused by their text: `("a|b", "c")` is different from `("a", "b|c")`.
- `null` entities are ignored. If several entities have the same key, the first one wins.
- Each non-null result is a copy of the parent with every name in `fields` set from the matching entity, overwriting any existing value. A field is set to `null` if the entity lacks it (or has `undefined`), or if no entity matches. Other entity properties are not copied.

Examples:

- `mergeEntities([{ id: "1" }, { id: "2" }, null], [{ id: "1", name: "Ann", extra: true }], { keyFields: ["id"], fields: ["name"] })` returns `[{ id: "1", name: "Ann" }, { id: "2", name: null }, null]`
- `mergeEntities([{ sku: "x", region: "eu", price: 0 }], [{ sku: "x", region: "us", price: 5 }, { sku: "x", region: "eu", price: 7 }], { keyFields: ["sku", "region"], fields: ["price"] })` returns `[{ sku: "x", region: "eu", price: 7 }]`

## 5. `remapErrors(errors, context)`

```ts
type Path = (string | number)[];
type GatewayError = { message: string; path?: Path; extensions?: Record<string, unknown> };

remapErrors(
  errors: GatewayError[],
  context: { service: string; targets: Path[][] }
): GatewayError[]
```

A service was asked for a batch of entities under the root field `_entities`. `targets[i]` lists every place in the gateway response that needs the `i`-th entity (more than one when duplicate lookups were combined). This rewrites the service's errors into gateway errors.

- An error whose path is `["_entities", i, ...rest]`, where `i` is an integer number with `0 <= i < targets.length` and `targets[i]` is not empty, produces one error for each path in `targets[i]`, in order, with path `[...target, ...rest]`.
- Every other error (no path, a different first segment, no valid index, or an empty target list) produces exactly one error with **no `path` property**.
- Every output error has the same `message`, and `extensions` equal to the original extensions (if any) plus `service: context.service`, which replaces any existing `service` entry.
- Output errors have only the properties `message`, `path` (when applicable) and `extensions`. The order of the input errors is kept.

Examples:

- `remapErrors([{ message: "boom", path: ["_entities", 0, "name"] }], { service: "users", targets: [[["me"], ["orders", 2, "buyer"]]] })` returns `[{ message: "boom", path: ["me", "name"], extensions: { service: "users" } }, { message: "boom", path: ["orders", 2, "buyer", "name"], extensions: { service: "users" } }]`
- `remapErrors([{ message: "down", path: ["_entities", 5], extensions: { code: "X" } }], { service: "users", targets: [[["me"]]] })` returns `[{ message: "down", extensions: { code: "X", service: "users" } }]`

## 6. `completeResult(data, fields)`

```ts
type Shape = { name: string; nonNull?: boolean; list?: boolean; itemNonNull?: boolean; children?: Shape[] };

completeResult(
  data: Record<string, unknown> | null,
  fields: Shape[]
): { data: Record<string, unknown> | null; errors: { message: string; path: Path }[] }
```

Shapes the merged service data into the final response, following the client's selection and GraphQL's null rules.

- If `data` is `null`, return `{ data: null, errors: [] }`.
- Each output object contains exactly the selected fields, in selection order. Other properties are dropped.
- `nonNull` applies to the field itself (for a list field, to the list). `list` marks a single-level list, and `itemNonNull` applies to its items. `children` marks an object type (for a list field, the type of its items).
- A missing or `undefined` value counts as `null`.
- A value of the wrong kind also counts as `null`: a non-array for a list field, or anything that is not a non-array object where an object (with `children`) is expected. Leaf values (no `children`) are passed through unchanged.
- When a `null` lands in a non-null position (a `nonNull` field, or an item of an `itemNonNull` list), record the error `{ message: "Cannot return null for non-nullable field at P", path }`, where `path` is the path of that position and `P` is the path joined with `.`. The null then propagates to the parent: the enclosing object or list becomes `null`, and continues upwards until it reaches a nullable position. If it reaches the top, the result `data` is `null`.
- Propagation itself records no further errors. All fields and items inside an object or list that exists in the input are still examined after a failure, even if that object or list will end up `null`, so every originating null is reported. Nothing is examined beneath a value that is itself `null`. Errors are ordered depth-first, following selection order and list order.

Examples:

- `completeResult({ me: { name: "A", secret: 1 } }, [{ name: "me", children: [{ name: "name" }, { name: "age" }] }])` returns `{ data: { me: { name: "A", age: null } }, errors: [] }`
- `completeResult({ users: [{ id: "1" }, {}] }, [{ name: "users", list: true, itemNonNull: true, children: [{ name: "id", nonNull: true }] }])` returns `{ data: { users: null }, errors: [{ message: "Cannot return null for non-nullable field at users.1.id", path: ["users", 1, "id"] }] }`
