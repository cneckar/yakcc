# In-place page translator: document and selection core

Implement the pure logic behind a browser extension that translates a page, or a selection, in place. There is no DOM, network or storage here: every function takes plain values and returns plain values.

Create `src/index.ts` (TypeScript, standard library only; you may add other files under `src/`). Export the functions below from `src/index.ts`. No function may mutate its arguments.

## Shared types

```ts
type Run = { id: string; text: string };            // one text node
type PageNode =
  | { type: "text"; id: string; text: string }
  | { type: "element"; tag: string; attrs?: Record<string, string>; children: PageNode[] };
```

Ids are unique within one call's input.

## 1. `collectBlocks(root: PageNode): Run[][]`

Walks the tree depth-first in document order and groups text nodes into blocks, the units sent for translation. Each block is a list of `{ id, text }` with the text unchanged.

- Tag names are compared case-insensitively.
- These are block elements: `address article aside blockquote body dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header li main nav ol p pre section table tbody td th thead tr ul`. Both entering and leaving one ends the current block. Every other element is inline and does not split a block.
- `br` also ends the current block.
- An element is skipped, together with its whole subtree, if any of these holds: its tag is `script`, `style`, `noscript`, `code`, `pre` or `textarea`; it has attribute `translate` equal to `"no"`; it has attribute `contenteditable` equal to `""` or `"true"`; its `class` attribute, split on whitespace, contains `notranslate`. Nothing inside a skipped element can opt back in. The root is subject to these rules too.
- A skipped block element still ends the current block; a skipped inline element does not, so text on both sides of it stays in one block.
- Text nodes with empty text are left out. Whitespace-only text nodes are kept.
- A block in which no text contains a letter (any Unicode letter) is dropped entirely. No empty blocks are returned.

```ts
collectBlocks({ type: "element", tag: "div", children: [
  { type: "text", id: "a", text: "Hello " },
  { type: "element", tag: "B", children: [{ type: "text", id: "b", text: "world" }] },
  { type: "element", tag: "p", children: [{ type: "text", id: "c", text: "Bye" }] },
] })
// [[{id:"a",text:"Hello "},{id:"b",text:"world"}], [{id:"c",text:"Bye"}]]

collectBlocks({ type: "element", tag: "p", children: [
  { type: "text", id: "a", text: "Run " },
  { type: "element", tag: "code", children: [{ type: "text", id: "b", text: "ls" }] },
  { type: "text", id: "c", text: " now" },
  { type: "element", tag: "br", children: [] },
  { type: "text", id: "d", text: "42" },
] })
// [[{id:"a",text:"Run "},{id:"c",text:" now"}]]
```

## 2. `encodeRuns(texts: string[]): string`

Packs the texts of one block into a single string so the translator sees them together. Text number `i` (from 0) becomes `<i>…</i>` (with `i` written as its number), and the pieces are concatenated with nothing between them. Inside the content, `&` is written `&amp;`, `<` as `&lt;` and `>` as `&gt;`. An empty array gives `""`.

```ts
encodeRuns(["Hello ", "world"])  // "<0>Hello </0><1>world</1>"
encodeRuns(["a<b & c>d"])        // "<0>a&lt;b &amp; c&gt;d</0>"
```

## 3. `decodeRuns(encoded: string, count: number): string[] | null`

Unpacks a translated string. The result has `count` entries, and entry `i` is the content of marker `i`.

- The translator may reorder whole markers; that is fine.
- Each number from `0` to `count - 1` must appear exactly once as a pair `<i>content</i>`. Numbers are plain decimal with no leading zeros, and there are no spaces inside the angle brackets. Content may be empty.
- Markers do not nest. Content contains no raw `<` or `>`.
- Whitespace between, before or after the pairs is ignored. Any other text outside a pair is invalid.
- In content, `&lt;`, `&gt;` and `&amp;` are decoded, each occurrence once (`&amp;lt;` becomes `&lt;`). Any other `&` stays as it is.
- Any violation (missing, repeated or out-of-range number, mismatched or unclosed marker, stray text) returns `null`.
- Throws `RangeError` if `count` is not a non-negative integer.

```ts
decodeRuns("<1>monde</1> <0>Bonjour </0>", 2)  // ["Bonjour ", "monde"]
decodeRuns("<0>Salut</0>", 2)                  // null
```

## 4. `applyTranslations(nodes: Run[], translations: Record<string, string>): { nodes: Run[]; undo: UndoEntry[] }`

`type UndoEntry = { id: string; original: string; applied: string }`

Returns all the nodes, in the same order, with translations put in place. "Whitespace" here means what `String.prototype.trim` removes.

- The new text is the original's leading whitespace, then the translation trimmed, then the original's trailing whitespace.
- A node stays unchanged if it has no translation, if its text is empty or only whitespace, if the translation is empty or only whitespace, or if the new text equals the original.
- `undo` has one entry for each node that actually changed, in node order; `applied` is the new text.
- Translations for unknown ids are ignored.

