# Codemod core: safe edits, suppression, templates and run reports

Build the core logic of a codemod that moves source code from an old API to a new one. Finding the old API calls is done elsewhere. Your code takes the proposed changes and applies them safely.

Create `src/index.ts` (you may add other files under `src/`). Use only the TypeScript/JavaScript standard library. Export the seven functions below by name. All are pure: they take values, return values and never modify their arguments.

## Conventions

- An **offset** is a 0-based index into the source string in UTF-16 code units (ordinary string indexing).
- Lines are ended by `\n` only. In `\r\n`, the `\r` is the last character of its line. A lone `\r` does not end a line.
- An **edit** (`Edit`) is `{ start: number; end: number; text: string }`: replace the characters from `start` (inclusive) to `end` (exclusive) with `text`. `start === end` is an insertion.
- An edit is valid if `start` and `end` are integers and `0 <= start <= end <= source.length`.

## 1. `positionAt(source: string, offset: number): { line: number; column: number }`

Returns the 1-based line and 1-based column of an offset. `offset` may equal `source.length`. An offset that points at a `\n` belongs to the line that the `\n` ends. Throws `RangeError` if `offset` is not an integer in `0..source.length`.

- `positionAt("ab\ncd", 4)` → `{ line: 2, column: 2 }`
- `positionAt("ab\ncd", 2)` → `{ line: 1, column: 3 }`

## 2. `applyEdits(source: string, edits: Edit[]): string`

Applies all edits and returns the new source. All offsets refer to the original source, and the edits may be given in any order.

- If any edit is invalid, throw `RangeError`. All edits are validated before conflicts are looked for.
- Exact duplicates (same `start`, `end` and `text`) count as one edit.
- Two distinct edits **conflict** if: their ranges share at least one character; or one is an insertion strictly inside the other's range; or both are insertions at the same offset. A conflict throws an `Error` whose `name` is `"EditConflictError"`.
- Ranges that only touch do not conflict. An insertion at the `start` of a replaced range goes before the replacement text; an insertion at its `end` goes after it.

Examples:

- `applyEdits("old(a, b)", [{start:7,end:8,text:"c"}, {start:0,end:3,text:"next"}])` → `"next(a, c)"`
- `applyEdits("abc", [{start:1,end:2,text:"X"}, {start:1,end:1,text:"<"}, {start:2,end:2,text:">"}])` → `"a<X>c"`

## 3. `partitionEdits(source: string, edits: Edit[]): { kept: Edit[]; skipped: Edit[] }`

Splits edits into those allowed and those suppressed by comments in the source. Both lists keep the input order. Duplicates and conflicts are not examined. Any invalid edit throws `RangeError`.

A **directive** is `//`, then zero or more spaces or tabs, then one of the words below, then whitespace or the end of the line. This is a plain text match on each line: it counts even inside a string literal. Block comments (`/* ... */`) are not recognised.

| Word | Suppresses |
| --- | --- |
| `codemod-ignore-file` | every line, wherever the directive is |
| `codemod-ignore-line` | the line it is on |
| `codemod-ignore-next-line` | the following line (not its own) |
| `codemod-ignore-start` | every line from this one... |
| `codemod-ignore-end` | ...through this one, inclusive |

Blocks do not nest: after any number of `start` lines, the first `end` closes the block. A block with no `end` runs to the end of the source. An `end` with no open block does nothing.

An edit touches every line from the line of `start` through the line of its last replaced character (`end - 1`). An insertion touches only the line of `start`. An edit is skipped if **any** line it touches is suppressed.

Examples:

- `partitionEdits("a\n// codemod-ignore-next-line\nb", [{start:0,end:1,text:"A"}, {start:30,end:31,text:"B"}])` → `{ kept: [{start:0,end:1,text:"A"}], skipped: [{start:30,end:31,text:"B"}] }`
- `partitionEdits("x // codemod-ignore-line\ny", [{start:0,end:1,text:"X"}, {start:25,end:26,text:"Y"}])` → `{ kept: [{start:25,end:26,text:"Y"}], skipped: [{start:0,end:1,text:"X"}] }`

## 4. `reindent(source: string, offset: number, replacement: string): string`

Adjusts a (possibly multi-line) replacement so that it fits the indentation at the place where it will be inserted. It returns only the adjusted replacement. Throws `RangeError` if `offset` is not an integer in `0..source.length`.

