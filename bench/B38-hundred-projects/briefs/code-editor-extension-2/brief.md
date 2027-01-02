# Editor extension core: positions, edits, comments, snippets and enablement conditions

Implement the logic below in TypeScript in `src/index.ts`. Use only the standard library. Everything is pure: no function may modify its arguments.

Export these functions (and types):

```ts
type Position = { line: number; character: number };
type Range = { start: number; end: number };          // offsets, end exclusive
type TextEdit = { start: number; end: number; newText: string };
type Tabstop = { index: number; start: number; end: number };
type Context = Record<string, string | number | boolean | undefined>;

positionAt(text: string, offset: number): Position
offsetAt(text: string, position: Position): number
applyEdits(text: string, edits: TextEdit[]): string
adjustRange(range: Range, edit: TextEdit): Range | null
toggleLineComment(lines: string[], marker: string): string[]
expandSnippet(template: string): { text: string; tabstops: Tabstop[] }
evaluateWhen(expression: string, context: Context): boolean
```

All offsets and `character` values count UTF-16 code units (ordinary JavaScript string indices).

## 1. Positions and offsets

Lines and characters are zero-based. A line ends at `\n`, `\r\n` (one terminator) or a lone `\r`. The text after the last terminator is a line, even if empty: `"a\n"` has two lines and `""` has one. All numeric inputs here are integers.

`positionAt` returns the position of an offset. Offsets below 0 are treated as 0, and offsets above `text.length` as `text.length`. The offset between the `\r` and `\n` of a `\r\n` gives the position at the end of that line (the same as the offset of the `\r`).

`offsetAt` is the reverse. A negative line gives 0. A line past the last line gives `text.length`. Otherwise `character` is clamped to between 0 and the length of that line, not counting its terminator.

Examples:
- `positionAt("ab\r\ncd", 5)` → `{ line: 1, character: 1 }`
- `positionAt("ab\r\ncd", 3)` → `{ line: 0, character: 2 }`
- `offsetAt("ab\r\ncd", { line: 1, character: 1 })` → `5`
- `offsetAt("ab\r\ncd", { line: 0, character: 99 })` → `2`

## 2. Applying edits

Each edit replaces the characters from `start` up to `end` with `newText`. All offsets refer to the original text, and the edits may be given in any order.

- Throw `RangeError` if any edit has a non-integer offset, `start < 0`, `end > text.length`, or `start > end`.
- Throw an `Error` that is not a `RangeError` if two (individually valid) edits overlap. Edits `a` and `b` overlap when `a.start < b.end` and `b.start < a.end`. So touching edits are allowed, as is an insertion (`start === end`) at either boundary of a replacement, but an insertion strictly inside a replaced range is an overlap.
- Several insertions at the same offset appear in the order they have in the array.
- An insertion at the start of a replaced range appears before the replacement text, whatever the array order.

Examples:
- `applyEdits("hello world", [{start:6,end:11,newText:"there"}, {start:0,end:1,newText:"J"}])` → `"Jello there"`
- `applyEdits("ac", [{start:1,end:1,newText:"x"}, {start:1,end:1,newText:"y"}])` → `"axyc"`

## 3. Keeping a range in place across an edit

A highlighted range (for example a reported problem) must follow the text when the document changes. `adjustRange` takes a valid range and one valid edit and returns the new range. Let `delta = newText.length - (edit.end - edit.start)`. Apply the **first** rule that matches:

1. `edit.end <= range.start`: shift both ends by `delta`. (So an insertion exactly at the range start pushes the range right.)
2. `edit.start >= range.end`: unchanged. (An insertion exactly at the range end does not grow it.)
3. The edit covers the whole range (`edit.start <= range.start` and `edit.end >= range.end`, including an exact match): return `null`.
4. The edit lies within the range (`edit.start >= range.start` and `edit.end <= range.end`): keep `start`, add `delta` to `end`.
5. The edit overlaps the start of the range: the new start is `edit.start + newText.length` and the new end is `range.end + delta`.
6. The edit overlaps the end of the range: keep `start`, the new end is `edit.start`.

