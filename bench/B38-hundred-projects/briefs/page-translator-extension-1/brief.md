# Core logic for an inline page translation extension

Implement the pure logic behind a browser extension that translates selected text or whole pages in place. There is no browser, network or storage here: every function takes plain values and returns plain values, and must not modify its arguments.

Create `src/index.ts` (TypeScript), exporting the eight functions below. You may add other files under `src/`. Use only the standard library. The code is run directly by Node 22 with type stripping, so use only erasable TypeScript syntax (no `enum`, no namespaces, no parameter properties), write `import type` for type-only imports, and include the `.ts` extension in relative imports.

"Whitespace" always means what `String.prototype.trim` removes. Lengths and offsets are UTF-16 code units (`string.length`).

## Shared types

```ts
export type PageNode =
  | { type: "text"; value: string }
  | { type: "element"; tag: string; attrs?: Record<string, string>; children: PageNode[] };
```

A *path* is a `number[]` of child indices leading from the root to a node. The root's path is `[]`.

## 1. `collectSegments(root: PageNode): { path: number[]; text: string; leading: string; trailing: string }[]`

Lists the translatable text nodes in document order. For each one, `leading` and `trailing` are the whitespace at the start and end of its value, and `text` is what lies between.

- A text node is listed only if it contains at least one letter (any Unicode letter). Empty, whitespace-only, and digit or punctuation-only nodes are left out.
- Everything inside a `script`, `style`, `noscript`, `code`, `pre` or `textarea` element (tag names compared case-insensitively) is excluded, whatever any descendant says.
- An element with the attribute `translate="no"` excludes its contents; `translate="yes"` includes them again, even inside an ancestor excluded this way. The value is compared case-insensitively. Any other value is ignored. Attribute names are always given in lowercase.
- An element whose `class` attribute contains the whitespace-separated name `notranslate` (case-sensitive) behaves like `translate="no"`. If the same element also has `translate="yes"`, the `translate` attribute wins.
- An element with none of these inherits from its parent. The default is to include.

Example 1:

```
input:  { type:"element", tag:"p", children:[
          { type:"text", value:"  Hello " },
          { type:"element", tag:"code", children:[{ type:"text", value:"npm i" }] },
          { type:"text", value:" 42 " } ] }
output: [ { path:[0], text:"Hello", leading:"  ", trailing:" " } ]
```

Example 2:

```
input:  { type:"element", tag:"div", attrs:{ translate:"no" }, children:[
          { type:"text", value:"Acme" },
          { type:"element", tag:"span", attrs:{ translate:"yes" }, children:[{ type:"text", value:"Buy now\n" }] } ] }
output: [ { path:[1,0], text:"Buy now", leading:"", trailing:"\n" } ]
```

## 2. `applyTranslations(root: PageNode, translations: { path: number[]; text: string }[]): PageNode`

Returns a new tree in which each addressed text node holds the translation. The node's original leading and trailing whitespace is kept, and any whitespace at the ends of the translation itself is discarded. Everything else in the tree is unchanged. If a path appears more than once, the last entry wins (the whitespace still comes from the original node). A path that does not lead to a text node (out of range, or an element) throws `RangeError`. The exclusion rules of `collectSegments` are not applied here: any text node may be addressed. An addressed text node always contains at least one non-whitespace character.

Examples:

```
applyTranslations({type:"text", value:" Hi\n"}, [{path:[], text:"  Salut "}])
  → {type:"text", value:" Salut\n"}

applyTranslations({type:"element", tag:"p", children:[{type:"text", value:"Yes"}, {type:"text", value:"No "}]},
                  [{path:[1], text:"Non"}])
  → {type:"element", tag:"p", children:[{type:"text", value:"Yes"}, {type:"text", value:"Non "}]}
```

## 3. `extractSelection(texts: string[], start: { node: number; offset: number }, end: { node: number; offset: number }): { node: number; from: number; to: number; text: string }[]`

`texts` holds the values of consecutive text nodes. `start` and `end` are the two ends of a user's selection: a node index and an offset within that node (from 0 to its length inclusive). The user may have selected backwards, so if `end` comes before `start`, swap them.

Return, for each node touched by the selection, the selected part: `text` equals `texts[node].slice(from, to)`. Whitespace at either end of the selected part is excluded by narrowing `from` and `to`. Nodes whose selected part is then empty are omitted.

Throws `RangeError` if either `node` is not an integer index into `texts`, or either `offset` is not an integer in the allowed range.

Examples:

```
extractSelection(["Hello world", " and ", "goodbye"], {node:0, offset:5}, {node:2, offset:4})
  → [ {node:0, from:6, to:11, text:"world"}, {node:1, from:1, to:4, text:"and"}, {node:2, from:0, to:4, text:"good"} ]

extractSelection(["abc def"], {node:0, offset:7}, {node:0, offset:3})
  → [ {node:0, from:4, to:7, text:"def"} ]
```

## 4. `protectTokens(text: string): { text: string; tokens: string[] }`

Hides parts that must not be translated. Each protected part is replaced by `⟦n⟧` (U+27E6, the number, U+27E7), numbered from 0 in left-to-right order, and `tokens[n]` is the original part. Identical parts each get their own number.

Protected parts are:

