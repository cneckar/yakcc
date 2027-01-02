# Pull request page enhancer: core logic

Implement the pure logic behind an extension that adds information to a code hosting site's pull request pages. Create one file, `src/index.ts`, in TypeScript, exporting the six functions below. Use only the standard library. The functions take values and return values: no DOM, network, files or clock. The code must run under Node's built-in type stripping (so no `enum`, `namespace` or constructor parameter properties, and type-only imports must say `type`).

## 1. `parsePullRequestUrl(url: string)`

Returns `{ owner: string, repo: string, number: number, tab: "conversation" | "commits" | "checks" | "files" }`, or `null` if the URL is not a pull request page. It never throws.

- The URL must start with exactly `https://github.com/`.
- Everything from the first `?` or `#` onwards is ignored.
- After that, one trailing `/` is ignored if present.
- The remaining path is `owner/repo/pull/number` with an optional fifth segment for the tab. No other segments are allowed, and empty segments are not allowed.
- `owner` is one or more ASCII letters, digits or `-`. `repo` is one or more ASCII letters, digits, `.`, `_` or `-`, but not `.` or `..`. Both are returned as written.
- The third segment is exactly `pull`.
- `number` is decimal digits with no leading zero (so `0` is invalid).
- With no fifth segment the tab is `"conversation"`. Otherwise the segment must be exactly `commits`, `checks` or `files`.

Examples:
- `parsePullRequestUrl("https://github.com/acme/web-app/pull/42")` → `{ owner: "acme", repo: "web-app", number: 42, tab: "conversation" }`
- `parsePullRequestUrl("https://github.com/acme/web.js/pull/7/files/?w=1#top")` → `{ owner: "acme", repo: "web.js", number: 7, tab: "files" }`
- `parsePullRequestUrl("https://github.com/acme/web/issues/7")` → `null`

## 2. `parsePatch(patch: string)`

Takes the unified diff of one file and returns an array of `{ type: "context" | "add" | "del", oldLine: number | null, newLine: number | null, text: string }`, one per diff line, in order.

