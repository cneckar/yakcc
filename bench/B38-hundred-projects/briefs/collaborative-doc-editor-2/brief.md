# Core logic for a collaborative rich-text editor: formatting, blocks, outline, history and presence

Create `src/index.ts` (TypeScript), exporting the functions and types below. Use only the standard library. Everything is pure logic: functions take values and return new values. They must not modify their arguments, read the clock or use randomness.

## Shared types

```ts
export type Mark = "bold" | "italic" | "underline" | "code";
export interface Span { start: number; end: number; mark: Mark }
export interface Block {
  type: "paragraph" | "heading" | "bullet" | "numbered";
  level?: 1 | 2 | 3;   // present on headings only
  text: string;
  spans: Span[];       // offsets relative to this block's text
}
```

Offsets are string indexes (UTF-16 code units). A span covers `start` up to but not including `end`.

**Normalised spans** means: no empty spans; spans of the same mark that overlap or touch are merged into one; the list is sorted by `start`, and spans with equal `start` are ordered bold, italic, underline, code (the "mark order"). Spans of different marks never affect one another.

Blocks returned by these functions have a `level` property only if they are headings (omit the property entirely otherwise).

## 1. Toggling formatting

`toggleMark(spans: Span[], start: number, end: number, mark: Mark): Span[]`

This is what a Bold button does to the selection `[start, end)`. If every position in the selection already has `mark` (possibly through several spans), remove the mark from the selection, trimming or splitting spans as needed. Otherwise apply the mark to the whole selection. An empty selection (`start === end`) changes nothing. The result is always normalised, even when nothing changes. The input spans may be unsorted or overlapping.

Throw `RangeError` if `start` or `end` is not an integer, `start < 0`, or `end < start`.

- `toggleMark([{start:0,end:3,mark:"bold"}], 2, 6, "bold")` → `[{start:0,end:6,mark:"bold"}]`
- `toggleMark([{start:0,end:10,mark:"bold"}], 3, 5, "bold")` → `[{start:0,end:3,mark:"bold"},{start:5,end:10,mark:"bold"}]`

## 2. Rendering runs

`toRuns(text: string, spans: Span[]): { text: string; marks: Mark[] }[]`

Cut `text` into consecutive pieces, each with the set of marks that apply to it. Neighbouring pieces with the same set of marks must be a single run. `marks` has no duplicates and follows the mark order. Parts of spans outside the text are ignored (offsets may be negative or past the end), as are spans with `end <= start`. Empty text gives `[]`.

- `toRuns("hello world", [{start:0,end:5,mark:"bold"}])` → `[{text:"hello",marks:["bold"]},{text:" world",marks:[]}]`
- `toRuns("abc", [{start:1,end:99,mark:"italic"},{start:1,end:2,mark:"bold"}])` → `[{text:"a",marks:[]},{text:"b",marks:["bold","italic"]},{text:"c",marks:["italic"]}]`

## 3. Pressing Enter

`splitBlock(blocks: Block[], index: number, offset: number): Block[]`

Returns the new block list after pressing Enter at `offset` inside `blocks[index]`. Throw `RangeError` if `index` is not an integer naming an existing block, or `offset` is not an integer from 0 to that block's text length.

Normally the block becomes two: the text before `offset` and the text from `offset` on. Formatting stays with its characters: a span crossing the split is cut in two, and spans in the second block are shifted to start from its beginning. Spans in both resulting blocks are normalised.

The block types are decided by the first rule that applies:
1. A `bullet` or `numbered` block with empty text is not split; it turns into an empty paragraph (ending the list).
2. A heading split at the end of its text (including an empty heading): the first block stays a heading and the second is an empty paragraph.
3. A non-empty heading split at offset 0: the first block is an empty paragraph and the second is the heading, with the same level, text and formatting.
4. Otherwise both blocks have the original type (and level).

- `splitBlock([{type:"paragraph",text:"abcd",spans:[{start:1,end:3,mark:"bold"}]}], 0, 2)` → `[{type:"paragraph",text:"ab",spans:[{start:1,end:2,mark:"bold"}]},{type:"paragraph",text:"cd",spans:[{start:0,end:1,mark:"bold"}]}]`
- `splitBlock([{type:"heading",level:2,text:"Title",spans:[]}], 0, 5)` → `[{type:"heading",level:2,text:"Title",spans:[]},{type:"paragraph",text:"",spans:[]}]`

## 4. Pressing Backspace at the start of a block

`mergeBackward(blocks: Block[], index: number): { blocks: Block[]; cursor: { index: number; offset: number } }`

Returns the whole new block list and where the cursor ends up. Throw `RangeError` if `index` is not an integer naming an existing block.

- If the block is a heading, bullet or numbered item, it only turns into a paragraph (same text and spans); the cursor is at offset 0 of that block.
- Else, if it is the first block, nothing changes; the cursor is `{index:0, offset:0}`.
- Else the paragraph is appended to the previous block, which keeps its type and level. The appended spans are shifted accordingly and the combined spans are normalised. The cursor is in the previous block, at the point where the two texts join.

