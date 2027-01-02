# The core logic of a GraphQL gateway

A gateway exposes one schema composed from several internal services. Implement its core logic as pure functions in TypeScript. Create `src/index.ts` and export the entry points below (you may add other files under `src/`). Use only the standard library. Nothing here touches the network or reads the clock: time is passed in as a number of seconds. Inputs are well-typed; only the errors described below need handling.

The code is run directly by Node's TypeScript type stripping, so use only erasable syntax (no `enum`, no parameter properties) and write relative imports with the `.ts` extension.

## Shared types

```ts
type ServiceSchema = { name: string; types: Record<string, Record<string, string>> }; // type -> field -> type string, e.g. "[User!]!"
type Schema = { types: Record<string, Record<string, { type: string; services: string[] }>> };
type Selection = { name: string; alias?: string; selections?: Selection[] };
type Fetch = { service: string; parentType: string; path: string[]; selections: Selection[]; then: Fetch[] };
```

## 1. `composeSchema(services: ServiceSchema[])`

Returns `{ ok: true, schema: Schema }` or `{ ok: false, conflicts: string[] }`.

- The composed schema holds every type and field of every service. Each field records its type string and the names of the services that declare it, in the order the services were given.
- A field of `Query` or `Mutation` may be declared by only one service. Declaring it in two or more is a conflict, even with identical type strings.
- A field of any other type may be declared by several services if the type strings are exactly equal; otherwise it is a conflict.
- Each conflict is reported once as `"Type.field"`, and the list is sorted in ascending string order.
- Two services with the same name make the function throw an `Error`.
- An empty list gives `{ ok: true, schema: { types: {} } }`.

Examples:

```
composeSchema([{name:"a",types:{User:{id:"ID!"}}}, {name:"b",types:{User:{id:"ID!"}}}])
→ {ok:true, schema:{types:{User:{id:{type:"ID!",services:["a","b"]}}}}}

composeSchema([{name:"a",types:{Query:{me:"User"}}}, {name:"b",types:{Query:{me:"User"}}}])
→ {ok:false, conflicts:["Query.me"]}
```

## 2. `planQuery(schema: Schema, operation: "query" | "mutation", selections: Selection[]): Fetch[]`

Splits an operation into fetches against services.

- Root fields belong to type `Query` or `Mutation`, according to `operation`. Each goes to the service that owns it. Root fetches have `path: []` and that root type as `parentType`.
- For a query there is one root fetch per service, ordered by each service's first appearance; fields keep their document order within it. For a mutation, order of execution matters: only *consecutive* root fields of the same service share a fetch, so one service may appear several times.
- A selection with `selections` is an object field. Its children belong to the named type of the field (the type string without `[`, `]` and `!`).
- A child is resolved by the same service as its parent if that service is among the child's owners. Otherwise it moves to the first of its owners. `__typename` is always resolved by the parent's service and need not be in the schema. (It is never used as a root field.)
- For each object selection, the children that move to one service form one dependent fetch: `parentType` is the object's named type, and `path` is the list of response keys (alias if present, otherwise name) from the root of the operation down to that object. List types add nothing to the path. Separate object selections never share a fetch.
- When any child of an object moves away, the parent service's selection for that object gets `{ name: "id" }` appended at the end, unless it already keeps a selection named `id` with no alias. `id` is added this way even if the schema does not list it.
- The rules apply recursively inside dependent fetches, with the dependent fetch's service as the parent service.
- A fetch's `then` holds the dependent fetches that arise from its own selections, at any depth (those arising inside a dependent fetch's selections belong to that fetch's `then`). Order: for a given object, first the fetches for its own moved children (by each target service's first appearance among them), then those arising deeper inside the children it keeps, in document order.
- In output selections, include `alias` and `selections` only when the input selection has them. A fetch with no dependents has `then: []`.
- A selected field (other than `__typename`) that is not in the schema makes the function throw an `Error` with message `Unknown field Type.field`.

Examples, with a schema `s` where `Query.me: "User"` and `User.name: "String"` are owned by `users`, `User.reviews: "[Review!]!"` and `Review.body: "String"` by `reviews`, and `User.id` by both:

```
planQuery(s, "query", [{name:"me", selections:[{name:"name"}]}])
→ [{service:"users", parentType:"Query", path:[], selections:[{name:"me",selections:[{name:"name"}]}], then:[]}]

planQuery(s, "query", [{name:"me", alias:"viewer", selections:[{name:"reviews", selections:[{name:"body"}]}]}])
→ [{service:"users", parentType:"Query", path:[],
    selections:[{name:"me", alias:"viewer", selections:[{name:"id"}]}],
    then:[{service:"reviews", parentType:"User", path:["viewer"],
           selections:[{name:"reviews", selections:[{name:"body"}]}], then:[]}]}]
```

## 3. Batching

### `planBatches<K extends string | number>(keys: K[], maxBatchSize: number): K[][]`

