# The core logic of a test runner

Implement the pure logic behind a test runner in TypeScript. Create `src/index.ts` and export the entry points below from it (you may add other files under `src/`, importing them with their `.ts` extension). Use only the standard library. The code is run directly by Node's TypeScript type stripping, so use only erasable syntax (no `enum`, `namespace` or parameter properties; use `import type` for type-only imports).

Nothing here touches the file system or the real clock: everything comes in as arguments. No function may modify its arguments.

"Sorted" below always means ascending by plain string comparison (`<`), not locale order.

## Shared types

```ts
type Mode = "only" | "skip" | "todo";
type Status = "passed" | "failed" | "skipped" | "todo";
interface TestResult { name: string; status: Status; attempts: number; durationMs: number; error?: string }
interface FileResult { file: string; results: TestResult[] }
```

## 1. `discoverFiles(paths: string[], include: string[], exclude: string[]): string[]`

Returns the paths that match at least one `include` pattern and no `exclude` pattern, without duplicates, sorted. An empty `include` list therefore selects nothing.

Paths and patterns use `/` between segments and are compared as given (case-sensitive, no normalisation). A pattern must match the whole path.

- `*` matches any run of characters, including none, but never `/`.
- `?` matches exactly one character other than `/`.
- A segment that is exactly `**` matches zero or more whole segments. So `**/a.ts` matches `a.ts` and `x/y/a.ts`, and `src/**/a.ts` matches `src/a.ts`. When `**` is only part of a segment it behaves like `*`.
- Every other character, including `.`, `+`, `(` and `[`, matches only itself. Names beginning with a dot get no special treatment.

Examples:

- `discoverFiles(["src/b.test.ts", "src/a.ts", "a.test.ts", "node_modules/x/c.test.ts"], ["**/*.test.ts"], ["node_modules/**"])` → `["a.test.ts", "src/b.test.ts"]`
- `discoverFiles(["t/a1.js", "t/a12.js", "t/sub/a2.js"], ["t/a?.js"], [])` → `["t/a1.js"]`

## 2. `shardFiles(files: string[], index: number, total: number): string[]`

Splits files across `total` machines and returns the files for shard number `index` (counting from 1). The files are first sorted; they are then dealt out one at a time, round robin: the first to shard 1, the second to shard 2, and so on, returning to shard 1 after shard `total`. The result is in sorted order and may be empty. Duplicates in the input are not removed.

Throws `RangeError` if `total` is not an integer of at least 1, or if `index` is not an integer from 1 to `total`.

Examples:

- `shardFiles(["e", "b", "a", "d", "c"], 1, 2)` → `["a", "c", "e"]`
- `shardFiles(["b", "a"], 3, 3)` → `[]`

## 3. `selectTests(tests: { name: string; mode?: Mode }[], grep?: string): { name: string; action: "run" | "skip" | "todo" }[]`

Decides what to do with each test, keeping the input order.

1. If `grep` is a non-empty string, tests whose name does not contain it (plain, case-sensitive substring) are left out of the result entirely.
2. If any of the remaining tests has mode `"only"`, those tests get `"run"`, tests with mode `"todo"` get `"todo"`, and all others get `"skip"`. An `"only"` test that was left out by `grep` has no effect.
3. Otherwise mode `"skip"` gives `"skip"`, mode `"todo"` gives `"todo"`, and no mode gives `"run"`.

Examples:

- `selectTests([{ name: "a" }, { name: "b", mode: "only" }, { name: "c", mode: "todo" }])` → `[{ name: "a", action: "skip" }, { name: "b", action: "run" }, { name: "c", action: "todo" }]`
- `selectTests([{ name: "add one", mode: "skip" }, { name: "add two" }, { name: "sub", mode: "only" }], "add")` → `[{ name: "add one", action: "skip" }, { name: "add two", action: "run" }]`

## 4. `runTests(suite: Suite, options: { now: () => number; retries?: number }): Promise<TestResult[]>`

```ts
type Context = Record<string, unknown>;
type Hook = (ctx: Context) => void | Promise<void>;
interface Suite {
  beforeAll?: () => void | Promise<void>;
  afterAll?: () => void | Promise<void>;
  beforeEach?: Hook;
  afterEach?: Hook;
  tests: { name: string; fn: Hook; mode?: Mode }[];
}
```

Runs one suite and returns one result per test, in order. The returned promise never rejects because of something a test or hook throws or rejects with. Tests run one at a time, and every test and hook is awaited before the next step.

**Which tests run** follows the rules of `selectTests` (without `grep`). Tests that are not run get status `"skipped"` or `"todo"`, `attempts: 0`, `durationMs: 0`, and no hooks are called for them.

**Isolation.** Each attempt of each test gets a new empty context object. That same object is passed to `beforeEach`, the test function and `afterEach` for that attempt.

**An attempt** calls `beforeEach`, then the test function, then `afterEach`. If `beforeEach` fails, the test function is not called. `afterEach` is always called, whatever failed before it. The attempt passes only if nothing failed. Its error is taken from the first failure: `"beforeEach: <message>"`, `"<message>"` for the test function, or `"afterEach: <message>"`. The message of a thrown `Error` is its `message`; for any other thrown value it is `String(value)`.

**Retries.** `retries` (default 0) is the number of extra attempts allowed after a failure. Attempts stop at the first pass. `attempts` is the number made. A passed result has no `error` property at all, even if earlier attempts failed; a failed result carries the error of the last attempt.

