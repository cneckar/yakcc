# Project scaffolder: the logic between the templates and the disk

Create `src/index.ts` (TypeScript, standard library only; you may add other files under `src/`). It must export the seven functions below. All are pure: they read no files, environment or clock, and they never modify their arguments.

"Throws" means throwing an `Error` (or a subclass). "String order" means the default JavaScript order of strings (by UTF-16 code units, so `"B"` comes before `"a"`). Paths are relative and use `/` between segments.

## 1. `detectPackageManager(userAgent: string | undefined): { name: "npm" | "yarn" | "pnpm" | "bun"; version: string | null }`

Works out which package manager launched the tool from a user-agent string.

- Only the first whitespace-separated token matters (ignore leading whitespace). It has the form `name/version`.
- The name is the part before the first `/` and must be exactly `npm`, `yarn`, `pnpm` or `bun` (case-sensitive). The version is everything after that `/`.
- A recognised name with no `/`, or nothing after it, gives `version: null`.
- `undefined`, a blank string or an unrecognised name gives `{ name: "npm", version: null }`.

Examples:
- `"pnpm/8.6.0 npm/? node/v20.1.0 linux x64"` → `{ name: "pnpm", version: "8.6.0" }`
- `"deno/1.40.0"` → `{ name: "npm", version: null }`

## 2. `mapTemplatePath(templatePath: string): string`

Turns a path inside a template into the path to generate.

1. If the **last** segment ends with `.tmpl` and has at least one character before it, remove that suffix (once only).
2. Then, in **every** segment: if it starts with exactly one underscore and has at least one more character, replace that underscore with `.`. Segments starting with two underscores, and the segment `_`, stay as they are.

Throws if the input is empty, starts with `/`, contains a backslash, or has a segment that is empty, `.` or `..`. Also throws if the resulting path has a segment that is `.` or `..`.

Examples:
- `"_github/workflows/ci.yml.tmpl"` → `".github/workflows/ci.yml"`
- `"src/__tests__/_env.tmpl"` → `"src/__tests__/.env"`
- `"../x"` → throws

## 3. `mergePackageJson(base: Record<string, unknown>, fragments: Record<string, unknown>[]): Record<string, unknown>`

Builds a `package.json` object from a base and the fragments contributed by chosen features. Inputs are JSON-compatible values. Fragments are applied in order, each key as follows:

- A `null` value in a fragment deletes that key (at any depth of nested objects).
- A plain object (not an array, not `null`) is merged key by key into the existing object, recursively. If there is no existing object under that key (missing or another type), it is merged into an empty one, so its `null` entries simply disappear.
- An array meeting an existing array is concatenated after it, and then duplicates are removed from the whole result, keeping the first occurrence. Two elements are duplicates if `JSON.stringify` gives the same text for both.
- Anything else replaces the existing value.

Existing keys keep their position in the object; new keys are added after them in the order they arrive.

After all fragments have been applied (also when there are none), tidy the top-level `dependencies`, `devDependencies` and `peerDependencies`:
- a package listed in `dependencies` is removed from `devDependencies` (`peerDependencies` is not affected);
- the keys of each of the three are put in string order;
- any of the three that is an empty object is removed.

Examples:
- base `{ name: "a", scripts: { test: "x", lint: "y" } }`, fragments `[{ scripts: { lint: null, build: "tsc" }, private: true }]` → `{ name: "a", scripts: { test: "x", build: "tsc" }, private: true }`
- base `{ devDependencies: { zod: "^3" }, files: ["dist"] }`, fragments `[{ dependencies: { zod: "^3", chalk: "^5" }, files: ["bin", "dist"] }]` → `{ files: ["dist", "bin"], dependencies: { chalk: "^5", zod: "^3" } }`

## 4. `mergeIgnoreFile(existing: string, additions: string[]): string`

Adds entries to the text of a `.gitignore`-style file.