Removes duplicate keys (keeping first-appearance order; `1` and `"1"` are different keys) and cuts the result into consecutive batches of at most `maxBatchSize`. No keys gives `[]`. Throws `RangeError` if `maxBatchSize` is not a positive integer.

```
planBatches([3,1,3,2], 2) → [[3,1],[2]]
planBatches(["a","a"], 10) → [["a"]]
```

### `distributeResults(keys: (string|number)[], rows: Record<string, unknown>[], keyField: string): (Record<string, unknown> | null)[]`

Returns one element per requested key, in the order of `keys` (duplicates included): the first row whose `keyField` value is strictly equal to the key, or `null` if there is none.

```
distributeResults([2,1,2], [{id:1},{id:2}], "id") → [{id:2},{id:1},{id:2}]
distributeResults(["1"], [{id:1}], "id") → [null]
```

## 4. `cacheKey(service: string, query: string, variables?: Record<string, unknown>): string`

Returns `service + "|" + normalisedQuery + "|" + serialisedVariables`.

- Normalised query: every run of whitespace (spaces, tabs, newlines) becomes one space, and leading and trailing whitespace is removed. Text inside double-quoted string literals is left exactly as it is; within a literal, a backslash escapes the next character, so `\"` does not end it. Block strings (`"""`) do not occur.
- Serialised variables: JSON with no added whitespace, with object keys sorted in ascending string order at every depth. Arrays keep their order. Object properties whose value is `undefined` are omitted. Omitted `variables` serialise as `{}`. Values are otherwise JSON values.

```
cacheKey("users", "  { me {\n  name } } ") → 'users|{ me { name } }|{}'
cacheKey("a", "q", {b:1, a:{d:[2,1], c:null}}) → 'a|q|{"a":{"c":null,"d":[2,1]},"b":1}'
```

## 5. `cachePolicy(hints: { maxAge?: number; scope?: "PUBLIC" | "PRIVATE" }[], defaultMaxAge?: number)`

Combines the cache hints of all fields in a response into `{ maxAge: number, scope: "PUBLIC" | "PRIVATE", header: string }`.

- `maxAge` is the smallest over all hints, where a hint without `maxAge` counts as `defaultMaxAge` (0 if not given). With no hints at all it is 0.
- `scope` is `"PRIVATE"` if any hint is private, otherwise `"PUBLIC"`.
- `header` is `"no-store"` when `maxAge` is 0, otherwise `"max-age=N, public"` or `"max-age=N, private"`.

```
cachePolicy([{maxAge:60},{maxAge:30,scope:"PRIVATE"}]) → {maxAge:30, scope:"PRIVATE", header:"max-age=30, private"}
cachePolicy([{maxAge:60},{}]) → {maxAge:0, scope:"PUBLIC", header:"no-store"}
```

## 6. `createCache(maxEntries: number)`

Returns an in-memory response cache (`maxEntries` is a positive integer) with these methods:

- `set(key: string, value: unknown, ttl: number, now: number, tags?: string[]): void` — stores the value until `now + ttl`, replacing any previous value, expiry and tags for the key. If `ttl <= 0`, nothing is stored and any existing entry for the key is removed.
- `get(key: string, now: number): unknown` — the value, or `undefined` if absent or expired. An entry is expired when `now >=` its expiry time.
- `invalidate(tag: string, now: number): number` — removes every entry carrying the tag and returns how many of them had not yet expired.
- `size(now: number): number` — the number of unexpired entries.

When `set` adds a new key and the cache already holds `maxEntries` entries, expired entries are discarded first; if it is still full, the least recently used entry is evicted. An entry is "used" when it is `set` or successfully returned by `get`. Replacing an existing key evicts nothing. The values of `now` passed to one cache never decrease.

```
const c = createCache(2);
c.set("a",1,10,0); c.set("b",2,10,0); c.get("a",1); c.set("c",3,10,2);
c.get("b",3) → undefined
c.get("a",3) → 1

const d = createCache(5);
d.set("x",1,10,0,["User:1"]);
d.invalidate("User:1",5) → 1
d.size(5) → 0
```

## 7. `stitch(data: unknown, path: string[], entities: Record<string, unknown>[]): unknown`

Merges the results of a dependent fetch back into the response.

- Follow `path` from `data`, one property per segment. Arrays met anywhere (including nested arrays, and at the end of the path) are traversed element by element. `null`, missing values and non-objects are left as they are (a missing property is not added).
- Each object reached at the end of the path that has an `id` is merged with the first entity whose `id` is strictly equal: the result has the object's properties overwritten and extended by the entity's (a shallow merge). Objects without an `id` or without a matching entity are unchanged.
- An empty `path` applies this to `data` itself.
- The inputs are not modified; the merged response is returned.

```
stitch({me:{id:1}}, ["me"], [{id:1, name:"Ann"}]) → {me:{id:1, name:"Ann"}}
stitch({list:[{id:1}, null, {id:2}]}, ["list"], [{id:2, n:5}]) → {list:[{id:1}, null, {id:2, n:5}]}
```