- **URLs**: `http://` or `https://` (lowercase) followed by the run of non-whitespace characters. Any of `. , ; : ! ? ) ] " '` at the end of the run are not part of the URL (remove them repeatedly). If nothing is left after `://`, it is not a URL.
- **Email addresses**: one or more of `A-Z a-z 0-9 . _ % + -`, then `@`, then two or more dot-separated labels made of `A-Z a-z 0-9 -`, the last label being at least two letters.
- **Placeholders**: `{name}`, where `name` is one or more of `A-Z a-z 0-9 _`.
- **Existing markers**: `⟦`, one or more digits `0-9`, `⟧`.

Scan left to right: the part that starts earliest is taken, and scanning resumes after it, so anything inside a URL belongs to the URL.

Examples:

```
protectTokens("Mail bob@example.com or see https://example.com/a?b=1.")
  → { text:"Mail ⟦0⟧ or see ⟦1⟧.", tokens:["bob@example.com", "https://example.com/a?b=1"] }

protectTokens("Hi {name}, you have {count} new messages")
  → { text:"Hi ⟦0⟧, you have ⟦1⟧ new messages", tokens:["{name}", "{count}"] }
```

## 5. `restoreTokens(translated: string, tokens: string[]): { text: string; missing: number[] }`

Puts the protected parts back. Translation services sometimes add spaces inside the brackets, so a marker is `⟦`, optional whitespace, digits, optional whitespace, `⟧`. Every marker whose number is an index of `tokens` is replaced (the whole marker, every time it occurs). Markers with other numbers are left exactly as they are. Inserted text is not scanned again. `missing` lists, in ascending order, the indices of tokens for which no marker was found.

Examples:

```
restoreTokens("Voir ⟦ 1 ⟧ et ⟦0⟧", ["{a}", "{b}"])
  → { text:"Voir {b} et {a}", missing:[] }

restoreTokens("⟦0⟧ ⟦0⟧ ⟦7⟧", ["x", "y"])
  → { text:"x x ⟦7⟧", missing:[1] }
```

## 6. `splitText(text: string, maxLength: number): string[]`

Cuts long text into chunks for a translation service. The chunks joined together equal `text` exactly, and none is longer than `maxLength`. Empty text gives `[]`. Throws `RangeError` unless `maxLength` is an integer of at least 2.

Chunks are taken from the front, one at a time. If what remains fits in `maxLength`, it is the final chunk. Otherwise choose the chunk length `p` (1 ≤ p ≤ `maxLength`) by the first rule that yields one:

1. **Sentence break**: the largest `p` such that either (a) the last character of the chunk is `。`, `！` or `？`, or (b) the last character of the chunk is whitespace, and the chunk with its trailing whitespace removed ends in `.`, `!`, `?`, `。`, `！` or `？`.
2. **Word break**: the largest `p` such that the last character of the chunk is whitespace.
3. **Hard cut**: `p = maxLength`, or `maxLength - 1` if `maxLength` would separate the two halves of a surrogate pair.

Examples:

```
splitText("One. Two three four", 12)  → ["One. ", "Two three ", "four"]
splitText("abcdefgh", 3)              → ["abc", "def", "gh"]
```

## 7. `planBatches(texts: string[], cache: Record<string, string>, limits: { maxItems: number; maxChars: number }): { resolved: (string | null)[]; batches: string[][] }`

Decides what must be sent to the translation service.

- `resolved` has one entry per input text: the cached translation if `cache` has that exact text as its own property (inherited names such as `constructor` do not count), otherwise `null`. A cached empty string is a hit.
- `batches` holds the texts not in the cache, each distinct text once, in order of first appearance. Fill batches in that order: add the next text to the current batch unless that would give it more than `maxItems` texts or more than `maxChars` total characters, in which case start a new batch. A single text longer than `maxChars` goes in a batch by itself. There are no empty batches.
- Throws `RangeError` unless `maxItems` and `maxChars` are both positive integers.

Examples:

```
planBatches(["cat", "dog", "cat", "bird"], { dog: "chien" }, { maxItems: 10, maxChars: 100 })
  → { resolved:[null, "chien", null, null], batches:[["cat", "bird"]] }

planBatches(["aaaa", "bb", "cccccccc", "d"], {}, { maxItems: 5, maxChars: 6 })
  → { resolved:[null, null, null, null], batches:[["aaaa", "bb"], ["cccccccc"], ["d"]] }
```

## 8. `needsTranslation(sourceLang: string | null | undefined, targetLang: string): boolean`

Says whether text in `sourceLang` has to be translated for a reader of `targetLang`. Tags are compared after trimming, treating `_` as `-`, and ignoring case.

- Throws `RangeError` if `targetLang` is empty after trimming.
- If the source is `null`, `undefined`, empty after trimming, `und` or `auto`, the answer is `true`.
- Otherwise only the primary language (the part before the first `-`) matters: same language gives `false`, different gives `true`.
- Exception: when both are Chinese (`zh`), the writing system must also match. A tag with the subtag `hant` is Traditional; one with `hans` is Simplified; with neither, the subtag `tw`, `hk` or `mo` means Traditional, and anything else means Simplified.

Examples:

```
needsTranslation("en-GB", "en_us")  → false
needsTranslation("zh-TW", "zh-CN")  → true
```