```ts
applyTranslations([{id:"a",text:"  Hello "},{id:"b",text:"world"}], {a:"Bonjour\n"})
// { nodes: [{id:"a",text:"  Bonjour "},{id:"b",text:"world"}],
//   undo: [{id:"a",original:"  Hello ",applied:"  Bonjour "}] }

applyTranslations([{id:"a",text:" "},{id:"b",text:"OK"}], {a:"x", b:" OK ", z:"y"})
// { nodes: [{id:"a",text:" "},{id:"b",text:"OK"}], undo: [] }
```

## 5. `restoreOriginals(nodes: Run[], undo: UndoEntry[]): Run[]`

Returns all the nodes, in order, with originals put back. A node is restored only if it has an undo entry and its current text is exactly that entry's `applied`; otherwise the page has changed it since, and it is left alone. Entries for ids not present are ignored.

```ts
restoreOriginals([{id:"a",text:"Bonjour"}], [{id:"a",original:"Hello",applied:"Bonjour"}])
// [{id:"a",text:"Hello"}]
restoreOriginals([{id:"a",text:"Nouveau"}], [{id:"a",original:"Hello",applied:"Bonjour"}])
// [{id:"a",text:"Nouveau"}]
```

## 6. `sliceSelection(runs: Run[], start: Point, end: Point): Slice[]`

`type Point = { id: string; offset: number }` and `type Slice = { id: string; start: number; end: number; text: string }`

Turns a user selection over text nodes (listed in document order) into the part of each node to translate. Offsets are string indices (UTF-16 code units); callers never pass an offset that splits a surrogate pair.

- Throws `Error` if a point's id is not in `runs`, and `RangeError` if an offset is not an integer from 0 to that node's text length inclusive.
- If `start` comes after `end` in the document (a backwards drag), swap them.
- If the selection contains no characters, return `[]`.
- Otherwise, widen to whole words. A word character is any Unicode letter, combining mark or number. If the characters immediately before and after the start point are both word characters, move the start back to the beginning of that run of word characters. Do the same at the end point, moving it forward to the end of the run. Widening never crosses into another node.
- Return one slice per node that has at least one selected character, in document order. `text` is that node's text from `start` (inclusive) to `end` (exclusive).

```ts
sliceSelection([{id:"a",text:"Hello world"}], {id:"a",offset:8}, {id:"a",offset:2})
// [{id:"a",start:0,end:11,text:"Hello world"}]

sliceSelection([{id:"a",text:"one two"},{id:"b",text:" three"}], {id:"a",offset:5}, {id:"b",offset:3})
// [{id:"a",start:4,end:7,text:"two"},{id:"b",start:0,end:6,text:" three"}]
```

## 7. `placePopup(anchor: Rect, popup: Size, viewport: Size, gap: number): { x: number; y: number; placement: "below" | "above" }`

`type Size = { width: number; height: number }` and `type Rect = Size & { x: number; y: number }`

Positions the translation popup next to the selected text. All values share one coordinate system with the viewport's top-left at (0, 0). No rounding.

- Below: `y` is the anchor's bottom edge plus `gap`. Use it if the popup's bottom is then no greater than the viewport height.
- Otherwise above: the popup's bottom sits `gap` above the anchor's top. Use it if the popup's top is then at least 0.
- If neither fits, pick the side with more room, measured from the anchor's edge to the viewport's edge without counting `gap` (a tie goes below). Take that side's `y` and clamp it to lie between 0 and `viewport.height - popup.height`; if that upper limit is negative, `y` is 0.
- `x` centres the popup horizontally on the anchor, then is clamped the same way using the widths.

```ts
placePopup({x:100,y:50,width:40,height:20}, {width:100,height:60}, {width:800,height:600}, 8)
// {x:70, y:78, placement:"below"}
placePopup({x:0,y:500,width:40,height:20}, {width:100,height:100}, {width:800,height:600}, 8)
// {x:0, y:392, placement:"above"}
```

## 8. `resolveSiteRule(host: string, rules: SiteRule[]): "always" | "never" | "ask"`

`type SiteRule = { pattern: string; action: "always" | "never" }`

Decides whether a site is auto-translated.

- A pattern is an exact host (`example.com`), a subdomain wildcard (`*.example.com`) or `*`.
- `*.example.com` matches hosts at any depth below `example.com`, but not `example.com` itself nor `badexample.com`. `*` matches every host.
- Matching ignores case, and one trailing dot on either the host or the pattern.
- Among matching rules the most specific wins: an exact host beats any wildcard; a longer wildcard suffix beats a shorter one; `*` is the weakest. Between equally specific rules, the later one in the list wins.
- If nothing matches, return `"ask"`.

```ts
resolveSiteRule("News.Example.com", [{pattern:"*",action:"never"},{pattern:"*.example.com",action:"always"}])  // "always"
resolveSiteRule("example.com", [{pattern:"*.example.com",action:"always"}])  // "ask"
```
