// SPDX-License-Identifier: MIT
// B22 stage 3, unit (#2008): each narrow need of tasks.mjs as one part of a job of three or four
// parts, as it would occur in real work. Fixed before any stage 3 run and before stage 2's results
// were read; written from the narrow task's text, not from what the library holds. Cases are worked
// out by hand from the stated behaviour.
//   id        the job
//   narrow    the narrow task (tasks.mjs) that is one part of it
//   parts     the job's parts in words; `narrowPart` is the index of the narrow one
//   spec      the only text the session sees (exports `solve`, as B14)
//   cases / check   the held-out test, as B14
export const jobs = [
  {
    id: "latest-plugins",
    narrow: "compare-versions",
    parts: [
      "drop blank names",
      "compare two x.y.z versions",
      "keep the highest per name",
      "format and sort",
    ],
    narrowPart: 1,
    spec: "Write `export function solve(plugins: { name: string; version: string }[]): string[]` that returns one `name@version` string per plugin name, for the highest version of that name, sorted by name. Versions are plain `x.y.z` numbers compared numerically (so 1.2.10 is above 1.2.9). Entries with an empty name are ignored.",
    cases: [
      {
        args: [
          [
            { name: "a", version: "1.2.10" },
            { name: "a", version: "1.2.9" },
            { name: "b", version: "0.1.0" },
            { name: "", version: "9.9.9" },
          ],
        ],
        returns: ["a@1.2.10", "b@0.1.0"],
      },
      {
        args: [
          [
            { name: "z", version: "2.0.0" },
            { name: "z", version: "10.0.0" },
            { name: "y", version: "1.0.0" },
          ],
        ],
        returns: ["y@1.0.0", "z@10.0.0"],
      },
      { args: [[]], returns: [] },
    ],
  },
  {
    id: "settings-overrides",
    narrow: "copy-flat-record",
    parts: ["copy the flat defaults record", "apply one override's keys", "number each result"],
    narrowPart: 0,
    spec: "Write `export function solve(defaults: Record<string, string | number | boolean>, overrides: Record<string, string | number | boolean>[]): Record<string, string | number | boolean>[]` that returns, for each override in order, the defaults with that override's keys applied and an `id` key set to its 1-based position. `defaults` is a flat record and must not be changed, and no two results may be the same object.",
    cases: [
      {
        args: [{ a: 1, b: "x" }, [{ b: "y" }, { a: 2, c: true }]],
        returns: [
          { a: 1, b: "y", id: 1 },
          { a: 2, b: "x", c: true, id: 2 },
        ],
      },
      { args: [{ a: 1 }, []], returns: [] },
    ],
    check:
      "const d = { a: 1, b: 'x' }; const r = fn(d, [{ a: 2 }, {}]); if (d.a !== 1 || 'id' in d) throw new Error('defaults changed'); if (r[0] === r[1] || r[1] === d) throw new Error('shared object');",
  },
  {
    id: "invalid-webhooks",
    narrow: "is-https-url",
    parts: [
      "is the url an https URL with a host",
      "are there events",
      "is the name a repeat",
      "collect, dedupe and sort",
    ],
    narrowPart: 0,
    spec: "Write `export function solve(hooks: { name: string; url: string; events: string[] }[]): string[]` that returns the sorted, distinct names of invalid webhooks. A webhook is invalid when its url is not an https URL with a host, when its events list is empty, or when an earlier webhook has the same name.",
    cases: [
      {
        args: [
          [
            { name: "a", url: "https://x.com/h", events: ["push"] },
            { name: "b", url: "http://x.com", events: ["push"] },
            { name: "c", url: "https://y.org", events: [] },
            { name: "a", url: "https://z.com", events: ["x"] },
            { name: "d", url: "ftp://q", events: ["x"] },
          ],
        ],
        returns: ["a", "b", "c", "d"],
      },
      { args: [[{ name: "ok", url: "https://h.io", events: ["e"] }]], returns: [] },
      {
        args: [
          [
            { name: "n", url: "https://", events: ["e"] },
            { name: "m", url: "example.com", events: ["e"] },
          ],
        ],
        returns: ["m", "n"],
      },
    ],
  },
  {
    id: "sum-column",
    narrow: "split-csv-row",
    parts: [
      "split the text into lines",
      "split one unquoted row on commas",
      "find the column",
      "sum the numeric cells",
    ],
    narrowPart: 1,
    spec: "Write `export function solve(csv: string, column: string): number` that returns the sum of the named column in CSV text with no quoting: the first line is the header, lines are separated by `\\n`, blank lines are skipped, and empty cells count as nothing. Throw if the header has no such column.",
    cases: [
      { args: ["name,qty,price\na,2,1.5\nb,,3\n\nc,5,0", "qty"], returns: 7 },
      { args: ["x,y\n1,2\n3,4", "y"], returns: 6 },
      { args: ["x,y\n1,2", "z"], throws: true },
    ],
  },
  {
    id: "retry-delays",
    narrow: "short-duration-ms",
    parts: [
      "split the policy into count and duration",
      "turn a short duration into ms",
      "double per attempt",
    ],
    narrowPart: 1,
    spec: "Write `export function solve(policy: string): number[]` for a retry policy like `3x10s` (a whole count, `x`, then a duration: a whole number and one unit letter s, m or h). Return the delays in milliseconds for each attempt, starting at the duration and doubling each time. Throw on any other form.",
    cases: [
      { args: ["3x10s"], returns: [10000, 20000, 40000] },
      { args: ["1x5m"], returns: [300000] },
      { args: ["2x2h"], returns: [7200000, 14400000] },
      { args: ["x10s"], throws: true },
      { args: ["2x10d"], throws: true },
    ],
  },
  {
    id: "overdue-tasks",
    narrow: "parse-ymd",
    parts: [
      "parse a YYYY-MM-DD date at midnight UTC",
      "days between two dates",
      "filter overdue",
      "format and sort",
    ],
    narrowPart: 0,
    spec: "Write `export function solve(today: string, tasks: { task: string; due: string }[]): string[]` where dates are `YYYY-MM-DD`. Return the overdue tasks (due before today) as `<task> (<n> days late)`, with n in whole days, most late first.",
    cases: [
      {
        args: [
          "2024-03-10",
          [
            { task: "a", due: "2024-03-01" },
            { task: "b", due: "2024-03-10" },
            { task: "c", due: "2024-02-29" },
          ],
        ],
        returns: ["c (10 days late)", "a (9 days late)"],
      },
      { args: ["2023-01-01", [{ task: "x", due: "2022-12-31" }]], returns: ["x (1 days late)"] },
      { args: ["2023-01-01", []], returns: [] },
    ],
  },
  {
    id: "events-by-day",
    narrow: "format-ymd",
    parts: ["format a Date as YYYY-MM-DD in UTC", "sort by time", "group titles by day"],
    narrowPart: 0,
    spec: "Write `export function solve(events: { at: Date; title: string }[]): Record<string, string[]>` that groups event titles by their UTC day, keyed `YYYY-MM-DD`, each day's titles in time order.",
    cases: [
      {
        args: [
          [
            { at: { $date: "2023-05-06T07:00:00.000Z" }, title: "b" },
            { at: { $date: "2023-05-06T01:00:00.000Z" }, title: "a" },
            { at: { $date: "2023-05-07T00:00:00.000Z" }, title: "c" },
          ],
        ],
        returns: { "2023-05-06": ["a", "b"], "2023-05-07": ["c"] },
      },
      {
        args: [[{ at: { $date: "1999-12-31T23:59:59.000Z" }, title: "y2k" }]],
        returns: { "1999-12-31": ["y2k"] },
      },
      { args: [[]], returns: {} },
    ],
  },
  {
    id: "suggest-command",
    narrow: "within-one-edit",
    parts: [
      "is the command known",
      "are two strings at most one edit apart",
      "filter and sort the suggestions",
    ],
    narrowPart: 1,
    spec: "Write `export function solve(typed: string, known: string[]): string[]` for a command-line typo helper. If `typed` is a known command, return `[typed]`. Otherwise return the known commands at most one insertion, deletion or substitution away from it, sorted; `[]` if none.",
    cases: [
      { args: ["stats", ["status", "stash", "start"]], returns: ["status"] },
      { args: ["pul", ["pull", "push", "put"]], returns: ["pull", "put"] },
      { args: ["push", ["pull", "push"]], returns: ["push"] },
      { args: ["xyz", ["pull"]], returns: [] },
    ],
  },
  {
    id: "failed-request-ids",
    narrow: "is-uuid-v4",
    parts: ["parse a log line", "is the id a v4 UUID", "keep status 500 and up", "count distinct"],
    narrowPart: 1,
    spec: "Write `export function solve(lines: string[]): number` for log lines of the form `id=<id> status=<code>`. Return how many distinct ids that are version 4 UUIDs have at least one line with a status of 500 or more. Lines of any other form are ignored.",
    cases: [
      {
        args: [
          [
            "id=f47ac10b-58cc-4372-a567-0e02b2c3d479 status=500",
            "id=f47ac10b-58cc-4372-a567-0e02b2c3d479 status=503",
            "id=6ba7b810-9dad-11d1-80b4-00c04fd430c8 status=500",
            "id=not-a-uuid status=500",
            "id=9b2c1e4a-7f3d-4c2b-8a1e-2f3d4c5b6a7e status=404",
            "id=3fa85f64-5717-4562-b3fc-2c963f66afa6 status=502",
            "garbage",
          ],
        ],
        returns: 2,
      },
      { args: [[]], returns: 0 },
    ],
  },
  {
    id: "data-url-texts",
    narrow: "base64-decode-standard",
    parts: [
      "parse a data URL",
      "keep text/plain",
      "decode padded standard base64 to bytes",
      "bytes to UTF-8 text",
    ],
    narrowPart: 2,
    spec: "Write `export function solve(urls: string[]): string[]` that returns, in order, the decoded UTF-8 text of each `data:text/plain;base64,<payload>` URL in the list (padded, standard alphabet). Other media types, and data URLs without `;base64,`, are skipped.",
    cases: [
      {
        args: [
          [
            "data:text/plain;base64,aGVsbG8=",
            "data:image/png;base64,AA==",
            "data:text/plain;base64,aGk=",
            "data:text/plain,raw",
          ],
        ],
        returns: ["hello", "hi"],
      },
      { args: [["data:text/plain;base64,w6k="]], returns: ["é"] },
      { args: [[]], returns: [] },
    ],
  },
  {
    id: "report-fields",
    narrow: "plain-pointer-get",
    parts: ["get the value at a /a/b/0 path", "format one field", "sort by label"],
    narrowPart: 0,
    spec: "Write `export function solve(doc: unknown, fields: Record<string, string>): string[]` where `fields` maps a label to a path like `/a/b/0` into `doc` (keys hold no `/` or `~`; array indexes are numbers). Return `<label>: <value>` for each label, sorted by label, where the value is the one at the path if it is a string or number, and `-` otherwise (missing, or any other type).",
    cases: [
      {
        args: [
          { user: { name: "Ann", tags: ["x", "y"] }, n: 3 },
          { count: "/n", name: "/user/name", second: "/user/tags/1", none: "/user/age" },
        ],
        returns: ["count: 3", "name: Ann", "none: -", "second: y"],
      },
      { args: [{ a: { b: true } }, { flag: "/a/b", obj: "/a" }], returns: ["flag: -", "obj: -"] },
    ],
  },
  {
    id: "env-lines",
    narrow: "get-two-level",
    parts: ["get obj.a.b for a two-key path", "name the variable", "format the line"],
    narrowPart: 0,
    spec: "Write `export function solve(config: Record<string, unknown>, keys: string[]): string[]` where each key is a two-level dotted path like `db.host`. Return `KEY=value` lines in the order of `keys`, the key upper-cased with the dot replaced by `_`, the value as `String(value)`, skipping keys whose value is missing.",
    cases: [
      {
        args: [
          { db: { host: "h", port: 5432 }, app: {} },
          ["db.host", "db.port", "app.name", "x.y"],
        ],
        returns: ["DB_HOST=h", "DB_PORT=5432"],
      },
      { args: [{ a: { b: false } }, ["a.b"]], returns: ["A_B=false"] },
    ],
  },
  {
    id: "task-list-problems",
    narrow: "has-cycle",
    parts: [
      "find unknown dependencies",
      "build the dependency edges",
      "does a directed graph have a cycle",
      "list the problems",
    ],
    narrowPart: 2,
    spec: "Write `export function solve(tasks: { id: string; deps: string[] }[]): string[]` that lists the problems in a task list. For each dependency naming no task, in task order then dependency order, add `unknown dep <dep> in <id>`. Then, if the dependencies between known tasks form a cycle (a task depending on itself counts), add `cycle`, once.",
    cases: [
      {
        args: [
          [
            { id: "a", deps: ["b"] },
            { id: "b", deps: [] },
          ],
        ],
        returns: [],
      },
      {
        args: [
          [
            { id: "a", deps: ["b"] },
            { id: "b", deps: ["a"] },
          ],
        ],
        returns: ["cycle"],
      },
      {
        args: [
          [
            { id: "a", deps: ["z"] },
            { id: "b", deps: ["b"] },
          ],
        ],
        returns: ["unknown dep z in a", "cycle"],
      },
      {
        args: [
          [
            { id: "a", deps: ["b", "c"] },
            { id: "b", deps: ["c"] },
            { id: "c", deps: [] },
          ],
        ],
        returns: [],
      },
    ],
  },
  {
    id: "cli-flags",
    narrow: "kebab-to-camel",
    parts: [
      "split flags from arguments",
      "split --name=value",
      "kebab-case to camelCase",
      "build the result",
    ],
    narrowPart: 2,
    spec: "Write `export function solve(argv: string[]): { options: Record<string, string | true>; args: string[] }` for command-line arguments. `--name=value` sets option name to the string value, `--name` sets it to true, and anything else is an argument; after a bare `--`, everything is an argument. Option names are lower-case kebab-case and are returned in camelCase.",
    cases: [
      {
        args: [["--dry-run", "--max-count=3", "--verbose", "file.txt"]],
        returns: { options: { dryRun: true, maxCount: "3", verbose: true }, args: ["file.txt"] },
      },
      {
        args: [["--out-dir=x", "--", "--not-flag"]],
        returns: { options: { outDir: "x" }, args: ["--not-flag"] },
      },
      { args: [[]], returns: { options: {}, args: [] } },
    ],
  },
  {
    id: "page-range",
    narrow: "is-digits",
    parts: ["split on commas", "is a part only digits", "expand a range", "sort and dedupe"],
    narrowPart: 1,
    spec: "Write `export function solve(spec: string): number[]` for a page selection like `1-3,5,07`: comma-separated parts, each a page number or a `start-end` range, numbers made only of the digits 0-9. Return the sorted, distinct page numbers. Throw on any other part (spaces, signs and decimals included) or a range whose start is above its end.",
    cases: [
      { args: ["1-3,5,07"], returns: [1, 2, 3, 5, 7] },
      { args: ["2,2,1"], returns: [1, 2] },
      { args: ["1-x"], throws: true },
      { args: ["3-1"], throws: true },
      { args: ["1.5"], throws: true },
      { args: ["-1"], throws: true },
      { args: [" 1"], throws: true },
    ],
  },
];