- The **target indent** is the run of spaces and tabs at the beginning of the source line containing `offset` (the whole run, even if `offset` is inside it).
- Split `replacement` into lines at `\n` or `\r\n`.
- The first line is returned unchanged.
- A later line containing only spaces and tabs (or nothing) becomes empty.
- From the other later lines, find the longest leading run of spaces and tabs that they all start with, compared character by character (a tab and a space differ). Remove it from each of them, then put the target indent in front.
- Join the lines with `\r\n` if `source` contains `\r\n` anywhere, otherwise with `\n`.

Examples:

- `reindent("if (x) {\n    old();\n}", 13, "next({\n  a: 1,\n})")` → `"next({\n      a: 1,\n    })"`
- `reindent("\told();", 1, "f(\nx,\n\n)")` → `"f(\n\tx,\n\n\t)"`

## 5. `fillTemplate(template: string, captures: Record<string, string>): string`

Builds replacement code from a template and the pieces captured from the old code. Scanning left to right:

- `$$` produces a single `$`.
- `$name` or `${name}` is replaced by `captures[name]`. A name is either a letter or `_` followed by letters, digits or `_` (ASCII only), or a run of digits. The longest possible name is taken, so `$ab` is the name `ab`, while `$1ab` is the name `1` followed by the text `ab`.
- Any other `$` is kept as is, including `${` that is not followed by a valid name and then `}`.
- If a referenced name is not an own property of `captures`, throw an `Error` whose `name` is `"MissingCaptureError"`. An empty string is a valid value. Unused captures are fine.
- Inserted values are never scanned again.

Examples:

- `fillTemplate("next($1, { retries: ${count} })", { "1": "url", count: "3" })` → `"next(url, { retries: 3 })"`
- ``fillTemplate("`$${id}-$x`", { x: "$y" })`` → ``"`${id}-$y`"``

## 6. `planMigrations(migrations: { id: string; version: string }[], from: string, to: string): string[]`

Each migration belongs to the library version that introduced its API change. Return the ids of the migrations needed to upgrade from version `from` to version `to`: those with `from < version <= to`.

- A version is exactly three dot-separated runs of digits (`"2.0.10"`), compared numerically part by part.
- Order by version ascending; migrations with the same version are ordered by `id` using plain string comparison (`<`).
- `from` equal to `to` gives `[]`.
- Throw `RangeError` if `from`, `to` or any migration's version is malformed, or if `from` is greater than `to`.
- Throw an `Error` if two migrations share an `id`, even if neither would be selected.

Examples:

- `planMigrations([{id:"b",version:"2.10.0"}, {id:"a",version:"2.9.0"}, {id:"z",version:"1.0.0"}], "1.0.0", "2.10.0")` → `["a", "b"]`
- `planMigrations([{id:"y",version:"2.0.0"}, {id:"x",version:"2.0.0"}, {id:"w",version:"3.0.0"}], "1.5.0", "2.0.0")` → `["x", "y"]`

## 7. `summarizeRun(results: FileResult[]): string`

`FileResult` is `{ path: string; status: "changed" | "unchanged" | "error"; applied: number; skipped: number; message?: string }`.

Returns a text report, lines joined by `\n` with no trailing newline.

- Line 1: `N files: C changed, U unchanged, E errored`. Write `1 file` when N is 1.
- Line 2: `A edits applied, S skipped`, totals over all results whose status is not `error`. Write `1 edit applied` when A is 1.
- Then one line, indented by two spaces, for each of the following results, sorted by `path` using plain string comparison:
  - changed: `M path (A applied)`, or `M path (A applied, K skipped)` when its skipped count K is above 0;
  - unchanged with a skipped count K above 0: `S path (K skipped)` (`S` is a literal letter);
  - error: `E path: message`, using only the first line of `message` (split at `\n` or `\r\n`), or `unknown error` if `message` is missing or empty.
- Unchanged results with nothing skipped are not listed.

Examples:

- `summarizeRun([])` → `"0 files: 0 changed, 0 unchanged, 0 errored\n0 edits applied, 0 skipped"`
- `summarizeRun([{path:"b.ts",status:"error",applied:0,skipped:0,message:"bad syntax\nat line 2"}, {path:"a.ts",status:"changed",applied:1,skipped:2}])` → `"2 files: 1 changed, 0 unchanged, 1 errored\n1 edit applied, 2 skipped\n  M a.ts (1 applied, 2 skipped)\n  E b.ts: bad syntax"`
