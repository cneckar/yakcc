# Core logic for a bundler transform plugin

Implement the pure logic that sits behind a build tool plugin, in TypeScript. Create `src/index.ts` and export the eight functions below from it (other files under `src/` are allowed). Use only the standard library. No file system, network, clock or bundler APIs: every function takes values and returns values, synchronously, and must not mutate its arguments.

"Throws" means throwing an `Error` (or a subclass). Messages are not checked except where stated.

## 1. `parseModuleId(id: string): { path: string; query: Record<string, string>; hash: string; virtual: boolean }`

Splits a module id into its parts.

- If the id starts with the NUL character `\0`, `virtual` is `true` and that one character is removed before anything else happens. Otherwise `virtual` is `false`.
- The fragment starts at the first `#` that is **not** the first character of the remaining string (a leading `#`, as in `#internal/x`, is part of the path). `hash` is everything after that `#`, or `""` if there is none. A `?` inside the fragment belongs to the fragment.
- In what is left, the query starts at the first `?`. `path` is everything before it.
- The query is split on `&`. Empty pieces are ignored. Each piece is split at its first `=` into key and value; a piece without `=` has the value `""`. A repeated key keeps its last value. Nothing is percent-decoded.

Examples:

- `parseModuleId("/src/App.vue?vue&type=style&index=0#top")` → `{ path: "/src/App.vue", query: { vue: "", type: "style", index: "0" }, hash: "top", virtual: false }`
- `parseModuleId("\0virtual:env")` → `{ path: "virtual:env", query: {}, hash: "", virtual: true }`

## 2. `createFilter(options: { include?: string | string[]; exclude?: string | string[] }): (id: string) => boolean`

Builds a predicate that decides whether the plugin should handle a module.

