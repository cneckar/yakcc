# Bundle size checker: budgets, groups, baselines and comments

Write the core logic of a tool that checks bundle sizes on pull requests, in TypeScript. Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use only the standard library. All functions are pure: no file system, network, clock or randomness. Do not mutate the arguments.

The code must run directly under Node's built-in TypeScript type stripping: use only erasable syntax (no `enum`, `namespace` or parameter properties), use `import type` for type-only imports, and include the `.ts` extension in relative imports.

"Sorted by name/path" means ascending plain string comparison (`<`, by UTF-16 code units), not locale-aware ordering. "Throws" means throwing an `Error`.

## 1. `parseSize(text: string): number`

Turns a human-written size budget into a whole number of bytes.

- Leading and trailing whitespace is ignored.
- The format is a number, then optional whitespace, then an optional unit.
- The number is one or more digits, optionally followed by a `.` and one or more digits. Signs, exponents, thousands separators, `.5` and `5.` are not accepted.
- Units are case-insensitive: `B` = 1, `kB` = 1000, `KiB` = 1024, `MB` = 1,000,000, `MiB` = 1,048,576. No unit means bytes.
- The result is rounded to the nearest integer (halves round up).
- Anything else throws.

Examples:
- `parseSize("1.5 kB")` → `1500`
- `parseSize(" 2KiB ")` → `2048`

## 2. `normalizeFileName(path: string): string`

Removes content hashes from an output file name so that the same file can be recognised across builds.

- Only the file name (the part after the last `/`) is changed. Directories are returned as they are.
- If the file name contains a `.`, the text after its last `.` is the extension and is never removed.
- The rest of the file name is made of tokens separated by `.` or `-` (`_` is not a separator).
- A token is a hash if it is at least 8 characters long, consists only of hexadecimal digits (either case) and contains at least one decimal digit.
- Every hash token except the first token of the file name is removed, together with the separator immediately before it. Everything else, including the other separators, is kept.

Examples:
- `normalizeFileName("static/js/main.3f2a9c1b.chunk.js")` → `"static/js/main.chunk.js"`
- `normalizeFileName("assets/index-4E5F6A7B.css")` → `"assets/index.css"`
- `normalizeFileName("vendor.deadbeef.js")` → `"vendor.deadbeef.js"` (no decimal digit)

## 3. `matchGlob(pattern: string, path: string): boolean`

Tests whether a whole path matches a pattern. Both are split into segments on `/`.

- `*` matches any run of characters, including none, within one segment.
- `?` matches exactly one character within a segment.
- A segment that is exactly `**` matches zero or more whole segments. So `dist/**` matches `dist` and `dist/a/b.js`, and `**/*.js` matches `a.js`.
- `**` inside a segment that has other characters behaves like `*`.
- Every other character is literal and case-sensitive. A leading dot in a name gets no special treatment.

Examples:
- `matchGlob("dist/*.js", "dist/app.js")` → `true`
- `matchGlob("dist/*.js", "dist/chunks/app.js")` → `false`

## 4. `groupAssets(assets, groups)`

```
assets: { path: string; size: number }[]          // paths are unique
groups: { name: string; include: string[]; exclude?: string[]; limit?: string }[]
returns: {
  groups: { name: string; files: string[]; size: number; limit: number | null; over: boolean }[];
  ungrouped: string[];
}
```

- An asset belongs to a group if its path matches at least one `include` pattern and no `exclude` pattern, using the rules of `matchGlob` on the path as given (hashes are not removed). An asset can belong to several groups.
- `groups` in the result follows the order of the input groups, including groups with no files.
- `files` holds the matching paths, sorted by path. `size` is the sum of their sizes.
- `limit` is the group's limit read with the rules of `parseSize`, or `null` if it has none.
- `over` is `true` only when there is a limit and `size` is strictly greater than it.
- `ungrouped` lists the paths that belong to no group, sorted by path.
- Throws if two groups have the same name, or if any limit is not a valid size.

Examples:
- `groupAssets([{path:"b.js",size:700},{path:"a.js",size:400},{path:"s.css",size:50}], [{name:"js",include:["*.js"],limit:"1 kB"}])`
  → `{groups:[{name:"js",files:["a.js","b.js"],size:1100,limit:1000,over:true}],ungrouped:["s.css"]}`
