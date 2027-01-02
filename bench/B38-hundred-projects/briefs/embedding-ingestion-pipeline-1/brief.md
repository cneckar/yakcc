# Document embedding pipeline: core logic

Implement the pure logic of a pipeline that cleans documents, splits them into chunks, batches them for an embedding service and keeps a vector store in sync.

Create `src/index.ts` (TypeScript) and export the seven functions below from it. You may add other files under `src/` and import them with their `.ts` extension. Use only the standard library (Node built-in modules are allowed). The code is run directly by Node's type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties). There is no network, database, file access, clock or randomness: every function takes values and returns values, and none modifies its arguments.

String lengths and positions are counted in UTF-16 code units (JavaScript's `length`). "Throws a `RangeError`" means an instance of that class; "throws an `Error`" means any `Error`.

## 1. `normalizeText(text: string): string`

Cleans raw document text. Only space, tab, carriage return and line feed count as whitespace here; every other character (including a non-breaking space) is ordinary text and is kept. Apply these rules in order:

1. Every `\r\n`, and every remaining lone `\r`, becomes `\n`.
2. Every run of one or more spaces and/or tabs becomes a single space.
3. Spaces at the start and end of every line (lines being separated by `\n`) are removed.
4. Every run of three or more `\n` becomes exactly two (so at most one blank line in a row). Lines that held only spaces or tabs count as blank.
5. Spaces and newlines at the start and end of the whole text are removed.

Examples:

- `normalizeText("  Hello \t  world  \r\nbye ")` → `"Hello world\nbye"`
- `normalizeText("a\n \t\n\n\nb\rc\n\n")` → `"a\n\nb\nc"`

## 2. `chunkText(text: string, options: { maxChars: number; overlap: number }): { index: number; start: number; end: number; text: string }[]`

Splits text into chunks of at most `maxChars`, where consecutive chunks share exactly `overlap` characters. It does not normalize or trim: each chunk's `text` is exactly `text.slice(start, end)` (`end` is exclusive), and `index` counts from 0.

Throws a `RangeError` unless `maxChars` is a positive integer and `overlap` is an integer with `0 <= overlap < maxChars`. Empty text gives `[]`.

The first chunk starts at 0. For a chunk starting at `start`:

- If the remaining text is no longer than `maxChars`, this chunk runs to the end of the text and is the last one.
- Otherwise `end` must satisfy `start + overlap < end <= start + maxChars`. Among those positions choose:
  1. the largest `end` such that the two characters just before `end` are `\n\n` (a paragraph break; the first of these two characters may lie before `start`);
  2. if there is none, the largest `end` such that the character just before `end` is a space or `\n`;
  3. if there is none, `start + maxChars`.
- The next chunk starts at `end - overlap`.

Examples:

- `chunkText("aaa bbb ccc", { maxChars: 8, overlap: 0 })` → `[{ index: 0, start: 0, end: 8, text: "aaa bbb " }, { index: 1, start: 8, end: 11, text: "ccc" }]`
- `chunkText("abcdefghij", { maxChars: 4, overlap: 1 })` → `[{ index: 0, start: 0, end: 4, text: "abcd" }, { index: 1, start: 3, end: 7, text: "defg" }, { index: 2, start: 6, end: 10, text: "ghij" }]`
- `chunkText("ab\n\ncd ef gh", { maxChars: 8, overlap: 0 })` → `[{ index: 0, start: 0, end: 4, text: "ab\n\n" }, { index: 1, start: 4, end: 12, text: "cd ef gh" }]`

## 3. `buildRecords(documentId: string, chunks: string[]): { id: string; documentId: string; index: number; text: string; hash: string }[]`

Turns a document's chunk strings into records, one per chunk, in order. `index` is the position from 0, `id` is `<documentId>#<index>`, `text` is the chunk unchanged, and `hash` is the lowercase hexadecimal SHA-256 of the chunk text encoded as UTF-8.

Throws an `Error` if `documentId` is empty or contains `#`. With a valid id, no chunks gives `[]`.

Examples:

- `buildRecords("doc", ["hello"])` → `[{ id: "doc#0", documentId: "doc", index: 0, text: "hello", hash: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824" }]`
- `buildRecords("a/b", ["abc", ""])` → `[{ id: "a/b#0", documentId: "a/b", index: 0, text: "abc", hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }, { id: "a/b#1", documentId: "a/b", index: 1, text: "", hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }]`

## 4. `planSync<T extends { id: string; hash: string }>(existing: { id: string; hash: string }[], incoming: T[]): { upsert: T[]; remove: string[]; unchanged: string[] }`

Compares what the store holds (`existing`) with what it should hold (`incoming`).

- `upsert`: the incoming records whose id is not in `existing`, or whose hash differs, in incoming order, with all their properties.
- `unchanged`: the ids of incoming records whose id exists with the same hash, in incoming order.
- `remove`: the ids in `existing` that are not in `incoming`, sorted ascending in JavaScript's default string order (so `"d#10"` comes before `"d#2"`).

Throws an `Error` if either list contains the same id twice.

Examples:

- `planSync([{ id: "a", hash: "1" }, { id: "b", hash: "2" }, { id: "c", hash: "3" }], [{ id: "b", hash: "9" }, { id: "a", hash: "1" }, { id: "d", hash: "4" }])` → `{ upsert: [{ id: "b", hash: "9" }, { id: "d", hash: "4" }], remove: ["c"], unchanged: ["a"] }`
- `planSync([{ id: "d#2", hash: "x" }, { id: "d#10", hash: "y" }], [])` → `{ upsert: [], remove: ["d#10", "d#2"], unchanged: [] }`

## 5. `batchTexts(texts: string[], limits: { maxItems: number; maxTokens: number }): string[][]`

Groups texts into request batches, keeping their order. A text's token count is its length divided by 4, rounded up (the empty string counts 0). Add the next text to the current batch as long as the batch would then have at most `maxItems` texts and at most `maxTokens` tokens in total (each text is rounded up separately); otherwise start a new batch. No batch is empty, and no texts gives `[]`.

Throws a `RangeError` if either limit is not a positive integer, or if any single text has more than `maxTokens` tokens.

Examples:

- `batchTexts(["aaaa", "bbbbb", "cc", "d"], { maxItems: 10, maxTokens: 3 })` → `[["aaaa", "bbbbb"], ["cc", "d"]]`
- `batchTexts(["a", "b", "c"], { maxItems: 2, maxTokens: 100 })` → `[["a", "b"], ["c"]]`

## 6. `normalizeVector(vector: number[], dimension: number): number[]`

Validates an embedding and scales it to unit Euclidean length, returning a new array. `dimension` is a positive integer. Throws a `RangeError` if the vector's length is not `dimension`, if any component is `NaN` or infinite, or if every component is zero. Results need only be accurate to within 1e-9.

Examples:

- `normalizeVector([3, 4], 2)` → `[0.6, 0.8]`
- `normalizeVector([0, -2, 0], 3)` → `[0, -1, 0]`

## 7. `retryDelay(attempt: number, options: { baseMs: number; maxMs: number }, random: number): number`

Gives the wait before retrying a failed request. `attempt` is 1 for the first retry. The ceiling is `baseMs` doubled `attempt - 1` times, capped at `maxMs`. The result is `ceiling * (0.5 + random / 2)`, rounded down to an integer. `baseMs` and `maxMs` are non-negative integers.

Throws a `RangeError` if `attempt` is not a positive integer, or if `random` is not in the range `0 <= random < 1`.

Examples:

- `retryDelay(1, { baseMs: 100, maxMs: 1000 }, 0)` → `50`
- `retryDelay(3, { baseMs: 100, maxMs: 1000 }, 0.5)` → `300`
- `retryDelay(10, { baseMs: 100, maxMs: 1000 }, 0)` → `500`
