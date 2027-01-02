# Core logic for a project scaffolding CLI

Create `src/index.ts` (you may add other files under `src/`) in TypeScript, using only the standard library. The code must run under Node 22's built-in type stripping (no `enum`, no `namespace`, no constructor parameter properties; import local files with the `.ts` extension).

All of this is pure logic: no file system, no prompting, no process access. Inputs must never be mutated. "Throws" means throwing an `Error`; the message is up to you.

## 1. `parseArgs(argv)`

```ts
export interface CliArgs {
  projectName: string | null;
  template: string | null;
  yes: boolean;
  force: boolean;
  vars: Record<string, string>;
}
export function parseArgs(argv: string[]): CliArgs
```

`argv` holds only the user's arguments (no node or script path).

- `--template <value>`, `--template=<value>` and `-t <value>` set `template`. If repeated, the last wins. An empty value is an error.
- `--yes` / `-y` and `--force` / `-f` set the booleans.
- `--var <key>=<value>` and `--var=<key>=<value>` add to `vars`. Split at the first `=`. The value may be empty; the key may not, and a missing `=` is an error. A repeated key takes the last value.
- When a value is given as the next argument, it is an error if there is no next argument or if it starts with `-`.
- A bare `--` ends option parsing: everything after it is positional.
- At most one positional argument is allowed; it is `projectName`.
- Throws on: any other argument starting with `-` before `--` (including a lone `-`, combined short flags such as `-yf`, and a boolean flag given a value such as `--yes=true`), a second positional, or any error above.
- Unset values are `null`, `false` and `{}`.

Examples:

- `parseArgs(["my-app", "-t", "react", "--var", "port=3000", "-y"])` → `{ projectName: "my-app", template: "react", yes: true, force: false, vars: { port: "3000" } }`
- `parseArgs(["--var=query=a=b", "-f", "--", "-odd"])` → `{ projectName: "-odd", template: null, yes: false, force: true, vars: { query: "a=b" } }`

## 2. `toCases(input)`

```ts
export function toCases(input: string): { kebab: string; snake: string; camel: string; pascal: string; constant: string }
```

First split `input` into words:

- Every character other than ASCII letters and digits is a separator and is discarded.
- A new word also starts before an uppercase letter that follows a lowercase letter or a digit.
- A new word also starts before an uppercase letter that follows an uppercase letter and is itself followed by a lowercase letter (`XMLParser` → `XML`, `Parser`).
- There are no other boundaries (`version2` is one word).

Then: `kebab` is the lowercased words joined with `-`; `snake` the same with `_`; `constant` the uppercased words joined with `_`; `pascal` is each word with its first character uppercased and the rest lowercased, joined with nothing; `camel` is like `pascal` but the first word is entirely lowercase. With no words, all five are `""`.

Examples:

- `toCases("My cool_app")` → `{ kebab: "my-cool-app", snake: "my_cool_app", camel: "myCoolApp", pascal: "MyCoolApp", constant: "MY_COOL_APP" }`
- `toCases("XMLParser2Go")` → `{ kebab: "xml-parser2-go", snake: "xml_parser2_go", camel: "xmlParser2Go", pascal: "XmlParser2Go", constant: "XML_PARSER2_GO" }`

## 3. `validatePackageName(name)`

```ts
export function validatePackageName(name: string): string[]
```

Returns the codes of all rules broken, each at most once, in the order listed below. A valid name gives `[]`.

A name starting with `@` is scoped and must have the form `@scope/name`: exactly one `/`, with both `scope` and `name` non-empty. Otherwise the whole string is the name and there is no scope.

1. `"empty"`: the string is empty (then this is the only code).
2. `"too-long"`: the whole string is longer than 214 characters.
3. `"uppercase"`: the whole string contains an ASCII uppercase letter.
4. `"invalid-scope"`: it starts with `@` but does not have the scoped form. In this case rules 5–7 are not checked.
5. `"leading-dot-or-underscore"`: the name part (not the scope) starts with `.` or `_`.
6. `"invalid-characters"`: the scope or the name part contains a character other than ASCII letters, digits, `-`, `.`, `_`.
7. `"reserved"`: the whole string is exactly `node_modules` or `favicon.ico`.

Examples:

- `validatePackageName("@acme/web-app")` → `[]`
- `validatePackageName("_My App")` → `["uppercase", "leading-dot-or-underscore", "invalid-characters"]`

## 4. `renderTemplate(template, vars)`

```ts
export function renderTemplate(template: string, vars: Record<string, string | boolean>): string
```

An identifier is a letter or `_` followed by letters, digits or `_` (ASCII). A tag is `{{`, one of the forms below, then `}}`. Whitespace is allowed just inside the braces and around `|`; `#if` needs at least one whitespace character before its identifier.

- `name`: inserts the variable (booleans as `true` / `false`).
- `name|filter` (`filter` is an identifier): inserts the variable transformed. The known filters are `kebab`, `snake`, `camel`, `pascal`, `constant` (as in `toCases`), `upper` and `lower`.
- `#if name` … `/if`, optionally with one `else` in between: keeps the first branch if the variable is `true` or a non-empty string, otherwise the `else` branch (or nothing). A missing variable counts as false. Blocks may nest.

`{{else}}` is always the else tag, never a variable. Anything that is not exactly one of these forms is ordinary text and is left unchanged (for example `${{ github.ref }}`). Tags remove only themselves: surrounding whitespace and newlines are kept. Inserted values are not processed again.

Throws on:

