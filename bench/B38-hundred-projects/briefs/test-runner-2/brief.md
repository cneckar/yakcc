# Test runner core: selecting, sharding, judging and explaining test runs

Create `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. Export the six functions below. All are pure: they do not read files, use the clock or randomness, or modify their arguments.

"Sorted" means plain string comparison by UTF-16 code units (the default `Array.prototype.sort` on strings), not locale-aware.

## 1. `affectedTests(changed: string[], imports: Record<string, string[]>, testFiles: string[]): string[]`

Picks the test files to rerun after some files change. `imports[f]` lists the files that `f` imports directly; a file with no key imports nothing. A test file is affected if it is itself in `changed`, or it imports a changed file directly or through any chain of imports. Import cycles are allowed. A changed file need not have a key in `imports` (it may have been deleted) and still counts. Only members of `testFiles` are returned, sorted, without duplicates.

Examples:
- `affectedTests(["src/c.ts"], {"t/a.test.ts": ["src/b.ts"], "src/b.ts": ["src/c.ts"], "t/z.test.ts": ["src/z.ts"]}, ["t/z.test.ts", "t/a.test.ts"])` → `["t/a.test.ts"]`
- `affectedTests(["t/z.test.ts", "src/x.ts"], {"t/a.test.ts": ["src/x.ts"]}, ["t/z.test.ts", "t/a.test.ts"])` → `["t/a.test.ts", "t/z.test.ts"]`

## 2. `shardFiles(files: { path: string; durationMs?: number }[], shardCount: number): string[][]`

Splits test files into `shardCount` groups of similar total running time. The result always has exactly `shardCount` arrays of paths; some may be empty.

- A file without `durationMs` is given the median of the known durations (with an even number of known values, the mean of the two middle ones). If no file has a duration, each counts as 1. A duration of 0 is a known value.
- Files are placed one at a time, longest first; files of equal duration are taken in sorted path order.
- Each file goes to the shard with the smallest total so far; on a tie, the lowest-numbered shard.
- Within a shard, paths stay in the order they were placed.

Errors: throw `RangeError` if `shardCount` is not a positive integer. Throw `Error` if the same path appears twice.

Examples:
- `shardFiles([{path: "a", durationMs: 10}, {path: "b", durationMs: 70}, {path: "c", durationMs: 30}, {path: "d", durationMs: 30}], 2)` → `[["b"], ["c", "d", "a"]]`
- `shardFiles([{path: "y"}, {path: "x"}], 3)` → `[["x"], ["y"], []]`

## 3. `resolveRun(records, options?)`

```
records: { id: string; status: "pass" | "fail" | "skip" }[]
options: { failOnFlaky?: boolean; allowEmpty?: boolean }
returns: {
  tests: { id: string; outcome: "passed" | "failed" | "flaky" | "skipped"; attempts: number }[];
  counts: { passed: number; failed: number; flaky: number; skipped: number };
  exitCode: 0 | 1;
}
```

Turns a log of executions (retries show up as several records with the same `id`) into one verdict per test.

- `tests` has one entry per distinct id, in order of first appearance.
- `attempts` is the number of that id's records that are `pass` or `fail`. `skip` records are not attempts.
- Outcome: both a pass and a fail (in either order) → `flaky`; only passes → `passed`; only fails → `failed`; no attempts → `skipped`.
- `counts` counts tests, not records.
- `exitCode` is 1 if any test is `failed`; or any is `flaky` and `failOnFlaky` is true; or `records` is empty and `allowEmpty` is not true. Otherwise 0. Both options default to false. A run in which every test is skipped is not empty.

Examples:
- `resolveRun([{id: "a", status: "fail"}, {id: "b", status: "skip"}, {id: "a", status: "pass"}])` → `{tests: [{id: "a", outcome: "flaky", attempts: 2}, {id: "b", outcome: "skipped", attempts: 0}], counts: {passed: 0, failed: 0, flaky: 1, skipped: 1}, exitCode: 0}`
- `resolveRun([])` → `{tests: [], counts: {passed: 0, failed: 0, flaky: 0, skipped: 0}, exitCode: 1}`

## 4. `findFailureLocation(stack: string, root: string): { file: string; line: number; column: number } | null`

Finds the first stack frame that points into the user's own code.

- A frame is a line which, after trimming whitespace, starts with `at `. All other lines (such as the error message) are ignored.
- A frame is either `at <name> (<path>:<line>:<column>)` or `at <path>:<line>:<column>`. The first form is recognised by the trailing `)`; its location is everything between the first `(` and that final `)`. In the second form, an `async ` directly after `at ` is not part of the path. Paths may contain spaces and colons, and in the first form parentheses.
- A frame whose location does not end in `:<digits>:<digits>` is ignored.
- A leading `file://` is removed from the path. No other decoding is done.
- A frame is the user's own only if its path is inside `root` (it starts with `root` followed by `/`; `root` may be given with or without one trailing `/`) and does not contain `/node_modules/`.
- `file` is the path relative to `root`, with no leading `/`. Return `null` if no frame qualifies.