- An id starting with `\0` is always rejected.
- Otherwise every `\` in the id is turned into `/`, and the query and fragment are removed (same rules as `parseModuleId`). The resulting path is what gets matched. Patterns are used as written.
- An id is rejected if it matches any `exclude` pattern. Otherwise it is accepted if `include` is missing or an empty array, or if it matches any `include` pattern.

Pattern syntax (case-sensitive; a pattern must match the whole of what it is compared with):

- A pattern containing no `/` is compared with the file name only (the part after the last `/`). A pattern containing `/` is compared with the whole path.
- `*` matches any run of characters, possibly empty, not including `/`. Leading dots are not special.
- `?` matches exactly one character other than `/`.
- `**` is only used as a complete segment. Followed by `/` (as in `**/x` or `a/**/x`) it matches zero or more whole directories. The empty segment before a leading `/` counts as a directory, so `**/*.ts` matches `/a.ts`. At the end of a pattern (`a/**`) it matches one or more remaining segments, so `a/**` matches `a/b` and `a/b/c` but not `a`.
- `{x,y,z}` matches any one of the comma-separated alternatives. Alternatives may contain `*` and `?`. Braces are always balanced, are not nested and contain no `/`.
- Every other character, including `.`, `+`, `(`, `[`, matches only itself.

Examples:

- With `f = createFilter({ include: "**/*.{ts,tsx}", exclude: "**/node_modules/**" })`: `f("/app/src/a.tsx?raw")` → `true`; `f("/app/node_modules/x/i.ts")` → `false`
- With `g = createFilter({ include: ["*.css"] })`: `g("C:\\proj\\style.css")` → `true`; `g("/proj/style.scss")` → `false`

## 3. `resolveAlias(specifier: string, aliases: { find: string; replacement: string }[]): string | null`

Rewrites an import specifier using an alias table.

- A specifier starting with `\0` gives `null`.
- The query and fragment are not part of matching and are appended unchanged to the result. They begin at the first `?`, or the first `#` that is not the first character, whichever comes first.
- An entry matches when the remaining path equals `find`, or starts with `find` followed by `/`. So `@` matches `@/a` but not `@scope/a`.
- If `find` ends with `$`, the `$` is removed and the entry matches only on exact equality.
- The first matching entry in array order wins. The result is `replacement` followed by the part of the path after `find`. If `replacement` ends with `/` and that part starts with `/`, only one `/` is kept at the join.
- The result is not run through the aliases again. If nothing matches, return `null`.

Examples:

- `resolveAlias("@/utils/fmt?raw", [{ find: "@", replacement: "/src" }])` → `"/src/utils/fmt?raw"`
- `resolveAlias("vue/server", [{ find: "vue$", replacement: "vue/dist/vue.esm.js" }])` → `null`

## 4. `formatFileName(pattern: string, asset: { path: string; hash: string }): string`

Builds an output file name for an emitted asset.

- Every `\` in `asset.path` is turned into `/`. The file name is the part after the last `/`; the directory is the part before that `/`, or `""` if there is no `/`.
- The extension starts at the last `.` of the file name, unless that `.` is its first character (`.env` has no extension).
- Placeholders, each of which may appear any number of times: `[name]` (file name without extension), `[ext]` (extension without the dot), `[extname]` (extension with the dot), `[dir]` (directory), `[hash]` (the whole of `asset.hash`), `[hash:N]` (its first N characters, N a positive integer; if N exceeds the length, the whole hash). `[ext]` and `[extname]` are `""` when there is no extension.
- Any other text in square brackets, including `[hash:0]`, throws.
- Inserted values are never themselves expanded.
- After substitution, each run of several `/` becomes one, and then a leading `/` is removed.

Examples:

- `formatFileName("assets/[name]-[hash:6][extname]", { path: "src/img/logo.png", hash: "a1b2c3d4e5" })` → `"assets/logo-a1b2c3.png"`
- `formatFileName("[dir]/[name].[ext]", { path: "main.css", hash: "ff" })` → `"main.css"`

## 5. `applyEdits(code: string, edits: { start: number; end: number; content: string }[]): string`

Applies a set of text edits. Each replaces the characters from `start` (inclusive) to `end` (exclusive) with `content`. All offsets refer to the **original** `code`, and edits may be given in any order.

- `start === end` is an insertion.
- Throws if any offset is not an integer, or unless `0 <= start <= end <= code.length`.
- Throws if two replacements (edits with `start < end`) overlap, or if an insertion lies strictly inside a replaced range. Ranges that only touch are fine.
- An insertion at the `start` of a replaced range goes before the replacement; one at its `end` goes after it. This does not depend on array order.
- Several insertions at the same offset appear in array order.

Examples:

- `applyEdits("const a = 1;", [{ start: 10, end: 11, content: "2" }, { start: 6, end: 7, content: "b" }])` → `"const b = 2;"`
- `applyEdits("abc", [{ start: 1, end: 1, content: "X" }, { start: 1, end: 1, content: "Y" }])` → `"aXYbc"`

## 6. `offsetToPosition(code: string, offset: number): { line: number; column: number }`

Converts a character offset into a position for error messages. `line` starts at 1 and `column` at 0. Only `\n` ends a line (a `\r` is an ordinary character). The `\n` itself belongs to the line it ends. `offset` may equal `code.length`. Throws if `offset` is not an integer in `0..code.length`.

Examples:

- `offsetToPosition("ab\ncd", 4)` → `{ line: 2, column: 1 }`
- `offsetToPosition("ab\ncd", 2)` → `{ line: 1, column: 2 }`

## 7. `replaceDefines(code: string, defines: Record<string, string>): { code: string; count: number }`

Replaces compile-time constants in JavaScript source. Each key is an identifier or a dotted chain (`__DEV__`, `process.env.NODE_ENV`); each value is the literal text to insert. `count` is the number of replacements made. Identifier characters are `A-Z a-z 0-9 _ $`.

- A key matches only where its exact text appears (no spaces around the dots), not immediately preceded by an identifier character or `.`, and not immediately followed by an identifier character. One exception: a key preceded by the spread operator `...` does match. Being followed by `.` is allowed.
- If several keys match at the same place, the longest is chosen.
- If the chosen match is being assigned to, nothing is replaced there (no shorter key is tried). "Assigned to" means that the next non-whitespace character after it is `=` and the character after that `=` is not another `=`.
- Nothing is replaced inside single-quoted or double-quoted strings, template literals (the whole literal, including any `${...}`), `//` comments or `/* */` comments. Backslash escapes in strings and templates are honoured. An unterminated string, template or block comment runs to the end of the code.
- Inserted text is not scanned again.
- No other syntax analysis is done. Input never contains regular expression literals or nested template literals.

Examples:

- `replaceDefines('if (__DEV__) log("__DEV__");', { __DEV__: "false" })` → `{ code: 'if (false) log("__DEV__");', count: 1 }`
- `replaceDefines("a(process.env.MODE, process.env.X)", { "process.env": "{}", "process.env.MODE": '"prod"' })` → `{ code: 'a("prod", {}.X)', count: 2 }`

## 8. `runTransforms(plugins: Plugin[], code: string, id: string): { code: string; applied: string[] }`

```ts
interface Plugin {
  name: string;
  enforce?: "pre" | "post";
  filter?: (id: string) => boolean;
  transform?: (code: string, id: string) => string | { code: string } | null | undefined;
}
```

Runs the transform hooks of several plugins as a chain.

- If two plugins have the same `name`, throw before calling any filter or transform.
- Order: all `"pre"` plugins, then those without `enforce`, then all `"post"` plugins. Within a group, array order is kept.
- A plugin is skipped if it has no `transform`, or if it has a `filter` that returns `false` for `id`.
- Each transform receives the code produced so far and the unchanged `id`. Returning `null` or `undefined` leaves the code as it is. Returning a string or `{ code }` replaces it (an empty string counts).
- `applied` lists, in execution order, the names of the plugins that returned a string or `{ code }`, even if the code is identical to the input.
- If a transform throws, stop and throw a new `Error` whose message is `[plugin NAME] ORIGINAL` and whose `cause` is the thrown value. `ORIGINAL` is the thrown error's `message`, or `String(value)` if the thrown value is not an `Error`.

Examples:

- `runTransforms([{ name: "b", transform: c => c + "b" }, { name: "a", enforce: "pre", transform: c => c + "a" }], "", "x.js")` → `{ code: "ab", applied: ["a", "b"] }`
- `runTransforms([{ name: "n", transform: () => null }], "k", "x.js")` → `{ code: "k", applied: [] }`