- The lines of `existing` are separated by `\n` or `\r\n`. Blank lines (empty or only whitespace) at the end are dropped. All other lines, including interior blank lines, comments and repeated lines, are kept exactly as they are.
- Each addition is trimmed. It is skipped if it is then empty, or if it equals the trimmed form of an existing line or of an earlier addition. Otherwise its trimmed form is appended, with no separator line. Matching is exact text (`dist`, `dist/` and `/dist` all differ).
- The result's lines are joined with `\n` and it ends with exactly one `\n`. If there are no lines at all, the result is `""`.

Examples:
- `("node_modules\r\ndist\r\n\r\n", ["dist", " .env ", ".env"])` → `"node_modules\ndist\n.env\n"`
- `("", ["# logs", "*.log"])` → `"# logs\n*.log\n"`

## 5. `planWrites(files: { path: string; content: string }[], existing: Record<string, string>, policy: "abort" | "skip" | "overwrite"): { path: string; action: "create" | "unchanged" | "skip" | "overwrite" }[]`

Decides what to do with each generated file. `existing` maps the paths already present in the target folder to their content; a path is present only if it is an own key of that object.

- Not present → `create`.
- Present with the same content → `unchanged`, under every policy. Contents are compared after treating every `\r\n` as `\n`.
- Present with different content (a conflict) → `skip` under `"skip"`, `overwrite` under `"overwrite"`. Under `"abort"` the function throws, and the error message contains every conflicting path.
- If two entries of `files` have the same path, it throws (under any policy), and the message contains that path.

The result has one entry (with exactly the properties `path` and `action`) per file, in string order of `path`. Paths that appear only in `existing` are not listed.

Examples:
- `([{path:"b",content:"1\n"},{path:"a",content:"2"}], { b: "1\r\n" }, "abort")` → `[{path:"a",action:"create"},{path:"b",action:"unchanged"}]`
- `([{path:"a",content:"new"}], { a: "old" }, "skip")` → `[{path:"a",action:"skip"}]`

## 6. `renderTree(paths: string[]): string`

Draws the generated files as a tree for the final summary. Every item of `paths` is a well-formed relative file path.

- There is no root line. At each level, directories come first, then files, each group in string order of the name. Directory names get a trailing `/`.
- Each entry is prefixed with `├── `, or `└── ` if it is the last one in its directory. The contents of a directory are indented by `│   ` if that directory was not last, or by four spaces if it was.
- Lines are joined with `\n`, with no trailing newline. Repeated paths appear once. An empty list gives `""`.
- Throws if the same path is needed both as a file and as a directory (for example `a` and `a/b`).

Examples:
- `["package.json", "src/index.ts", "src/lib/a.ts", "README.md"]` →
```
├── src/
│   ├── lib/
│   │   └── a.ts
│   └── index.ts
├── README.md
└── package.json
```
- `["a/b/c"]` →
```
└── a/
    └── b/
        └── c
```

## 7. `nextSteps(options: { projectDir: string; packageManager: "npm" | "yarn" | "pnpm" | "bun"; installed: boolean; scripts: Record<string, string> }): string[]`

Lists the shell commands to show the user after generation, in this order:

1. `cd <dir>`, unless `projectDir` is `"."`. If `projectDir` contains any character other than ASCII letters, digits, `.`, `_`, `-` and `/`, wrap it in single quotes, writing each single quote inside it as `'\''`.
2. The install command, only if `installed` is `false`: `yarn` for yarn, otherwise `<pm> install`.
3. A run command for the `dev` script if `scripts` has one, otherwise for the `start` script if it has one, otherwise nothing:

| manager | `dev` | `start` |
|---|---|---|
| npm | `npm run dev` | `npm start` |
| yarn | `yarn dev` | `yarn start` |
| pnpm | `pnpm dev` | `pnpm start` |
| bun | `bun run dev` | `bun run start` |

Examples:
- `{ projectDir: "my app", packageManager: "npm", installed: false, scripts: { start: "node ." } }` → `["cd 'my app'", "npm install", "npm start"]`
- `{ projectDir: ".", packageManager: "bun", installed: true, scripts: { dev: "x", start: "y" } }` → `["bun run dev"]`
