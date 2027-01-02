# Core logic for a collaborative rich-text editor

Implement the logic a shared document editor needs: applying and undoing edits, reconciling concurrent edits, keeping cursors and formatting in place, and splitting text into formatted runs.

Create `src/index.ts` (TypeScript, standard library only) and export the seven functions below. Other files under `src/` are allowed. All functions are pure: they must not modify their arguments.

## Shared types

```ts
export type Op =
  | { type: "insert"; pos: number; text: string }
  | { type: "delete"; pos: number; length: number };
export type Selection = { anchor: number; head: number };
export type MarkType = "bold" | "italic" | "underline";
export type Mark = { type: MarkType; start: number; end: number };
export type Segment = { text: string; marks: MarkType[] };
```

All positions and lengths are JavaScript string indices (UTF-16 code units). A mark covers the half-open range from `start` (included) to `end` (excluded). A delete removes `length` characters starting at `pos`. An insert with empty `text`, or a delete with `length` 0, is an **empty operation** and changes nothing.

Only `applyOp`, `invertOp` and `toggleMark` validate their input. The other functions may assume valid input.

## Normalized mark lists

A mark list is *normalized* when: it has no empty marks (`start === end`); marks of the same type neither overlap nor touch (such marks are merged into one); and it is sorted by `start`, then by `type` alphabetically. Marks of different types are independent and may overlap. `toggleMark` and `adjustMarks` accept lists that are not normalized (any order, overlaps, empty marks), treat them as their normalized equivalent, and always return a normalized list.

## 1. `applyOp(text: string, op: Op): string`

Returns the text after the operation. Throws `RangeError` if `pos` is not an integer from 0 to `text.length`, or, for a delete, if `length` is not a non-negative integer or `pos + length` exceeds `text.length`. Empty operations are still validated.

- `applyOp("helo", {type:"insert", pos:3, text:"l"})` → `"hello"`
- `applyOp("hello", {type:"delete", pos:1, length:3})` → `"ho"`
- `applyOp("hi", {type:"insert", pos:3, text:"!"})` → throws `RangeError`

## 2. `invertOp(text: string, op: Op): Op`

`text` is the document **before** `op`. Returns the operation that, applied to the result of `op`, restores `text`. The inverse of an insert is a delete, and the inverse of a delete is an insert (also for empty operations). Validation is the same as for `applyOp`.

- `invertOp("ab", {type:"insert", pos:1, text:"XY"})` → `{type:"delete", pos:1, length:2}`
- `invertOp("hello", {type:"delete", pos:1, length:3})` → `{type:"insert", pos:1, text:"ell"}`

## 3. `transformOp(op: Op, against: Op, opHasPriority: boolean): Op[]`

`op` and `against` were made concurrently on the same document. Returns the operations that carry out the intent of `op` on the document **after** `against` has been applied. The returned operations are applied one after another, each to the result of the previous one.

- If `op` is empty, return `[]`. Otherwise, if `against` is empty, return `[op]` unchanged.
- **Insert against insert:** if `against.pos` is before `op.pos`, `op` moves right by the length of the other text. If `against.pos` is after `op.pos`, it is unchanged. At equal positions, the operation with priority has its text first: `op` moves only if `opHasPriority` is false. `opHasPriority` matters in no other case.
- **Insert against delete:** if `op.pos` is at or before the start of the deleted range, it is unchanged. If at or after the end of the range, it moves left by the deleted length. If strictly inside, it moves to the start of the range. The inserted text is never lost.
- **Delete against insert:** if the insert is at or before `op.pos`, the delete moves right. If at or after the end of the delete's range, the delete is unchanged. If strictly inside the range, the inserted text must survive, so return two deletes: first the part before the inserted text, then the part after it.
- **Delete against delete:** characters already removed by `against` are not removed again. Return one delete covering what remains, or `[]` if nothing remains.

Examples:

- `transformOp({type:"insert", pos:2, text:"A"}, {type:"insert", pos:2, text:"BB"}, false)` → `[{type:"insert", pos:4, text:"A"}]`
- `transformOp({type:"delete", pos:1, length:4}, {type:"insert", pos:3, text:"XY"}, true)` → `[{type:"delete", pos:1, length:2}, {type:"delete", pos:3, length:2}]`
- `transformOp({type:"delete", pos:2, length:4}, {type:"delete", pos:0, length:3}, true)` → `[{type:"delete", pos:0, length:3}]`

## 4. `transformSelection(selection: Selection, op: Op, isOwn: boolean): Selection`

Moves a user's selection (a cursor when `anchor === head`) after `op` is applied. `isOwn` is true when that same user made the operation. `anchor` and `head` are each moved independently by the same rules, so a backwards selection stays backwards.

- Insert before the position: the position moves right by the inserted length.
- Insert exactly at the position: it moves right only if `isOwn`.
- Insert after it: unchanged.
- Delete: a position at or before the start of the range is unchanged; at or after the end, it moves left by the deleted length; inside, it moves to the start of the range.

Examples:

- `transformSelection({anchor:3, head:3}, {type:"insert", pos:3, text:"ab"}, true)` → `{anchor:5, head:5}`
- `transformSelection({anchor:8, head:2}, {type:"delete", pos:1, length:4}, false)` → `{anchor:4, head:1}`

## 5. `toggleMark(marks: Mark[], type: MarkType, start: number, end: number): Mark[]`

The "bold button". If **every** character from `start` to `end` already has a mark of `type`, remove that type from the range (a mark extending beyond the range keeps its outside parts, which may split it in two). Otherwise apply `type` to the whole range. Other types are not affected. If `start === end`, nothing is toggled (the normalized list is returned). Throws `RangeError` if `start` or `end` is not a non-negative integer, or `start > end`.

- `toggleMark([{type:"bold", start:0, end:3}], "bold", 2, 6)` → `[{type:"bold", start:0, end:6}]`
- `toggleMark([{type:"bold", start:0, end:10}], "bold", 3, 5)` → `[{type:"bold", start:0, end:3}, {type:"bold", start:5, end:10}]`

## 6. `adjustMarks(marks: Mark[], op: Op): Mark[]`

Moves formatting to follow a text edit. The input is normalized first, then adjusted, then normalized again. An empty operation only normalizes.

- **Insert** of `n` characters at `p`: if `p <= start`, the mark shifts right by `n` (text typed just before a mark does not join it). If `start < p <= end`, `end` grows by `n` (text typed inside or just after a mark joins it). Otherwise unchanged.
- **Delete:** `start` and `end` each move by the delete rule of `transformSelection`. Marks that become empty are removed, and same-type marks that now touch are merged.

Examples:

- `adjustMarks([{type:"bold", start:2, end:5}], {type:"insert", pos:5, text:"xx"})` → `[{type:"bold", start:2, end:7}]`
- `adjustMarks([{type:"italic", start:0, end:2}, {type:"italic", start:4, end:6}], {type:"delete", pos:2, length:2})` → `[{type:"italic", start:0, end:4}]`

## 7. `toSegments(text: string, marks: Mark[]): Segment[]`

Splits `text` into runs for rendering. The run texts concatenate to `text`; each run lists the mark types covering it, alphabetically and without duplicates; adjacent runs always have different mark lists; no run is empty. Parts of marks beyond the end of the text are ignored. Empty text gives `[]`. The input list need not be normalized.

- `toSegments("hello world", [{type:"bold", start:0, end:5}])` → `[{text:"hello", marks:["bold"]}, {text:" world", marks:[]}]`
- `toSegments("abcd", [{type:"italic", start:1, end:9}, {type:"bold", start:2, end:3}])` → `[{text:"a", marks:[]}, {text:"b", marks:["italic"]}, {text:"c", marks:["bold","italic"]}, {text:"d", marks:["italic"]}]`
