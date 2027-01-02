# Core logic for an API-migration codemod

Build the text-processing core of a codemod that moves TypeScript/JavaScript source from an old API to a new one. Every function takes values and returns values; nothing reads or writes files.

Create `src/index.ts` and export the seven functions below from it (other files under `src/` are allowed). Use only the standard library; do not use a parser package.

## Assumptions about input
Source text contains no regular-expression literals, no JSX, and no template literals nested inside a `${...}`. Identifiers are ASCII (`A-Z a-z 0-9 _ $`).

## 1. `maskNonCode(source: string): string`
Returns a string of the same length in which text that is not code is blanked with spaces, so that later searches cannot match inside it.

- Line comments (`//` up to, not including, the newline) and block comments (`/* ... */`) are blanked entirely, delimiters included.
- In `'...'`, `"..."` and `` `...` `` literals the two quote characters are kept and everything between them is blanked (including any `${...}` in a template).
- A backslash inside a literal escapes the next character, so an escaped quote does not close it.
- `\n` and `\r` are never replaced.
- An unterminated `'` or `"` literal ends at the end of its line. An unterminated template or block comment runs to the end of the input.
- Comment markers inside literals, and quotes inside comments, have no effect.

```ts
maskNonCode(`a('x,y'); // hi`)   // => `a('   ');      `
maskNonCode(`/* a\nb */ c`)      // => `    \n     c`
```

## 2. `offsetToPosition(source: string, offset: number): { line: number; column: number }`
Converts a character offset to a 1-based line and column, for reports. Only `\n` ends a line (a `\r` is an ordinary character), and the `\n` itself belongs to the line it ends. `offset` may equal `source.length`. Throws `RangeError` if `offset` is not an integer from 0 to `source.length`.

```ts
offsetToPosition("ab\ncd", 4)  // => { line: 2, column: 2 }
offsetToPosition("ab\ncd", 2)  // => { line: 1, column: 3 }
```

## 3. `applyEdits(source: string, edits: { start: number; end: number; text: string }[]): string`
Replaces each range `[start, end)` with `text`. All offsets refer to the original source, and the array may be in any order. `start === end` is an insertion.

- Throws `RangeError` if any offset is not an integer, or unless `0 <= start <= end <= source.length`.
- Throws `RangeError` if two edits overlap: two replacements sharing at least one character, or an insertion strictly inside a replaced range.
- Touching edits are fine. An insertion at a replacement's `start` goes before the replacement text; one at its `end` goes after it.
- Several insertions at the same offset appear in the order they have in the array.
- The input array is not modified.

```ts
applyEdits("hello world", [{start: 6, end: 11, text: "there"}, {start: 0, end: 5, text: "hi"}])  // => "hi there"
applyEdits("ab", [{start: 1, end: 1, text: "1"}, {start: 1, end: 1, text: "2"}])                  // => "a12b"
```

## 4. `splitArguments(text: string): string[]`
`text` is what lies between the parentheses of a call. Split it at top-level commas: commas not nested inside `()`, `[]` or `{}`, and not inside a literal or comment. Angle brackets are not brackets here.

- Each piece is trimmed of surrounding whitespace; comments stay part of their piece.
- Whitespace-only input gives `[]`.
- A single trailing comma is allowed and produces no extra argument.
- Any other empty piece (`a,,b`, `,a`) throws `SyntaxError`.
- Unbalanced or mismatched brackets (outside literals and comments) throw `SyntaxError`.

```ts
splitArguments("a, f(b, c), [d, e]")      // => ["a", "f(b, c)", "[d, e]"]
splitArguments(" 'x,y', {k: 1, j: 2}, ")  // => ["'x,y'", "{k: 1, j: 2}"]
```

## 5. `findCalls(source: string, callee: string): { start: number; openParen: number; end: number; args: string[] }[]`
Finds calls of `callee`, a plain or dotted name such as `get` or `api.get`. `start` is the offset of the name, `openParen` that of `(`, `end` is just after the matching `)`, and `args` is `splitArguments` of the original text between them.

- The name must appear in code (not in a literal or comment), written exactly, with no spaces around its dots.
- The character before it must not be an identifier character or a `.` (so `my.api.get(` and `x?.api.get(` do not match `api.get`). The exception is spread syntax: a name directly after `...` does match.
- The character after the name must not continue it: only whitespace and comments may lie between the name and `(`.
- A declaration is not a call: skip a name whose preceding word is `function`.
- The matching `)` is found by counting parentheses in code only. If there is none, that occurrence is ignored.
- All calls are returned, including ones nested in another's arguments, ordered by `start`.

```ts
findCalls("x = get(1, 2);", "get")  // => [{ start: 4, openParen: 7, end: 13, args: ["1", "2"] }]
findCalls("f(f(a))", "f")
// => [{ start: 0, openParen: 1, end: 7, args: ["f(a)"] }, { start: 2, openParen: 3, end: 6, args: ["a"] }]
```

## 6. `callsToOptions(source: string, rule: { callee: string; newCallee?: string; params: string[] }): { code: string; changed: number; skipped: number[] }`
Migrates positional-argument calls (found as in `findCalls`) to a single options object, optionally renaming the function. `params[i]` is the property name for argument `i`.

A call is **skipped** if any of these hold:
- it has more arguments than `params`;
- an argument begins with `...`;
- an argument contains a comment (comment markers inside a string do not count);
- it has exactly one argument and that argument begins with `{` (taken to be migrated already).

A skipped call keeps its name, parentheses, commas and spacing, and its original `start` offset is listed in `skipped` (ascending).

Otherwise:
- The name becomes `newCallee` (default: `callee`). Text between the name and `(` is preserved.
- The parentheses and their contents become `({ p1: a1, p2: a2 })`: one space inside each brace, properties separated by `, `.
- If an argument's text is identical to its property name, use shorthand (`url` rather than `url: url`).
- An argument that is exactly `undefined` is left out.
- If no properties remain (including a call with no arguments), the result is `()`.

Calls nested inside arguments are migrated too, whether or not the outer call is skipped. `changed` counts the calls that were not skipped and whose text came out different.

```ts
callsToOptions("get(url, 5)", { callee: "get", newCallee: "request", params: ["url", "timeout"] })
// => { code: "request({ url, timeout: 5 })", changed: 1, skipped: [] }
callsToOptions("f(1, 2, 3); f(x, undefined)", { callee: "f", params: ["a", "b"] })
// => { code: "f(1, 2, 3); f({ a: x })", changed: 1, skipped: [0] }
```

## 7. `migrateImports(source: string, rule: { from: string; to: string; names: Record<string, string> }): { code: string; count: number }`
Moves named imports from module `from` to module `to`, renaming exports according to `names` (old export name to new).

It handles statements of the form `import { ... } from '...'` or `import type { ... } from '...'`, with either quote style and an optional `;`, possibly spanning several lines, where `import` is the first non-whitespace text on its line and is real code. The module must equal `from` exactly. Everything else (default, namespace and side-effect imports, re-exports) is left alone, as is a statement with a comment between its braces. The braces are never empty.

Each specifier is `name` or `name as local`, optionally prefixed by `type `.
- If `name` is a key of `names`, the imported name changes but the **local binding is kept**: `old` becomes `new as old`.
- `as` is written only when the imported and local names differ (so `old as fresh` with `old → fresh` becomes `fresh`).
- Other specifiers are kept; they move to `to` as well.
- Specifiers that come out textually identical are merged, keeping the first position.

A matched statement is rewritten on one line as `import { a, b } from 'to'` (or `import type { ... }`), keeping its indentation, quote character, and presence or absence of `;`. Text outside matched statements is unchanged. `count` is the number of statements rewritten.

```ts
migrateImports(`import { get, put as p } from "old";`, { from: "old", to: "new", names: { get: "fetch" } })
// => { code: `import { fetch as get, put as p } from "new";`, count: 1 }
migrateImports("import type {\n  A,\n  B as C,\n} from 'old'", { from: "old", to: "new", names: { B: "C" } })
// => { code: "import type { A, C } from 'new'", count: 1 }
```