Examples:
- `findFailureLocation("Error: boom\n    at check (/app/node_modules/x/i.js:1:2)\n    at run (/app/test/a.test.ts:12:5)", "/app")` → `{file: "test/a.test.ts", line: 12, column: 5}`
- `findFailureLocation("Error\n    at async file:///app/b.ts:3:9", "/app/")` → `{file: "b.ts", line: 3, column: 9}`

## 5. `codeFrame(source: string, line: number, column: number, context: number): string`

Renders the source around a failure. `line` and `column` are 1-based.

- One trailing `\n` in `source`, if present, is ignored; the rest is split on `\n`, and a trailing `\r` is removed from each line.
- Show lines `line - context` through `line + context`, limited to the lines that exist.
- Each shown line is: `> ` for the target line or two spaces otherwise; the line number, right-aligned with spaces to the width of the largest number shown; ` |`; and, only if the line is not empty, a space and the line's text.
- Directly after the target line comes a caret line: two spaces, as many spaces as the number width, ` | `, then `column - 1` padding characters and `^`. Each padding character is a tab where the target line has a tab at that position, otherwise a space (including positions past the end of the line).
- Lines are joined with `\n`, with no trailing newline.

Errors: throw `RangeError` if `line` is not an integer from 1 to the number of lines, if `column` is not a positive integer, or if `context` is not a non-negative integer.

Examples:
- `codeFrame("const a = 1;\nfail(a);\n", 2, 1, 1)` → `"  1 | const a = 1;\n> 2 | fail(a);\n    | ^"`
- `codeFrame("a\nb\nc\nd\ne\nf\ng\nh\n\n\tx()", 10, 2, 1)` → `"   9 |\n> 10 | \tx()\n     | \t^"`

## 6. `diffLines(expected: string, actual: string, context: number): string[]`

Line diff shown for a failed equality assertion.

- Each input is split on `\n`, except that the empty string has no lines. Lines are compared exactly.
- Each output entry is an unchanged line prefixed with two spaces, a line only in `expected` prefixed with `- `, or a line only in `actual` prefixed with `+ `.
- The diff must have the fewest possible `-` and `+` entries. Where several such diffs exist, build it from the start: when the next expected and next actual lines are equal, keep that line as unchanged; otherwise emit a removal rather than an addition whenever that still leads to a fewest-changes diff.
- Then shorten it: an unchanged line is kept only if it is within `context` entries of some `-` or `+` entry (before or after; an adjacent entry is at distance 1). Each unbroken run of omitted lines, including at the start or end and including a run of one, is replaced by the single entry `@@ N unchanged @@`, where N is the run's length.
- If there are no differences, return `[]`.

`context` is a non-negative integer; other values need not be handled.

Examples:
- `diffLines("a\nb\nc\nd", "a\nb\nX\nd", 1)` → `["@@ 1 unchanged @@", "  b", "- c", "+ X", "  d"]`
- `diffLines("a\nb", "b\na", 0)` → `["- a", "@@ 1 unchanged @@", "+ a"]`