Examples:
- `adjustRange({start:5,end:10}, {start:0,end:0,newText:"ab"})` → `{start:7,end:12}`
- `adjustRange({start:5,end:10}, {start:3,end:7,newText:"x"})` → `{start:4,end:7}`
- `adjustRange({start:5,end:10}, {start:5,end:10,newText:"new"})` → `null`

## 4. Toggling line comments

`toggleLineComment` takes the selected lines (without terminators) and a comment marker such as `//` or `#`. Throw an `Error` if the marker is empty. "Whitespace" here means spaces and tabs, each counting as one character. A line that is empty or only whitespace is blank: it is returned unchanged and ignored in every decision below. If there are no non-blank lines, return the lines as they are.

- If every non-blank line has the marker immediately after its leading whitespace, **uncomment**: remove that one marker from each, plus one space directly after it if there is one.
- Otherwise **comment** every non-blank line (including any already commented): insert the marker followed by one space at the same column on all of them, namely the smallest leading-whitespace length among the non-blank lines.

Examples:
- `toggleLineComment(["  a", "", "    b"], "//")` → `["  // a", "", "  //   b"]`
- `toggleLineComment(["  // a", "  //b"], "//")` → `["  a", "  b"]`

## 5. Expanding snippets

`expandSnippet` turns a snippet template into the text to insert, plus the locations of its tabstops as offsets into that text.

- `$N` and `${N}` are tabstops, where `N` is one or more digits (read as a decimal number; `$N` takes all consecutive digits).
- `${N:default}` is a tabstop with default text. The default ends at the first unescaped `}`. Inside it, `$` is an ordinary character (there is no nesting).
- `\$`, `\}` and `\\` produce `$`, `}` and `\`, both inside and outside defaults. A backslash before any other character, or at the very end, is an ordinary backslash.
- A `$` that does not begin one of the three complete forms (including an unterminated `${1:abc`) is an ordinary character, and reading continues with the character after it.
- The same index may occur several times. Every occurrence of an index shows the same text: the default of the first occurrence of that index written in the `${N:default}` form (even an empty default), including at occurrences that come before it. Other defaults for that index are ignored. If there is none, the text is empty.

Return one `tabstops` entry for every occurrence, ordered by index ascending except that index 0 (the final cursor position) comes after all others; occurrences of the same index are ordered by position.

Examples (templates are shown as the actual characters, not as JavaScript literals):
- `for (${1:i} = 0; $1 < $2; $1++) {$0}` → `{ text: "for (i = 0; i < ; i++) {}", tabstops: [{index:1,start:5,end:6}, {index:1,start:12,end:13}, {index:1,start:18,end:19}, {index:2,start:16,end:16}, {index:0,start:24,end:24}] }`
- `cost: \$5 $x` → `{ text: "cost: $5 $x", tabstops: [] }`

## 6. Enablement conditions

`evaluateWhen` decides whether a command is enabled, given a condition such as `editorFocus && lang == 'python'`.

- A **key** matches `[A-Za-z_][A-Za-z0-9_.]*`. No key names are special (`true` is just a key).
- A key on its own is true when its context value is truthy; a missing key is false.
- `key == value` and `key != value` compare. The left side must be a key. The value is either a single-quoted string (no escape sequences; it may contain any character except `'`, and may be empty) or a bare word matching `[A-Za-z0-9_.-]+`. A bare word is a literal, never a key lookup. `==` is true when the key's value is not `undefined` and `String(value)` equals the literal; `!=` is the exact negation of `==`.
- `!`, `&&`, `||` and parentheses combine conditions. `!` binds tightest, then `&&`, then `||`. `!` may precede a key, a parenthesised expression or another `!`, but not a comparison: `!a == b` is a syntax error, while `!(a == b)` is fine.
- Spaces and tabs may appear between tokens.
- An expression that is empty or only spaces and tabs is true.
- Anything else that does not fit these rules throws `SyntaxError`. The whole expression is checked, even parts whose value cannot affect the result.

Examples:
- `evaluateWhen("editorFocus && lang == 'python'", { editorFocus: true, lang: "python" })` → `true`
- `evaluateWhen("!readonly && (tabs != 1 || dirty)", { tabs: 1, dirty: false })` → `false`
