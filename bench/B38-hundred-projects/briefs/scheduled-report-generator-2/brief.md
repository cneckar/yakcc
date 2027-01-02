# Report packaging and delivery core for a scheduled report generator

Implement the logic that turns queried data into report content and prepares it for email delivery. Create `src/index.ts` (TypeScript) and export the seven functions below from it. Use only the standard library. All functions are pure: they take values, return values and do not modify their arguments.

## 1. `paginate(groups: { title: string; rows: string[] }[], linesPerPage: number): string[][]`

Lays grouped rows out on printed pages. The result is a list of pages, each a list of lines; no page has more than `linesPerPage` lines.

- A group is printed as a heading line (exactly its `title`) followed by its rows in order, one line each.
- A group with no rows is left out entirely.
- A group that starts on a page which already has lines is preceded by one blank line (`""`). A page never begins with a blank line.
- A heading is never the last line of a page: a group starts on the current page only if the blank line (if needed), the heading and at least its first row all fit; otherwise it starts on a new page.
- When a group's rows continue onto a new page, that page begins with the heading `"<title> (cont.)"`, followed by the remaining rows. This applies to every further page of the group.
- No groups to print gives `[]`.
- Throws `RangeError` if `linesPerPage` is not an integer of at least 2.

Examples:

- `paginate([{title:"A",rows:["1","2","3"]}], 3)` → `[["A","1","2"],["A (cont.)","3"]]`
- `paginate([{title:"A",rows:["1"]},{title:"B",rows:["2"]}], 5)` → `[["A","1","","B","2"]]`
- `paginate([{title:"A",rows:["1"]},{title:"B",rows:["2"]}], 4)` → `[["A","1"],["B","2"]]`

## 2. `toCsv(headers: string[], rows: (string | number | boolean | null)[][]): string`

Builds spreadsheet-importable CSV text: the header record, then one record per row. Fields are separated by `,` and **every** record, including the last, ends with `\r\n`.

- `null` and non-finite numbers (`NaN`, `±Infinity`) become an empty field.
- Finite numbers are written as JavaScript's `String(n)`. Booleans become `TRUE` or `FALSE`.
- To prevent formula injection, a string (header or cell) whose first character is `=`, `+`, `-`, `@`, tab or carriage return gets a single quote `'` put in front. Numbers are never prefixed.
- Then, a field is wrapped in double quotes if it contains `,`, `"`, `\r` or `\n`, or starts or ends with a space. Inside a quoted field each `"` is doubled.
- Throws `RangeError` if `headers` is empty, or if any row's length differs from the number of headers.

Examples (results written as JavaScript string literals):

- `toCsv(["name","qty"], [["Bolt, M4", -5], ["=SUM(A1)", null]])` → `"name,qty\r\n\"Bolt, M4\",-5\r\n'=SUM(A1),\r\n"`
- `toCsv(["a","b"], [[true, 'say "hi"']])` → `"a,b\r\nTRUE,\"say \"\"hi\"\"\"\r\n"`

## 3. `sheetNames(names: string[]): string[]`

Turns report section names into legal, unique workbook tab names, one per input, in the same order. "Trimming" below means removing any mix of whitespace and apostrophes (`'`) from both ends.

For each name, in order:

1. Replace each of the characters `[` `]` `:` `*` `?` `/` `\` with `_`.
2. Trim.
3. If longer than 31 characters, cut to the first 31 and trim again.
4. If nothing is left, use `Sheet`.
5. If the result equals (ignoring case) a name already produced, append ` (2)`; if that is taken too, ` (3)`, and so on. The whole name including the suffix must be at most 31 characters: shorten the part before the suffix as needed, then trim that part before adding the suffix.

Examples:

- `sheetNames(["Q1/Q2", "q1_q2", ""])` → `["Q1_Q2", "q1_q2 (2)", "Sheet"]`
- `sheetNames([" 'Sales' ", "Sales", "sales"])` → `["Sales", "Sales (2)", "sales (3)"]`

## 4. `resolveRecipients(input: { to: string[]; cc?: string[]; bcc?: string[] }): { to: string[]; cc: string[]; bcc: string[]; invalid: string[] }`

Cleans up a report's configured recipient lists.

- Each array entry may hold several recipients separated by `,` or `;`. Always split on these first (display names containing them are not supported).
- Each piece is trimmed; empty pieces are ignored.
- A piece is either a bare address or `Display Name <address>` (the name may be empty; the piece ends with `>`). In the second form the address is the text between `<` and `>`, trimmed.
- An address is valid if it has exactly one `@`, contains no whitespace, `<` or `>`, has a non-empty part before the `@`, and has a part after the `@` made of at least two non-empty labels separated by dots.
- Valid addresses are lowercased in full. An address appears only once across all three lists: `to` takes priority over `cc`, which takes priority over `bcc`. Order of first appearance is kept.
- Invalid pieces go to `invalid` as the whole trimmed piece (original case), in the order met when processing `to`, then `cc`, then `bcc`. Repeated invalid pieces are all listed.
- Missing `cc` or `bcc` counts as empty.
- Throws `Error` if the resulting `to` list is empty.

Examples:

- `resolveRecipients({to:["Ann <Ann@Example.com>; bob@x.io"], cc:["ann@example.com, carl@x.io"]})` → `{to:["ann@example.com","bob@x.io"], cc:["carl@x.io"], bcc:[], invalid:[]}`
- `resolveRecipients({to:["a@b.co"], bcc:["nobody@localhost", "A@B.CO"]})` → `{to:["a@b.co"], cc:[], bcc:[], invalid:["nobody@localhost"]}`

## 5. `renderTemplate(template: string, values: Record<string, string | number>): string`

Fills in email subjects, bodies and file names. The template is read once, left to right:

- `{{` produces a literal `{`, and `}}` produces a literal `}`.
- Otherwise `{name}`, where `name` is an ASCII letter or `_` followed by ASCII letters, digits or `_`, is replaced by `values[name]` (numbers via `String(n)`).
- Any other brace is kept as it is (for example in `{ x }`, or a lone `{`).
- Inserted values are not processed again.
- A placeholder whose name is not an own property of `values` throws an `Error` whose message contains the name.

Examples:

- `renderTemplate("Sales {month} ({count} rows)", {month:"May", count:3})` → `"Sales May (3 rows)"`
- `renderTemplate("{{month}} = {month}", {month:"May"})` → `"{month} = May"`

## 6. `batchAttachments(files: { name: string; size: number }[], maxBytes: number): { batches: string[][]; oversized: string[] }`

Splits attachments over as many emails as needed.

- `size` is the raw size in bytes. What counts against the limit is the base64-encoded size, `4 * ceil(size / 3)`.
- Files are taken in order. Each goes into the current batch if the batch's total encoded size stays at or below `maxBytes`; otherwise it starts a new batch. Earlier batches are never revisited.
- A file whose own encoded size exceeds `maxBytes` goes to `oversized` instead and does not end the current batch.
- `batches` and `oversized` hold file names. No batch is empty.
- Throws `RangeError` if `maxBytes` is not a positive integer, or any `size` is not a non-negative integer.

Examples:

- `batchAttachments([{name:"a",size:3},{name:"b",size:3},{name:"c",size:1}], 8)` → `{batches:[["a","b"],["c"]], oversized:[]}`
- `batchAttachments([{name:"a",size:3},{name:"big",size:100},{name:"b",size:2}], 8)` → `{batches:[["a","b"]], oversized:["big"]}`

## 7. `nextRetryAt(attempts: number, replyCode: number | null, nowMs: number, policy: { baseMs: number; maxMs: number; maxAttempts: number }): number | null`

Decides when to retry sending an email. `attempts` is the number of attempts already made; `replyCode` is the mail server's reply code from the last one (`null` for a network failure with no reply). Returns the timestamp in milliseconds for the next attempt, or `null` for no retry.

- Only a network failure or a code from 400 to 499 is retried. All other codes (success, permanent 5xx failure, anything else) give `null`.
- If `attempts >= maxAttempts`, the result is `null`.
- The delay is `baseMs` after the first attempt and doubles after each further one, never exceeding `maxMs`. The result is `nowMs` plus the delay.
- Throws `RangeError` if `attempts` is not an integer of at least 1. The `policy` values can be assumed valid.

Examples:

- `nextRetryAt(1, 421, 1000, {baseMs:500, maxMs:1500, maxAttempts:5})` → `1500`
- `nextRetryAt(3, null, 1000, {baseMs:500, maxMs:1500, maxAttempts:5})` → `2500`
