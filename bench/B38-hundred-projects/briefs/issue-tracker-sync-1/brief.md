# Core logic for mirroring issues and comments between two trackers

Create `src/index.ts` (TypeScript; other files under `src/` are allowed) and export the seven functions below. Use only the standard library. Everything is pure: no function may modify its arguments.

"Case-insensitive" means that two strings are equal after `toLowerCase()`. Lookup tables are plain objects; only their own keys count (a name such as `constructor` is not in `{}`).

## 1. `mapStatus(status: string, table: Record<string, string>, fallback?: string): string`

Translates a status name from one tool to the other. `status` is trimmed and matched case-insensitively against the keys of `table`; the matching value is returned exactly as written. With no match, return `fallback` if it was given; otherwise throw an `Error`.

- `mapStatus(" in progress ", { "In Progress": "Doing" })` → `"Doing"`
- `mapStatus("Blocked", { "Open": "To Do" }, "To Do")` → `"To Do"`
- `mapStatus("Blocked", {})` → throws

## 2. `mapLabels(labels: string[], rules: Record<string, string | null>): string[]`

Each label is trimmed, and empty results are dropped. The trimmed label is matched case-insensitively against the keys of `rules`: a string value replaces it, `null` drops it, and with no match the trimmed label is kept as it is. Finally, remove case-insensitive duplicates from the output, keeping the first occurrence. Order is otherwise preserved.

- `mapLabels([" Bug ", "wontfix", "ui"], { bug: "defect", wontfix: null })` → `["defect", "ui"]`
- `mapLabels(["UI", "frontend", " "], { frontend: "ui" })` → `["UI"]`

## 3. `translateMentions(text: string, users: Record<string, string>): string`

A mention is `@` followed by one or more ASCII letters, digits, `_` or `-` (take as many as possible). The `@` must be at the start of the text or preceded by a character that is not an ASCII letter, digit or `_` (so e-mail addresses are not mentions). The name is matched case-insensitively against the keys of `users`; if found, the mention becomes `@` plus the mapped value, otherwise it is left unchanged.

Inline code is never changed: backticks are paired from left to right (1st with 2nd, 3rd with 4th, …) and anything between a pair is code. A final unpaired backtick has no effect.

- ``translateMentions("ping @Ann, cc bob@ann.io", { ann: "asmith" })`` → `"ping @asmith, cc bob@ann.io"`
- ``translateMentions("`@ann` @ann @anna", { ann: "asmith" })`` → ``"`@ann` @asmith @anna"``

## 4. `formatMirroredBody(comment: { source: string; id: string; author: string; body: string }): string`

Builds the text of the copy of a comment. The result is exactly:

```
**{author}** wrote:
(empty line)
{body}
(empty line)
<!-- mirror:{source}:{id} -->
```

Lines are joined with `\n`, there is no trailing newline, and `author` and `body` are inserted unchanged. `source` and `id` must each be one or more ASCII letters, digits, `_` or `-`; otherwise throw an `Error`.

- `formatMirroredBody({ source: "jira", id: "10", author: "Ann", body: "Hi" })` → `"**Ann** wrote:\n\nHi\n\n<!-- mirror:jira:10 -->"`
- `formatMirroredBody({ source: "linear", id: "c_2", author: "Bo", body: "a\nb" })` → `"**Bo** wrote:\n\na\nb\n\n<!-- mirror:linear:c_2 -->"`

## 5. `parseMirrorMarker(body: string): { source: string; id: string } | null`

Recognises a copy. After ignoring trailing whitespace (including newlines) of `body`, its last line must be exactly `<!-- mirror:SOURCE:ID -->`, with `SOURCE` and `ID` following the character rule above. Lines may end in `\n` or `\r\n`. Anything else, including a marker that is not on the last line or shares its line with other text, gives `null`. The header line is not required.

- `parseMirrorMarker("text\r\n<!-- mirror:jira:10 -->\n")` → `{ source: "jira", id: "10" }`
- `parseMirrorMarker("<!-- mirror:jira:10 -->\nmore")` → `null`

