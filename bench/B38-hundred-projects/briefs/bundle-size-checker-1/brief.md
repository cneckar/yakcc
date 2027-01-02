# Bundle size regression checker: core logic

Implement the core logic of a tool that measures build output, compares it with a baseline and comments on pull requests. Create `src/index.ts` (you may add other files under `src/`) and export the eight functions below from it. Use TypeScript and only the standard library. Everything is pure: values in, values out, with no file system, network or clock. Do not mutate arguments.

All sizes are whole numbers of bytes.

## 1. `parseSize(input: string): number`

Turns a human-written size into bytes.

- Surrounding whitespace is ignored.
- The text is a number, then optional whitespace, then an optional unit.
- The number is one or more digits, optionally followed by a dot and one or more digits. Signs, exponents, thousands separators and forms such as `.5` or `5.` are invalid.
- Units are case-insensitive: `B` (1), `kB` (1000), `MB` (1000000), `KiB` (1024), `MiB` (1048576). No unit means bytes.
- The result is rounded to the nearest whole byte (halves round up).
- Anything else throws an `Error`.

Examples:
- `parseSize("1.5 kB")` → `1500`
- `parseSize(" 2KiB ")` → `2048`

## 2. `formatSize(bytes: number): string`

- `bytes` may be negative or zero. A value that is not an integer (including `NaN` and infinities) throws a `RangeError`.
- The unit is chosen from the absolute value, before any rounding: below 1000 it is `B` with no decimals; below 1000000 it is `kB` (bytes / 1000); otherwise `MB` (bytes / 1000000).
- `kB` and `MB` always show two decimals. Rounding is exact with respect to the integer byte count, and halves round away from zero (1005 bytes is `1.01 kB`).
- One space separates number and unit. Negative values start with `-`.

Examples:
- `formatSize(512)` → `"512 B"`
- `formatSize(-1500)` → `"-1.50 kB"`
- `formatSize(999999)` → `"1000.00 kB"`

## 3. `stripHash(path: string): string`

Removes content hashes from a file name so that builds can be compared.

- Only the file name (the part after the last `/`) is changed; directories are kept as they are.
- The file name consists of tokens separated by `.` or `-`.
- A token is a hash if it is at least 8 characters long, contains only `0-9` and lowercase `a-f`, and contains at least one digit.
- Each hash token is removed together with the separator before it. The first and the last token of the file name are never removed.

Examples:
- `stripHash("dist/main.3f2a9c1b.js")` → `"dist/main.js"`
- `stripHash("app-0a1b2c3d4e.chunk.css")` → `"app.chunk.css"`

## 4. `measureBundles(files, bundles)`

```
files:   { path: string; size: number }[]
bundles: { name: string; include: string[]; exclude?: string[] }[]
returns: { name: string; size: number; fileCount: number }[]
```

- There is one result per bundle, in the order the bundles are given.
- A file belongs to a bundle if its path matches at least one `include` pattern and no `exclude` pattern. `size` is the sum over those files and `fileCount` is their number. Each file counts once per bundle even if several patterns match it. A file may belong to several bundles.
- A bundle with no files has size 0 and count 0.
- A pattern must match the whole path. Paths and patterns are split into segments at `/`. A segment that is exactly `**` matches zero or more whole segments. Inside any other segment, `*` matches any run of characters (possibly empty) within one segment. Every other character, including `.`, `?` and brackets, is literal. Names starting with a dot are not special. `**` does not appear as only part of a segment.
- Two bundles with the same name throw an `Error`.

Examples:
- files `[{path:"dist/a.js",size:10},{path:"dist/x/b.js",size:5}]`, bundles `[{name:"js",include:["dist/**/*.js"]}]` → `[{name:"js",size:15,fileCount:2}]`
- same files, bundles `[{name:"top",include:["dist/*.js"]},{name:"none",include:["*.css"]}]` → `[{name:"top",size:10,fileCount:1},{name:"none",size:0,fileCount:0}]`

## 5. `compareSizes(baseline, current)`

Both arguments are `Record<string, number>` mapping bundle name to size. Returns an array with one entry for every name found in either:

```
{ name: string;
  status: "added" | "removed" | "changed" | "unchanged";
  before: number | null;   // null when added
  after: number | null;    // null when removed
  delta: number;           // after - before, a missing side counting as 0
  percent: number | null }
```

- `percent` is `delta / before * 100`, not rounded. It is `null` for added and removed entries. When both sides exist and `before` is 0, it is `0` if `after` is also 0 and `null` otherwise.
- `added` and `removed` are decided by presence, even if the size is 0.
- Entries are sorted by absolute `delta`, largest first; ties are sorted by name in ascending plain string (code unit) order.