Examples:
- `mergeBackward([{type:"paragraph",text:"ab",spans:[{start:0,end:2,mark:"bold"}]},{type:"paragraph",text:"cd",spans:[{start:0,end:1,mark:"bold"}]}], 1)` → `{blocks:[{type:"paragraph",text:"abcd",spans:[{start:0,end:3,mark:"bold"}]}],cursor:{index:0,offset:2}}`
- `mergeBackward([{type:"bullet",text:"x",spans:[]}], 0)` → `{blocks:[{type:"paragraph",text:"x",spans:[]}],cursor:{index:0,offset:0}}`

## 5. Document outline

`buildOutline(blocks: Block[]): { blockIndex: number; level: 1|2|3; number: string; title: string; slug: string }[]`

One entry per heading, in document order.

- `title` is the heading text trimmed, with each run of whitespace replaced by one space. Headings with an empty title are left out and have no effect on numbering or slugs.
- `number`: a heading's parent is the nearest earlier listed heading with a smaller level. Headings without a parent are numbered `"1"`, `"2"`, … in order; the children of a heading numbered `n` are `n.1`, `n.2`, …. Skipped levels add no extra parts: a level 3 directly under a level 1 numbered `"1"` is `"1.1"`.
- `slug`: lowercase the title, replace each run of characters other than `a-z` and `0-9` with `-`, and strip leading and trailing `-`. If nothing remains, use `section`. If an earlier entry already has that slug, append `-2`, or `-3`, and so on, using the smallest number that gives a slug no earlier entry has.

Examples:
- `buildOutline([{type:"heading",level:1,text:"Intro",spans:[]},{type:"heading",level:3,text:"Intro",spans:[]}])` → `[{blockIndex:0,level:1,number:"1",title:"Intro",slug:"intro"},{blockIndex:1,level:3,number:"1.1",title:"Intro",slug:"intro-2"}]`
- `buildOutline([{type:"paragraph",text:"x",spans:[]},{type:"heading",level:2,text:"  Q & A  ",spans:[]}])` → `[{blockIndex:1,level:2,number:"1",title:"Q & A",slug:"q-a"}]`

## 6. Version history

`groupHistory(edits: Edit[], gapMs: number): Group[]`

```ts
export interface Edit { author: string; time: number; inserted: number; deleted: number }
export interface Group { author: string; start: number; end: number; inserted: number; deleted: number; edits: number }
```

Edits with both `inserted` and `deleted` equal to 0 are ignored completely. Order the rest by `time` (edits with equal times keep their input order). Walking in that order, a new group begins when the author differs from the previous edit's author, or more than `gapMs` has passed since the previous edit. A group records the first and last edit times, the summed counts and the number of edits. Return groups **newest first** (the reverse of the walking order). Throw `RangeError` if `gapMs` is negative.

- `groupHistory([{author:"a",time:0,inserted:2,deleted:0},{author:"a",time:100,inserted:1,deleted:1}], 100)` → `[{author:"a",start:0,end:100,inserted:3,deleted:1,edits:2}]`
- `groupHistory([{author:"a",time:0,inserted:1,deleted:0},{author:"b",time:5,inserted:0,deleted:4}], 100)` → `[{author:"b",start:5,end:5,inserted:0,deleted:4,edits:1},{author:"a",start:0,end:0,inserted:1,deleted:0,edits:1}]`

## 7. Who else is here

`listPresence(sessions: Session[], selfId: string, now: number, timeoutMs: number): Peer[]`

```ts
export interface Session { id: string; name: string; lastSeen: number; cursor: number | null }
export interface Peer { id: string; name: string; initials: string; colorIndex: number; cursor: number | null; idle: boolean }
```

A user (`id`) may have several sessions (browser tabs). Use only the one with the greatest `lastSeen` (if tied, the later one in the array); its name and cursor are the user's. Leave out `selfId`, and users for whom `now - lastSeen > timeoutMs`. A user is `idle` if `now - lastSeen > timeoutMs / 2`.

- `initials`: split the trimmed name on whitespace. One word gives its first character; several give the first characters of the first and last words; uppercase the result. A blank name gives `"?"`.
- `colorIndex`: the sum of the character codes of `id`, modulo 8.
- Sort by lowercased name, then by `id`, both compared by plain string order (`<`), not locale rules.

Examples:
- `listPresence([{id:"a",name:"ada king lovelace",lastSeen:90,cursor:4}], "me", 100, 60)` → `[{id:"a",name:"ada king lovelace",initials:"AL",colorIndex:1,cursor:4,idle:false}]`
- `listPresence([{id:"b",name:"Bo",lastSeen:60,cursor:null},{id:"me",name:"Me",lastSeen:100,cursor:0}], "me", 100, 60)` → `[{id:"b",name:"Bo",initials:"B",colorIndex:2,cursor:null,idle:true}]`
