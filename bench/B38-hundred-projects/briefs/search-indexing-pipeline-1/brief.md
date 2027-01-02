# Core logic for a search indexing pipeline

Implement the pure logic of a pipeline that extracts content from a source, turns it into documents and keeps a search index current.

Create `src/index.ts` and export the eight functions below from it (other files under `src/` are allowed). Use TypeScript and only the standard library. The functions take values and return values: no network, database, files, clock or randomness. None of them may modify its arguments.

Wherever strings are "sorted ascending", use plain comparison by UTF-16 code units (so `"B"` comes before `"a"`), not locale-aware ordering. Ids and index terms are ordinary strings and may be names such as `"constructor"` or `"toString"`, which must behave like any other string. (`"__proto__"` never occurs.)

## 1. `extractText(html: string): string`

Turns an HTML fragment into plain text, applying these steps in order.

1. Comments (`<!--` up to the next `-->`) are removed. `script` and `style` elements are removed together with their content: from the opening tag (`<script` or `<style` followed by whitespace, `/` or `>`) to the first matching closing tag (`</script>` or `</style>`, optionally with whitespace before `>`). Tag names are case-insensitive. An unterminated comment, script or style removes everything to the end of the input. Self-closing script or style tags do not occur, and neither do comments and script or style elements nested inside one another.
2. Every remaining tag is removed. A tag is a `<` immediately followed by an ASCII letter, `/` or `!`, up to the next `>`. Any other `<`, or one with no later `>`, is ordinary text. `>` never occurs inside attribute values. Opening, closing and self-closing tags named `p`, `div`, `br`, `li`, `tr` or `h1`–`h6` (any case) are replaced by a space; all other tags are replaced by nothing.
3. The entities `&amp;` `&lt;` `&gt;` `&quot;` `&nbsp;` (case-sensitive; `&nbsp;` becomes a space) and decimal references `&#N;` (the character with code point N) are decoded, in a single pass: `&amp;lt;` becomes `&lt;`. Anything else, including a number above 1114111, is left as written. Surrogate code points do not occur.
4. Each run of whitespace becomes one space, and the result is trimmed.

Examples:

- `extractText("<h1>Fish &amp; Chips</h1><p>Very <b>good</b>.</p>")` → `"Fish & Chips Very good."`
- `extractText("a<script>var x = '<p>';</script>b <!-- c --> 1 < 2")` → `"ab 1 < 2"`

## 2. `tokenize(text: string, stopWords?: string[]): string[]`

Splits text into search terms.

- Normalise the text: apply Unicode NFKD, remove all combining marks, remove the apostrophes `'` and `’` (so `don't` becomes `dont`), and lowercase.
- Tokens are the maximal runs of Unicode letters and numbers; everything else separates them.
- A token of only one character is dropped unless it is a number.
- A token equal to a stop word is dropped. Stop words are normalised in the same way before comparing. The default is no stop words.
- Order and duplicates are preserved.

Examples:

- `tokenize("The Café's menu, page 2", ["the"])` → `["cafes", "menu", "page", "2"]`
- `tokenize("a re-index of A1 & x")` → `["re", "index", "of", "a1"]`

## 3. `chunkText(text: string, size: number, overlap: number): { index: number; start: number; text: string }[]`

Splits text into overlapping passages of words. Words are the non-empty pieces between whitespace.

- Each chunk holds up to `size` consecutive words joined by single spaces. `index` counts chunks from 0; `start` is the position (from 0) of the chunk's first word.
- Each chunk starts `size - overlap` words after the previous one. The first chunk that contains the last word is the final chunk.
- Text with no words gives `[]`.
- Throws `RangeError` if `size` is not a positive integer, or `overlap` is not an integer with `0 <= overlap < size`.

Examples:

- `chunkText("a b c d e", 3, 1)` → `[{index: 0, start: 0, text: "a b c"}, {index: 1, start: 2, text: "c d e"}]`
- `chunkText(" one\ntwo  three ", 2, 0)` → `[{index: 0, start: 0, text: "one two"}, {index: 1, start: 2, text: "three"}]`

## 4. `coalesceChanges(events: ChangeEvent[]): ChangeEvent[]`

`ChangeEvent` is `{ id: string; type: "upsert" | "delete"; version: number; content?: string }`.

Reduces a change feed to one event per id: the one with the highest `version`. Among events with equal highest version, the one later in the input wins. The type does not affect which wins, and deletes are kept in the output. Results are ordered by where each id **first** appeared in the input. Each result is the winning event with its fields unchanged.