Examples:
- `compareSizes({a:1000}, {a:1500})` → `[{name:"a",status:"changed",before:1000,after:1500,delta:500,percent:50}]`
- `compareSizes({old:20, same:5}, {same:5, fresh:30})` → `[{name:"fresh",status:"added",before:null,after:30,delta:30,percent:null}, {name:"old",status:"removed",before:20,after:null,delta:-20,percent:null}, {name:"same",status:"unchanged",before:5,after:5,delta:0,percent:0}]`

## 6. `checkLimits(changes, limits)`

`changes` is the output of `compareSizes`. Each limit is `{ name: string; maxSize?: number; maxIncrease?: number; maxIncreasePercent?: number }`; names in `limits` are unique. Returns `{ name: string; kind: "maxSize" | "maxIncrease" | "maxIncreasePercent"; limit: number; actual: number }[]`.

- A limit named `*` is the default for every bundle that has no limit of its own. A bundle's own limit replaces the default entirely; the two are not merged.
- `maxSize` is compared with `after`, `maxIncrease` with `delta`, `maxIncreasePercent` with `percent`.
- Only a value strictly greater than the limit is a violation.
- Removed entries never violate. The percent check is skipped when `percent` is `null`. The other two checks do apply to added entries.
- Limits for names that are not in `changes` are ignored.
- Violations follow the order of `changes`; within one entry the order is `maxSize`, `maxIncrease`, `maxIncreasePercent`.

Examples, with `changes = compareSizes({a:1000}, {a:1500})`:
- `checkLimits(changes, [{name:"a",maxSize:1200,maxIncreasePercent:50}])` → `[{name:"a",kind:"maxSize",limit:1200,actual:1500}]`
- `checkLimits(changes, [{name:"*",maxIncrease:100}])` → `[{name:"a",kind:"maxIncrease",limit:100,actual:500}]`

## 7. `renderComment(changes, violations): string`

Takes the outputs of the two functions above and returns Markdown. The result is made of the following blocks, separated by one blank line, with `\n` line endings and no trailing newline.

1. Two lines: `<!-- bundle-size-report -->` and `## Bundle size report`.
2. `✅ All bundles within limits` if there are no violations; otherwise `❌ 1 limit violation` or `❌ N limit violations`, counting the items in `violations`.
3. A table of all entries whose status is not `unchanged`, in the order given. If there are none, this block is the line `No size changes.` instead.
4. Only if there are unchanged entries: `1 unchanged bundle hidden.` or `N unchanged bundles hidden.`

The table starts with the lines `| Bundle | Before | After | Change |` and `| --- | --- | --- | --- |`, followed by one row per entry in the form `| name | before | after | change |`.

- In the name, every `|` is written as `\|`. If any violation has this entry's name, ` ⚠️` follows the name.
- Before and after use `formatSize`; a `null` side is `—` (em dash).
- Change is `new` for added entries and `removed` for removed ones. Otherwise it is `formatSize(delta)`, with a leading `+` if positive, followed by ` (P%)`, where P is the absolute value of `percent` formatted with `toFixed(2)`, preceded by `+` or `-` according to the sign of `delta`. When `percent` is `null`, the parenthesised part is left out.

Examples:

`renderComment(compareSizes({a:1000,b:1}, {a:1500,b:1}), [])` returns

```
<!-- bundle-size-report -->
## Bundle size report

✅ All bundles within limits

| Bundle | Before | After | Change |
| --- | --- | --- | --- |
| a | 1.00 kB | 1.50 kB | +500 B (+50.00%) |

1 unchanged bundle hidden.
```

`renderComment([], [])` returns

```
<!-- bundle-size-report -->
## Bundle size report

✅ All bundles within limits

No size changes.
```

## 8. `planComment(comments, body)`

Decides how to post the report without piling up duplicate comments. `comments` is `{ id: number; body: string }[]` (the comments already on the pull request, in any order) and `body` is the new report.

- `body` must start with `<!-- bundle-size-report -->`, otherwise throw an `Error`.
- An existing comment is a previous report only if its body starts with that marker. If there are several, only the one with the largest `id` is considered.
- With no previous report, return `{ action: "create", body }`.
- If the previous report equals `body`, return `{ action: "none", id }`. For this comparison only, treat `\r\n` as `\n` and ignore trailing whitespace on both sides.
- Otherwise return `{ action: "update", id, body }`, with `body` exactly as passed in.

Examples, with `m = "<!-- bundle-size-report -->"`:
- `planComment([], m + "\nhi")` → `{action:"create", body: m + "\nhi"}`
- `planComment([{id:7, body: m + "\r\nhi\r\n"}], m + "\nhi")` → `{action:"none", id:7}`
