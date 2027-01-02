# Core logic for an API documentation generator

Create `src/index.ts` (other files under `src/` are fine). Use TypeScript and only the standard library. Everything is pure: values in, values out. Export the seven functions below, plus any types you like. Inputs match the stated shapes; no validation is needed beyond what is described. Source text and comments use `\n` line endings.

Shared type: `type Kind = "function" | "class" | "interface" | "type" | "enum" | "variable"`.

## 1. `parseDocComment(comment: string)`

Returns `{ summary: string, description: string, params: { name: string, description: string }[], returns: string | null, deprecated: string | null, examples: string[] }`.

`comment` is a whole doc comment. After trimming surrounding whitespace it must start with `/**` and end with `*/`, otherwise throw a `TypeError`.

**Cleaning lines.** Remove the opening `/**` and closing `*/`. From each line remove leading whitespace, then one `*` if present, then one space if present, and remove trailing whitespace. Any further indentation is kept.

**Tags.** A tag line is a cleaned line that begins (possibly after whitespace) with `@` followed by a letter. A line inside a fenced code block is never a tag line; a line whose trimmed text starts with three backticks opens or closes a fence. A tag's block is its tag line plus all following lines up to the next tag line.

**Main text** is everything before the first tag, without leading and trailing blank lines. `summary` is its first paragraph (up to the first blank line), with each line trimmed and joined by single spaces. `description` is the rest, without leading and trailing blank lines, joined by `\n` (inner blank lines and indentation are kept). Either is `""` when there is nothing.

The "joined text" of a tag means: the text after the tag word and the continuation lines, each trimmed, empty ones dropped, joined by single spaces.

- `@param`: the first whitespace-delimited word of the joined text is the name. If the next word is exactly `-`, drop it. The rest is the description (may be `""`). A `@param` with no name is ignored. Keep source order.
- `@returns` or `@return`: `returns` is the joined text; if repeated, the last wins; `null` if absent.
- `@deprecated`: `deprecated` is the joined text, `""` for a bare tag, `null` if absent.
- `@example`: the example is any text after the tag word on the tag line (trimmed; omitted if empty) followed by the continuation lines with their indentation kept, without leading and trailing blank lines, joined by `\n`. Empty examples are omitted.
- Other tags and their blocks are ignored.

Example: `parseDocComment("/**\n * Adds two\n * numbers.\n *\n * Works on floats.\n * @param a - first\n * @param b second\n *   value\n * @returns the sum\n */")` returns
`{ summary: "Adds two numbers.", description: "Works on floats.", params: [{ name: "a", description: "first" }, { name: "b", description: "second value" }], returns: "the sum", deprecated: null, examples: [] }`

Example: `parseDocComment("/** @deprecated */")` returns
`{ summary: "", description: "", params: [], returns: null, deprecated: "", examples: [] }`

## 2. `extractExports(source: string)`

Returns `{ name: string, kind: Kind, line: number, comment: string | null }[]` in source order; `line` is 1-based.

A declaration is a line that starts, with no indentation, with `export`, then optionally `default`, then optionally `declare`, then one of: `function`, `async function`, `class`, `abstract class`, `interface`, `type`, `enum`, `const enum`, `const`, `let`, `var`; then the name (`[A-Za-z_$][A-Za-z0-9_$]*`). Words are separated by whitespace; a generator `*` may follow `function`, with or without spaces around it. `const`, `let` and `var` give kind `"variable"`; `const enum` gives `"enum"`. Only the first name of a variable statement is reported. Everything else is ignored, including `export { … }`, `export type { … }`, `export * from`, anonymous default exports, and any line that begins inside a block comment. You may assume `/*` and `*/` never occur inside strings, template literals or `//` comments.

`comment` is the doc comment attached to the declaration: a block that starts with `/**` (only whitespace before it on its line) and whose closing `*/` ends the line immediately above the declaration (trailing whitespace allowed; no blank line between). The value is the source text from `/**` through `*/` inclusive. Otherwise it is `null`; plain `/* */` blocks do not count.

A function name declared several times (overloads) produces one entry, at the position and line of the first, whose `comment` is the first non-null one among them.

Example: `extractExports("/** Hi. */\nexport async function hi() {}\n\nexport const A = 1;")` returns
`[{ name: "hi", kind: "function", line: 2, comment: "/** Hi. */" }, { name: "A", kind: "variable", line: 4, comment: null }]`

Example: `extractExports("export default abstract class Base {}\nexport * from './x';\nexport declare const enum Color {}")` returns
`[{ name: "Base", kind: "class", line: 1, comment: null }, { name: "Color", kind: "enum", line: 3, comment: null }]`

## 3. `formatType(type: TypeNode): string`

`TypeNode` is one of:

- `{ kind: "name", name: string, args?: TypeNode[] }`
- `{ kind: "array", element: TypeNode }`
- `{ kind: "union", types: TypeNode[] }`
- `{ kind: "intersection", types: TypeNode[] }`
- `{ kind: "function", params: { name: string, type: TypeNode, optional?: boolean }[], returns: TypeNode }`
- `{ kind: "object", properties: { name: string, type: TypeNode, optional?: boolean, readonly?: boolean }[] }`

Rules:

- name: `Name`, or `Name<A, B>` when `args` is non-empty.
- array: element followed by `[]`; the element is parenthesised if it is a union with two or more members, an intersection with two or more members, or a function.
- union: members joined by ` | `; function members are parenthesised. Members that render identically appear once (first position). An empty union is `never`.
- intersection: members joined by ` & `; function members and unions with two or more members are parenthesised. An empty intersection is `unknown`.
- A union or intersection with exactly one member is treated everywhere exactly as that member (this affects parentheses). Empty ones render as `never` / `unknown` and are never parenthesised.
- function: `(a: A, b?: B) => R`. The return type is never parenthesised.
- object: `{}` when empty, otherwise `{ readonly a?: A; b: B }`. A property name that does not match `[A-Za-z_$][A-Za-z0-9_$]*` is written as a JSON string (double-quoted).

Example: `formatType({ kind: "array", element: { kind: "union", types: [{ kind: "name", name: "string" }, { kind: "name", name: "number" }] } })` returns `"(string | number)[]"`

Example: `formatType({ kind: "object", properties: [{ name: "content-type", type: { kind: "name", name: "Map", args: [{ kind: "name", name: "string" }, { kind: "name", name: "T" }] }, optional: true }] })` returns `"{ \"content-type\"?: Map<string, T> }"`

## 4. `formatSignature(fn: FunctionInfo, maxWidth?: number): string`

`FunctionInfo` is `{ name: string, typeParams?: { name: string, constraint?: TypeNode, default?: TypeNode }[], params: { name: string, type: TypeNode, optional?: boolean, rest?: boolean, defaultValue?: string }[], returns: TypeNode }`. `maxWidth` defaults to 80. Types are rendered as by `formatType`.

The one-line form is `function name<T extends C = D, U>(p1, p2): R`, with the angle brackets omitted when there are no type parameters. A parameter is `name: T`; optional: `name?: T`; rest: `...name: T`; with a default value: `name: T = value` (no `?`, even if `optional` is true).

If the one-line form is longer than `maxWidth` characters and there is at least one parameter, use the multi-line form: the first line ends after `(`, each parameter is on its own line indented by two spaces and followed by `,` (except a rest parameter, which gets no comma), and the last line is `): R`. Lines are joined by `\n`. Type parameters stay on the first line.

Example: `formatSignature({ name: "id", typeParams: [{ name: "T" }], params: [{ name: "x", type: { kind: "name", name: "T" } }], returns: { kind: "name", name: "T" } })` returns `"function id<T>(x: T): T"`

Example: `formatSignature({ name: "join", params: [{ name: "sep", type: { kind: "name", name: "string" }, defaultValue: "\",\"" }, { name: "parts", type: { kind: "array", element: { kind: "name", name: "string" } }, rest: true }], returns: { kind: "name", name: "string" } }, 30)` returns
`"function join(\n  sep: string = \",\",\n  ...parts: string[]\n): string"`

## 5. `assignAnchors(names: string[]): string[]`

Returns one page anchor per name, in the same order, all distinct. The base anchor is the name lowercased, with every run of characters other than `a-z` and `0-9` replaced by a single `-`, and leading and trailing `-` removed; if nothing is left it is `symbol`. A name gets its base anchor if no earlier name received it; otherwise it gets the first of `base-1`, `base-2`, … that no earlier name received.

Example: `assignAnchors(["User", "user", "getUser"])` returns `["user", "user-1", "getuser"]`

Example: `assignAnchors(["a", "A", "a-1", "$"])` returns `["a", "a-1", "a-1-1", "symbol"]`

## 6. `resolveLinks(text: string, anchors: Record<string, string>): { text: string, unresolved: string[] }`

Replaces inline link tags with Markdown links. The forms are `{@link Target}`, `{@link Target|label}` and `{@link Target label}`. `Target` contains no whitespace, `|`, `}` or backtick; the label contains no `}` or backtick and is trimmed; a missing or empty label means the target is the label.

- A target starting with `http://` or `https://` becomes `[label](Target)`.
- A target that is an own key of `anchors` becomes `[label](#anchor)`, using that key's value.
- Otherwise the tag is replaced by the bare label and the target is listed in `unresolved` (each once, in order of first appearance).

Text inside inline code (between a pair of single backticks, paired left to right) is left untouched. A backtick with no partner is ordinary text. You need not handle multi-backtick fences.

Example: `resolveLinks("See {@link User} and {@link Role | roles}.", { User: "user" })` returns `{ text: "See [User](#user) and roles.", unresolved: ["Role"] }`

Example: ``resolveLinks("`{@link A}` {@link https://x.dev the docs}", {})`` returns ``{ text: "`{@link A}` [the docs](https://x.dev)", unresolved: [] }``

## 7. `groupSymbols(symbols: { name: string, kind: Kind, deprecated?: boolean }[]): { title: string, names: string[] }[]`

Builds the navigation sidebar. Groups appear in this order, with these titles: `Classes`, `Interfaces`, `Types`, `Enums`, `Functions`, `Variables`. Empty groups are omitted. Within a group, non-deprecated symbols come before deprecated ones; each part is ordered by lowercased name, compared by character code (not locale), with ties broken by comparing the original names by character code. The input is not modified.

Example: `groupSymbols([{ name: "run", kind: "function" }, { name: "App", kind: "class" }])` returns `[{ title: "Classes", names: ["App"] }, { title: "Functions", names: ["run"] }]`

Example: `groupSymbols([{ name: "a", kind: "type", deprecated: true }, { name: "b", kind: "type" }, { name: "B", kind: "type" }])` returns `[{ title: "Types", names: ["B", "b", "a"] }]`