- Lines are separated by `\n`. If the patch ends with `\n`, the empty piece after it is not a line. An empty string gives `[]`.
- A hunk header has the form `@@ -a,b +c,d @@`, where `,b` and `,d` are each optional and any text may follow the closing `@@`. `a` is the old line number and `c` the new line number of the first line in the hunk. The counts `b` and `d` are not checked against the lines that follow.
- Everything before the first hunk header is ignored.
- A line starting with `@@` that is not a valid hunk header throws an `Error`, wherever it is.
- Inside a hunk, the first character gives the type: space is `context`, `+` is `add`, `-` is `del`. `text` is the rest of the line. A completely empty line is a `context` line with empty text.
- Lines inside a hunk starting with `\` (such as `\ No newline at end of file`) are skipped and do not affect numbering.
- Any other first character inside a hunk throws an `Error`.
- `context` lines have both numbers and advance both. `add` lines have `oldLine: null` and advance only the new number. `del` lines have `newLine: null` and advance only the old number.

Examples:
- `parsePatch("@@ -3,2 +3,2 @@ fn()\n a\n-b\n+c\n")` → `[{type:"context",oldLine:3,newLine:3,text:"a"}, {type:"del",oldLine:4,newLine:null,text:"b"}, {type:"add",oldLine:null,newLine:4,text:"c"}]`
- `parsePatch("@@ -0,0 +1 @@\n+hi\n\\ No newline at end of file")` → `[{type:"add",oldLine:null,newLine:1,text:"hi"}]`

## 3. `summarizeDiff(files, ignore: string[])`

`files` is an array of `{ path: string, additions: number, deletions: number }`; paths use `/` and have no leading slash. Returns `{ files: number, additions: number, deletions: number, ignoredFiles: number, size: "XS" | "S" | "M" | "L" | "XL" }`.

- A file is ignored if its path matches any pattern in `ignore`. Ignored files are counted only in `ignoredFiles`; `files`, `additions` and `deletions` cover the rest.
- A pattern containing no `/` is matched against the file name (the part after the last `/`). A pattern containing `/` is matched against the whole path. Either way the match must cover the whole string and is case-sensitive.
- `*` matches any run of characters (possibly empty) that contains no `/`.
- `**/`, at the start of a pattern or right after a `/`, matches zero or more whole directories.
- Any other `**` matches any run of characters, including `/`.
- Every other character, including `.` and `?`, matches only itself.
- `size` depends on the total `additions + deletions` of the files that are not ignored: 0–9 `XS`, 10–29 `S`, 30–99 `M`, 100–499 `L`, 500 or more `XL`.
- If any file, ignored or not, has `additions` or `deletions` that is not a non-negative integer, throw a `RangeError`.

Examples:
- `summarizeDiff([{path:"src/a.ts",additions:20,deletions:5},{path:"web/package-lock.json",additions:900,deletions:0}], ["package-lock.json"])` → `{ files: 1, additions: 20, deletions: 5, ignoredFiles: 1, size: "S" }`
- `summarizeDiff([{path:"dist/x/y.js",additions:1,deletions:1},{path:"src/b.ts",additions:60,deletions:40}], ["dist/**"])` → `{ files: 1, additions: 60, deletions: 40, ignoredFiles: 1, size: "L" }`

## 4. `summarizeReviews(reviews, author: string, requiredApprovals: number)`

`reviews` is an array of `{ reviewer: string, state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED", submittedAt: number }`. Returns `{ approved: string[], changesRequested: string[], commented: string[], status: "approved" | "changes_requested" | "review_required" }`.

- Reviews take effect in ascending `submittedAt` order; equal times keep their input order. The input array is not necessarily sorted and must not be modified.
- Reviewer names are compared case-insensitively. Each person is listed once, spelled as in their latest review (of any state).
- Reviews by the pull request's `author` (case-insensitive) are ignored.
- `APPROVED` and `CHANGES_REQUESTED` set the person's decision, replacing any earlier one. `DISMISSED` removes their decision. `COMMENTED` leaves the decision unchanged.
- A person with a decision appears in `approved` or `changesRequested`. A person without one appears in `commented` if they have submitted at least one `COMMENTED` review, and otherwise in no list.
- Each list is sorted by the lowercased name, in plain code-unit order (not locale-aware).
- `status` is `"changes_requested"` if `changesRequested` is not empty; otherwise `"approved"` if `approved.length >= requiredApprovals`; otherwise `"review_required"`.
- If `requiredApprovals` is not a non-negative integer, throw a `RangeError`.

Examples:
- `summarizeReviews([{reviewer:"bo",state:"APPROVED",submittedAt:1},{reviewer:"bo",state:"COMMENTED",submittedAt:2},{reviewer:"cy",state:"COMMENTED",submittedAt:3}], "al", 1)` → `{ approved: ["bo"], changesRequested: [], commented: ["cy"], status: "approved" }`
- `summarizeReviews([{reviewer:"Bo",state:"CHANGES_REQUESTED",submittedAt:5},{reviewer:"al",state:"APPROVED",submittedAt:6}], "al", 1)` → `{ approved: [], changesRequested: ["Bo"], commented: [], status: "changes_requested" }`

## 5. `taskProgress(markdown: string)`

Counts the task-list checkboxes in a pull request description. Returns `{ done: number, total: number, percent: number | null }`.

- First, remove every HTML comment (`<!--` up to the next `-->`, possibly across lines). An unclosed `<!--` removes everything after it. This happens before any other rule.
- Then split into lines on `\n`, dropping a trailing `\r` from each.
- A line whose first non-whitespace characters are three backticks or `~~~` opens a fenced code block. The block ends at the next line whose first non-whitespace characters are the same three characters, or at the end of the text. Nothing in a fenced block is counted.
- A task line is: optional spaces or tabs; a list marker (`-`, `*`, `+`, or digits followed by `.` or `)`); one or more spaces; `[ ]`, `[x]` or `[X]`; then a space or the end of the line.
- `total` counts task lines and `done` those marked `x` or `X`. `percent` is `done / total × 100` rounded down, or `null` when `total` is 0.

Examples:
- `taskProgress("- [x] tests\n- [ ] docs\n1. [X] changelog")` → `{ done: 2, total: 3, percent: 66 }`
- `taskProgress("<!-- - [ ] hidden -->\nNo tasks")` → `{ done: 0, total: 0, percent: null }`

## 6. `formatAge(fromMs: number, nowMs: number)`

Returns a short string saying how long before `nowMs` the moment `fromMs` was (both in milliseconds). All divisions round down; a day is 24 hours.

- Less than 60 seconds, including when `fromMs` is later than `nowMs`: `"just now"`.
- Less than 60 minutes: `"<minutes>m ago"`.
- Less than 24 hours: `"<hours>h ago"`.
- Less than 30 days: `"<days>d ago"`.
- Less than 365 days: `"<days / 30>mo ago"` (so 364 days is `"12mo ago"`).
- Otherwise: `"<days / 365>y ago"`.
- If either argument is not a finite number, throw a `RangeError`.

Examples:
- `formatAge(0, 5400000)` → `"1h ago"`
- `formatAge(0, 3888000000)` (45 days) → `"1mo ago"`