- a missing variable that would actually be inserted (missing variables inside a discarded branch are fine);
- an unknown filter, anywhere, including discarded branches;
- bad block structure: an unclosed `#if`, a stray `/if` or `else`, or a second `else` in one block.

Examples:

- `renderTemplate("class {{ name | pascal }} {}", { name: "my app" })` → `"class MyApp {}"`
- `renderTemplate("a{{#if ts}}.ts{{else}}.js{{/if}}", { ts: false })` → `"a.js"`

## 5. `resolveAnswers(questions, input, useDefaults)`

```ts
export interface Question {
  name: string;
  type: "text" | "confirm" | "select";
  default?: string | boolean;
  choices?: string[];                                  // present for "select"
  when?: { name: string; equals: string | boolean };
}
export function resolveAnswers(
  questions: Question[],
  input: Record<string, string>,
  useDefaults: boolean,
): { answers: Record<string, string | boolean>; missing: string[]; invalid: string[] }
```

Questions are processed in order.

- A question with `when` is active only if an earlier question's resolved answer for `when.name` is strictly equal to `when.equals`. An inactive question appears nowhere in the result, even if `input` has a value for it.
- The raw value is `input[name]`, trimmed of surrounding whitespace.
- If `input` has the key but the trimmed value is empty, the user accepted the default: use `default`, whatever `useDefaults` is.
- If `input` lacks the key, use `default` only when `useDefaults` is true.
- In either case, if no value results (no default, or defaults not allowed), the name goes into `missing`.
- Defaults are used as they are, without conversion or checking. `false` and `""` are real defaults.
- A non-empty `text` value is the trimmed string.
- A `confirm` value accepts `y`, `yes`, `true` → `true` and `n`, `no`, `false` → `false`, ignoring case.
- A `select` value is an exact (case-sensitive) choice; failing that, a string of digits giving a 1-based position in `choices`. The answer is the choice string.
- A value that cannot be converted puts the name into `invalid` (no default is substituted).
- `missing` and `invalid` are in question order. Keys of `input` with no question are ignored.

Examples, with `qs = [{ name: "lang", type: "select", choices: ["ts", "js"], default: "ts" }, { name: "strict", type: "confirm", when: { name: "lang", equals: "ts" } }]`:

- `resolveAnswers(qs, { lang: "1", strict: "Y" }, false)` → `{ answers: { lang: "ts", strict: true }, missing: [], invalid: [] }`
- `resolveAnswers(qs, {}, true)` → `{ answers: { lang: "ts" }, missing: ["strict"], invalid: [] }`

## 6. `planFiles(files, vars, existing, force)`

```ts
export interface PlannedFile { path: string; content: string; action: "create" | "overwrite" | "skip" }
export function planFiles(
  files: { path: string; content: string }[],
  vars: Record<string, string | boolean>,
  existing: string[],
  force: boolean,
): PlannedFile[]
```

Turns template files into the files to write. Paths use `/`. For each file:

1. Render the whole path with `renderTemplate`, then split the result on `/`.
2. If the last segment ends with `.tmpl`, remove that suffix and render the content with `renderTemplate`. Otherwise the content is copied unchanged.
3. If any segment is now empty, the file is left out (its content is not rendered). This is how a template makes a file conditional.
4. If any segment is `.` or `..`, throw.
5. If the last segment is exactly `_gitignore` or `_npmrc`, replace its leading `_` with `.`.

If two files end up with the same path, throw. Errors from `renderTemplate` propagate. `action` is `"create"` if the final path is not in `existing`; otherwise `"overwrite"` when `force` is true and `"skip"` when it is false (`content` is filled in either way). The result is sorted by `path` in ascending code-unit order (the default string sort).

Examples:

- `planFiles([{ path: "src/{{name}}.ts.tmpl", content: "// {{name}}" }, { path: "_gitignore", content: "dist" }], { name: "app" }, [".gitignore"], false)` → `[{ path: ".gitignore", content: "dist", action: "skip" }, { path: "src/app.ts", content: "// app", action: "create" }]`
- `planFiles([{ path: "{{#if ci}}ci.yml{{/if}}", content: "x" }, { path: "a.txt", content: "{{raw}}" }], { ci: false }, ["a.txt"], true)` → `[{ path: "a.txt", content: "{{raw}}", action: "overwrite" }]`

## 7. `mergePackageJson(base, overlay)`

```ts
export function mergePackageJson(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown>
```

Combines a base `package.json` with a feature's additions. Both are JSON data. Returns a new object.

- Where both sides hold a plain object under a key, merge them recursively by these rules.
- Where both hold an array, the result is base's elements followed by overlay's, keeping only the first of any deeply equal elements (object key order does not matter).
- A `null` in overlay removes that key. This applies at any depth of overlay objects, including objects that base does not have; such a key never appears in the result. (Arrays are not searched for `null`s.) A `null` in base that overlay does not touch stays.
- In every other case where overlay has the key, overlay's value replaces base's.
- Keys keep base's order, with new overlay keys after them in overlay's order. Exception: the keys inside the top-level `dependencies`, `devDependencies` and `peerDependencies` objects are always sorted in code-unit order, whichever side they came from.

Examples:

- `mergePackageJson({ name: "a", dependencies: { zod: "1" } }, { dependencies: { chalk: "5" } })` → `{ name: "a", dependencies: { chalk: "5", zod: "1" } }`
- `mergePackageJson({ files: ["dist"], scripts: { test: "x", lint: "y" } }, { files: ["dist", "bin"], scripts: { lint: null, build: "tsc" } })` → `{ files: ["dist", "bin"], scripts: { test: "x", build: "tsc" } }`
