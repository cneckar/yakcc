# Incremental indexing core for a document embedding pipeline

Create `src/index.ts` (TypeScript, standard library only) exporting the seven functions below. All are synchronous and pure: they do not modify their arguments, and they use no network, files, clock or randomness of their own.

## 1. `planSync`: decide what has to change in the vector store

```ts
planSync(
  existing: ChunkRecord[],
  incoming: ChunkRecord[],
  removedDocumentIds?: string[]
): { embed: string[]; updateMetadata: string[]; remove: string[]; unchanged: string[] }

type ChunkRecord = { id: string; documentId: string; contentHash: string; metadataHash: string };
```

`existing` describes what the store holds. `incoming` holds the complete current set of chunks for every document that appears in it; documents that do not appear in it were simply not part of this run. The result lists chunk ids. Chunk ids are unique across documents, and an id always belongs to the same document.

- An incoming chunk goes to `embed` if its id is not in `existing`, or its `contentHash` differs (even if the metadata hash differs too).
- Otherwise it goes to `updateMetadata` if its `metadataHash` differs.
- Otherwise it goes to `unchanged`.
- An existing chunk whose id is not in `incoming` goes to `remove` if its document appears in `incoming` or is listed in `removedDocumentIds` (default: empty). Otherwise it appears in no list.
- `embed`, `updateMetadata` and `unchanged` follow the order of `incoming`; `remove` follows the order of `existing`.
- If two incoming chunks have the same id, throw an `Error`. Ids in `existing` are always unique.

Examples (records written as `id/documentId/contentHash/metadataHash`):

- existing `a/d1/h1/m1`, `b/d1/h2/m1`, `c/d1/h3/m1`, `z/d2/h9/m1`; incoming `a/d1/h1/m1`, `b/d1/h2/m2`, `n/d1/h4/m1`
  → `{ embed: ["n"], updateMetadata: ["b"], remove: ["c"], unchanged: ["a"] }`
- existing `z/d2/h9/m1`; incoming empty; removedDocumentIds `["d2"]`
  → `{ embed: [], updateMetadata: [], remove: ["z"], unchanged: [] }`

## 2. `dedupeTexts`: embed each distinct text once

```ts
dedupeTexts(texts: string[]): { unique: string[]; positions: number[] }
```

`unique` holds each distinct text once, in order of first appearance. `positions[i]` is the index in `unique` of `texts[i]`. Texts are equal only if they are exactly the same string: no trimming, case folding or Unicode normalisation.

- `["a", "b", "a"]` → `{ unique: ["a", "b"], positions: [0, 1, 0] }`
- `["x", "X", "x "]` → `{ unique: ["x", "X", "x "], positions: [0, 1, 2] }`

## 3. `expandVectors`: map vectors back onto the original texts

```ts
expandVectors(vectors: number[][], positions: number[]): number[][]
```

Returns one vector per entry of `positions`, namely `vectors[positions[i]]`. Every returned vector is a separate copy: changing one affects neither the others nor the input. If any position is not an integer from 0 to `vectors.length - 1`, throw a `RangeError`.

- `([[1, 2], [3, 4]], [1, 0, 1])` → `[[3, 4], [1, 2], [3, 4]]`
- `([[5]], [0, 0])` → `[[5], [5]]`

## 4. `packBatches`: group items into embedding requests

```ts
packBatches<T extends { tokens: number }>(items: T[], limits: { maxItems: number; maxTokens: number }): T[][]
```

Items keep their order. Each item joins the current batch unless that would make the batch hold more than `maxItems` items or more than `maxTokens` tokens in total; then it starts a new batch. Reaching a limit exactly is allowed. No batch is empty, and no items gives `[]`.

Throw a `RangeError` if `maxItems` or `maxTokens` is not a positive integer (even when there are no items), if any item's `tokens` is not a non-negative integer, or if any single item has more than `maxTokens` tokens.

- items with tokens `4, 5, 3, 8`, limits `{ maxItems: 10, maxTokens: 10 }` → batches with tokens `[4, 5]`, `[3]`, `[8]`
- items with tokens `1, 1, 1`, limits `{ maxItems: 2, maxTokens: 100 }` → `[[{tokens:1}, {tokens:1}], [{tokens:1}]]`

## 5. `retryDelay`: how long to wait after a failed request

```ts
retryDelay(
  attempt: number,
  policy: { baseMs: number; maxMs: number; maxAttempts: number },
  context: { random: number; retryAfterMs?: number }
): number | null
```

`attempt` is the number of attempts that have failed so far. If it is not a positive integer, throw a `RangeError`. If `attempt >= maxAttempts`, return `null` (give up), whatever the context says. The policy values are always positive integers.

Otherwise let `ceiling` be `baseMs` doubled `attempt - 1` times, but no more than `maxMs`. The delay is `ceiling / 2 + random * ceiling / 2`, rounded down to an integer, where `random` is in `[0, 1)`. If `retryAfterMs` (the server's requested wait, a non-negative integer) is given and is larger than that delay, return `retryAfterMs` instead, even if it exceeds `maxMs`.

With policy `{ baseMs: 100, maxMs: 1000, maxAttempts: 8 }`:

- `retryDelay(3, policy, { random: 0.5 })` → `300`
- `retryDelay(6, policy, { random: 0 })` → `500`
- `retryDelay(1, policy, { random: 0, retryAfterMs: 2000 })` → `2000`

## 6. `prepareVector`: check and normalise an embedding

```ts
prepareVector(vector: number[], dimension: number): number[]
```

Returns a new vector pointing in the same direction with Euclidean length 1 (results need to be accurate to within 1e-9). Throw a `RangeError` if the vector's length is not `dimension`, if any component is not a finite number, or if all components are zero.

- `([3, 4], 2)` → `[0.6, 0.8]`
- `([0, -2, 0], 3)` → `[0, -1, 0]`

## 7. `flattenMetadata`: make metadata acceptable to the store

```ts
flattenMetadata(metadata: Record<string, unknown>): Record<string, string | number | boolean | string[]>
```

- Strings (including empty ones), booleans and finite numbers are kept.
- `null`, `undefined`, `NaN` and infinite numbers are left out.
- Plain objects are flattened to any depth, joining keys with `.`. An empty object contributes nothing.
- A `Date` becomes its `toISOString()` value; an invalid date is left out.
- An array containing only strings (or nothing) is kept, as a copy. Any other array throws a `TypeError`.
- Any other value (function, symbol, bigint, `Map`, other class instances and so on) throws a `TypeError`.
- If two kept values would end up under the same key, throw an `Error`. Left-out values never collide.

Examples:

- `{ title: "A", page: { from: 1, to: 2 }, note: null }` → `{ title: "A", "page.from": 1, "page.to": 2 }`
- `{ tags: ["x"], at: new Date(0), extra: {} }` → `{ tags: ["x"], at: "1970-01-01T00:00:00.000Z" }`