**Duration.** For each test that is attempted, `now()` is called exactly once before its first attempt and once after its last; `durationMs` is the difference. `now` is not called at any other time.

**Suite hooks.** If no test is to be run, neither `beforeAll` nor `afterAll` is called. Otherwise `beforeAll` is called once before the first test in the list is processed and `afterAll` once after the last.

- If `beforeAll` fails, no test or per-test hook is called. Every test that would have run is `"failed"` with `attempts: 0`, `durationMs: 0` and error `"beforeAll: <message>"`; skipped and todo tests are reported as usual. `afterAll` is still called.
- If `afterAll` fails, the test results stay as they are and one extra result is appended: `{ name: "afterAll", status: "failed", attempts: 0, durationMs: 0, error: "afterAll: <message>" }`.

Examples (each with a fresh `let t = 0; const now = () => (t += 5);`):

- `runTests({ tests: [{ name: "ok", fn: () => {} }, { name: "no", fn: () => { throw new Error("boom"); } }, { name: "later", fn: () => {}, mode: "todo" }] }, { now })` → `[{ name: "ok", status: "passed", attempts: 1, durationMs: 5 }, { name: "no", status: "failed", attempts: 1, durationMs: 5, error: "boom" }, { name: "later", status: "todo", attempts: 0, durationMs: 0 }]`
- `runTests({ beforeEach: () => { throw "db down"; }, tests: [{ name: "q", fn: () => {} }] }, { now, retries: 2 })` → `[{ name: "q", status: "failed", attempts: 3, durationMs: 5, error: "beforeEach: db down" }]`

## 5. `summarize(files: FileResult[]): Summary`

```ts
interface Summary {
  files: { total: number; passed: number; failed: number };
  tests: { total: number; passed: number; failed: number; skipped: number; todo: number };
  flaky: number;
  durationMs: number;
  exitCode: 0 | 1;
}
```

A file is failed if any of its results is failed; otherwise it is passed (including a file with no results, or only skipped ones). `tests` counts every result by status. `flaky` counts passed results that needed more than one attempt. `durationMs` is the sum over all results. `exitCode` is 1 if any test failed or if there are no test results at all, and 0 otherwise.

Examples:

- `summarize([{ file: "a", results: [{ name: "x", status: "passed", attempts: 2, durationMs: 3 }] }, { file: "b", results: [{ name: "y", status: "failed", attempts: 1, durationMs: 4, error: "e" }] }])` → `{ files: { total: 2, passed: 1, failed: 1 }, tests: { total: 2, passed: 1, failed: 1, skipped: 0, todo: 0 }, flaky: 1, durationMs: 7, exitCode: 1 }`
- `summarize([])` → `{ files: { total: 0, passed: 0, failed: 0 }, tests: { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0 }, flaky: 0, durationMs: 0, exitCode: 1 }`

## 6. `diffLines(expected: string, actual: string): string[]`

Produces a line diff for a failure message. Each string is split into lines on `"\n"`, except that the empty string has no lines (so `"a\n"` has two lines, `"a"` and `""`).

Every output entry is a line with a two-character prefix: `"  "` for a line common to both, `"- "` for a line only in `expected`, `"+ "` for a line only in `actual`. The diff must keep the greatest possible number of common lines, in order. Where several such diffs exist, build it from the start as follows: if the next unused lines of both sides are equal, they are a common line; otherwise output the `"- "` line if the greatest number of common lines can still be reached after removing it, and the `"+ "` line if not. When one side is used up, output the rest of the other.

Examples:

- `diffLines("a\nb\nc", "a\nx\nc")` → `["  a", "- b", "+ x", "  c"]`
- `diffLines("a\nb", "b\na")` → `["- a", "  b", "+ a"]`

## 7. `formatReport(files: FileResult[]): string`

Builds the final text report. Lines are joined with `"\n"`, with no trailing newline.

For each file, in the given order:

- `PASS <file>` or `FAIL <file>` (failed as defined for `summarize`);
- then, for each failed result in order, `  ✗ <name>` (two spaces, U+2717, a space), followed by each line of its `error` indented by four spaces. A result with no `error` or an empty one gets no error lines.

Then, only if there was at least one file, an empty line. Then three lines:

- `Tests: ` followed by the counts, comma-and-space separated, in the order `N failed`, `N skipped`, `N todo`, `N passed`, `N total`. Counts of zero are left out, except `total`, which is always shown.
- `Files: ` in the same way, with `N failed`, `N passed`, `N total`.
- `Time: ` followed by the total duration: below 1000 ms as `<n>ms`, otherwise in seconds with exactly two decimals, such as `1.50s`. Durations are non-negative integers.

Examples:

- `formatReport([{ file: "a.test.ts", results: [{ name: "adds", status: "passed", attempts: 1, durationMs: 2 }] }, { file: "b.test.ts", results: [{ name: "subs", status: "failed", attempts: 1, durationMs: 3, error: "expected 1\ngot 2" }, { name: "muls", status: "skipped", attempts: 0, durationMs: 0 }] }])` →
  `"PASS a.test.ts\nFAIL b.test.ts\n  ✗ subs\n    expected 1\n    got 2\n\nTests: 1 failed, 1 skipped, 1 passed, 3 total\nFiles: 1 failed, 1 passed, 2 total\nTime: 5ms"`
- `formatReport([])` → `"Tests: 0 total\nFiles: 0 total\nTime: 0ms"`