- `groupAssets([{path:"a.js",size:10}], [{name:"css",include:["*.css"]}])`
  → `{groups:[{name:"css",files:[],size:0,limit:null,over:false}],ungrouped:["a.js"]}`

## 5. `attributePackages(modules: { path: string; size: number }[]): { name: string; size: number }[]`

Totals module sizes by the package each module comes from.

- Backslashes in a path count as `/`.
- If the path has a segment that is exactly `node_modules`, look at the **last** such segment: the package name is the segment after it, or, if that segment starts with `@`, that segment and the next joined with `/`. You may assume the name is always present.
- Otherwise the module counts towards the package `(app)`.
- Return one entry per package, ordered by size from largest to smallest, with equal sizes sorted by name. No modules gives `[]`.

Examples:
- `attributePackages([{path:"src/a.ts",size:5},{path:"node_modules/react/index.js",size:20},{path:"node_modules/react/jsx.js",size:1}])`
  → `[{name:"react",size:21},{name:"(app)",size:5}]`
- `attributePackages([{path:"node_modules\\x\\node_modules\\@s\\y\\i.js",size:3}])` (a TypeScript string literal)
  → `[{name:"@s/y",size:3}]`

## 6. `selectBaseline(history, snapshots, options?)`

```
history: string[]    // commit ids, newest first; history[0] is the merge base
snapshots: { commit: string; createdAt: number; status: "success" | "failed" }[]   // any order
options: { maxDepth?: number }    // default 50
returns: { commit: string; createdAt: number; depth: number } | null
```

- A commit's depth is its index in `history`.
- Choose the commit with the smallest depth that has at least one `"success"` snapshot. Depths greater than `maxDepth` are not considered (a depth equal to `maxDepth` is).
- If that commit has several successful snapshots, take the one with the largest `createdAt`.
- Snapshots for commits not in `history` are ignored. Return `null` if nothing qualifies.

Examples:
- `selectBaseline(["c3","c2"], [{commit:"c2",createdAt:10,status:"success"},{commit:"c3",createdAt:20,status:"failed"}])`
  → `{commit:"c2",createdAt:10,depth:1}`
- `selectBaseline(["c3","c2"], [{commit:"c2",createdAt:10,status:"success"}], {maxDepth:0})` → `null`

## 7. `planComment(existing, report, options)`

Decides what to do with the pull request comment.

```
existing: { id: number; author: string; body: string }[]    // any order
report: string
options: { key: string; botLogin: string; hasChanges: boolean; onlyWhenChanged?: boolean }  // onlyWhenChanged defaults to false
returns: { action: "create" | "update" | "skip"; id: number | null; body: string | null; deleteIds: number[] }
```

- `key` must be one or more of the ASCII letters, digits, `_` or `-`; otherwise throw.
- The marker is `<!-- bundle-size:KEY -->` with `KEY` replaced by `key`. The full body is the marker, a newline, then `report`.
- A comment is ours if its `author` equals `botLogin` and its first line is exactly the marker. Lines may end in `\n` or `\r\n`.
- If there are several of ours, the one with the smallest `id` is kept and the ids of the others go in `deleteIds`, in ascending numeric order. This applies whatever the action is. Otherwise `deleteIds` is `[]`.
- If none is ours: when `onlyWhenChanged` is true and `hasChanges` is false, return `skip` with `id` and `body` both `null`; otherwise `create` with `id: null` and the full body.
- If one is kept: when its body equals the full body (treating `\r\n` and `\n` as the same), return `skip` with its `id` and `body: null`; otherwise `update` with its `id` and the full body. `onlyWhenChanged` and `hasChanges` make no difference here.
- A returned `body` uses `\n` line endings, also if `report` contained `\r\n`.

Examples:
- `planComment([], "All good", {key:"web",botLogin:"bot",hasChanges:true})`
  → `{action:"create",id:null,body:"<!-- bundle-size:web -->\nAll good",deleteIds:[]}`
- `planComment([{id:9,author:"bot",body:"<!-- bundle-size:web -->\nold"},{id:4,author:"bot",body:"<!-- bundle-size:web -->\nnew"}], "new", {key:"web",botLogin:"bot",hasChanges:true})`
  → `{action:"skip",id:4,body:null,deleteIds:[9]}`