## 6. `planCommentSync(sourceComments, targetComments, sourceName: string, targetName: string)`

- `sourceComments: { id: string; author: string; body: string; deleted?: boolean }[]`
- `targetComments: { id: string; body: string }[]`
- returns `{ create: { sourceId: string; body: string }[]; update: { targetId: string; body: string }[]; delete: string[] }`

Decides what to do on the target so that it mirrors the source comments.

- A source comment whose marker (as in 5) names `targetName` is itself a copy of a target comment: never create or update anything for it.
- A target comment whose marker names `sourceName` is a copy of the source comment with the marker's id. All other target comments are left alone.
- If several target comments copy the same source id, the first one in `targetComments` is the copy and the rest are deleted.
- For each other source comment that is not deleted, the wanted text is `formatMirroredBody` with `source: sourceName`. With no copy, add it to `create`. If the copy's body differs from the wanted text (after turning every `\r\n` into `\n` in both), add it to `update` with the wanted text.
- A copy whose source id is absent from `sourceComments`, or belongs to a deleted comment, is deleted.

`create` and `update` follow the order of `sourceComments`; `delete` holds target ids in the order of `targetComments`.

Example 1:
`planCommentSync([{ id: "1", author: "Ann", body: "Hi" }], [{ id: "t9", body: "unrelated" }], "a", "b")`
→ `{ create: [{ sourceId: "1", body: "**Ann** wrote:\n\nHi\n\n<!-- mirror:a:1 -->" }], update: [], delete: [] }`

Example 2:
`planCommentSync([{ id: "1", author: "Ann", body: "New" }, { id: "2", author: "Bo", body: "x", deleted: true }], [{ id: "t1", body: "**Ann** wrote:\n\nOld\n\n<!-- mirror:a:1 -->" }, { id: "t2", body: "<!-- mirror:a:2 -->" }], "a", "b")`
→ `{ create: [], update: [{ targetId: "t1", body: "**Ann** wrote:\n\nNew\n\n<!-- mirror:a:1 -->" }], delete: ["t2"] }`

## 7. `mergeIssue(base, left, right)`

An issue is `{ title: string; status: string; assignee: string | null; labels: string[] }`. `base` is the issue as last synced; `left` and `right` are the current versions in each tool, each also having `updatedAt: number`.

Returns `{ merged, conflicts, changesForLeft, changesForRight }`.

For `title`, `status` and `assignee`, compared exactly: if only one side differs from `base`, take that side's value; if both differ and agree, take that value; if both differ and disagree, it is a conflict: take the value from the side with the larger `updatedAt` (`left` on a tie) and add the field name to `conflicts`. `conflicts` is in the order `title`, `status`, `assignee`.

Labels are merged as case-sensitive sets and never conflict: a label in `base` survives only if both sides still have it; a label not in `base` is included if either side has it. `merged.labels` has no duplicates and is sorted in default JavaScript string order.

`merged` has exactly the four issue fields. `changesForLeft` contains only the fields (with their merged values) that `left` must change to match `merged`, and `changesForRight` likewise. Labels count as changed only if the set differs (order and duplicates do not matter).

Example 1, with `base = { title: "T", status: "open", assignee: null, labels: ["a", "b"] }`:
`mergeIssue(base, { ...base, title: "L", labels: ["b", "a", "c"], updatedAt: 1 }, { ...base, status: "done", labels: ["a"], updatedAt: 2 })`
→ `{ merged: { title: "L", status: "done", assignee: null, labels: ["a", "c"] }, conflicts: [], changesForLeft: { status: "done", labels: ["a", "c"] }, changesForRight: { title: "L", labels: ["a", "c"] } }`

Example 2, same `base`:
`mergeIssue(base, { ...base, assignee: "ann", updatedAt: 5 }, { ...base, assignee: "bo", updatedAt: 9 })`
→ `{ merged: { title: "T", status: "open", assignee: "bo", labels: ["a", "b"] }, conflicts: ["assignee"], changesForLeft: { assignee: "bo" }, changesForRight: {} }`