Examples:

- `coalesceChanges([{id: "a", type: "upsert", version: 1, content: "x"}, {id: "b", type: "upsert", version: 5, content: "y"}, {id: "a", type: "delete", version: 2}])` → `[{id: "a", type: "delete", version: 2}, {id: "b", type: "upsert", version: 5, content: "y"}]`
- `coalesceChanges([{id: "a", type: "delete", version: 3}, {id: "a", type: "upsert", version: 2, content: "old"}])` → `[{id: "a", type: "delete", version: 3}]`

## 5. `planSync(indexed: Record<string, string>, source: { id: string; hash: string }[]): { add: string[]; update: string[]; remove: string[]; unchanged: number }`

Compares what is indexed (id → content hash) with the full current listing of the source.

- `add`: ids in the source but not indexed.
- `update`: ids in both whose hashes differ.
- `remove`: indexed ids absent from the source.
- `unchanged`: the number of ids in both with equal hashes.
- The three arrays are sorted ascending.
- Throws `Error` if an id appears more than once in `source`.

Examples:

- `planSync({a: "1", b: "2", c: "3"}, [{id: "d", hash: "4"}, {id: "b", hash: "9"}, {id: "a", hash: "1"}])` → `{add: ["d"], update: ["b"], remove: ["c"], unchanged: 1}`
- `planSync({}, [{id: "b", hash: "1"}, {id: "B", hash: "1"}])` → `{add: ["B", "b"], update: [], remove: [], unchanged: 0}`

## 6. `batchOperations<T>(operations: T[], limits: { maxCount: number; maxBytes: number }): { batches: T[][]; rejected: T[] }`

Groups operations (JSON-serialisable values) into bulk requests.

- The size of an operation is the number of UTF-8 bytes in its `JSON.stringify` form. The size of a batch is the sum of its operations' sizes, with nothing added for separators.
- Operations stay in order. Each one joins the current batch if the batch then has at most `maxCount` operations and at most `maxBytes` bytes; otherwise it starts a new batch.
- An operation that is larger than `maxBytes` by itself goes into `rejected` (in input order). It does not end the current batch.
- There are no empty batches.
- Throws `RangeError` if either limit is not a positive integer.

Examples (`"ab"` serialises to 4 bytes):

- `batchOperations(["ab", "cd", "ef"], {maxCount: 10, maxBytes: 8})` → `{batches: [["ab", "cd"], ["ef"]], rejected: []}`
- `batchOperations(["a", "toolongvalue", "b", "c"], {maxCount: 2, maxBytes: 10})` → `{batches: [["a", "b"], ["c"]], rejected: ["toolongvalue"]}`

## 7. `applyToIndex(index: SearchIndex, operations: IndexOperation[]): SearchIndex`

```ts
type SearchIndex = Record<string, Record<string, number>>; // term -> document id -> occurrences
type IndexOperation =
  | { type: "upsert"; id: string; tokens: string[] }
  | { type: "delete"; id: string };
```

Returns a new inverted index with the operations applied in order.

- `upsert` replaces everything previously indexed for that id with the counts of the given tokens. An empty token list leaves the document with no entries.
- `delete` removes the id from every term. Deleting an unknown id does nothing.
- A term with no documents left does not appear in the result.

Examples:

- `applyToIndex({}, [{type: "upsert", id: "d1", tokens: ["red", "fox", "red"]}])` → `{red: {d1: 2}, fox: {d1: 1}}`
- `applyToIndex({red: {d1: 2, d2: 1}, fox: {d1: 1}}, [{type: "delete", id: "d1"}])` → `{red: {d2: 1}}`

## 8. `search(index: SearchIndex, terms: string[], limit: number): { id: string; score: number }[]`

Finds the documents that contain **every** query term.

- Repeated query terms count once. Terms are matched exactly as given.
- A document's score is the sum of its occurrence counts for the query terms.
- Results are ordered by score, highest first, then by id ascending, and cut to the first `limit`.
- An empty `terms` list gives `[]`.
- Throws `RangeError` if `limit` is not a non-negative integer.

Examples, with `index = {red: {d1: 2, d2: 1, d3: 3}, fox: {d1: 1, d2: 2}}`:

- `search(index, ["red", "fox", "red"], 10)` → `[{id: "d1", score: 3}, {id: "d2", score: 3}]`
- `search(index, ["red"], 2)` → `[{id: "d3", score: 3}, {id: "d1", score: 2}]`
