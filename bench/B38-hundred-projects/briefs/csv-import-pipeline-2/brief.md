# CSV import: delimiter detection, de-duplication, load planning and error export

Implement the logic below in TypeScript in `src/index.ts` (you may add other files under `src/`). Use only the standard library. Everything is pure: values in, values out, and no function may modify its arguments.

Shared definitions:

- `type Row = Record<string, string>`: one data row, keyed by column name.
- **Row numbers** are 1-based positions in the input array (the first row is row 1).
- **Trim** means JavaScript's `String.prototype.trim`.

## 1. `detectDelimiter(text: string): "," | ";" | "\t" | "|"`

Guesses the delimiter of raw CSV text.

- A `"` character switches between "outside quotes" and "inside quotes" (so a doubled `""` inside a quoted field leaves you inside).
- Records end at `\n` or `\r\n` outside quotes. Line breaks inside quotes belong to the record. A `\r` not followed by `\n` is an ordinary character.
- Empty records (zero characters) are skipped. Only the first 5 non-empty records are examined.
- For each candidate, count its occurrences outside quotes in each examined record.
- A candidate is *consistent* if its count is above zero and identical in every examined record. Among consistent candidates, pick the highest count.
- If none is consistent, pick the candidate with the highest count (above zero) in the first examined record.
- Ties are broken in the order `,` `;` `\t` `|`. If nothing else applies (including empty text), return `,`.

Examples:
- `detectDelimiter('name;price\npen;1,50\ncup;2,00')` → `";"`
- `detectDelimiter('a|b|c\n"x,y,z,w"|2|3')` → `"|"`

## 2. `dedupeRows(rows: Row[], keyColumns: string[], keep: "first" | "last"): { kept: Row[]; duplicates: { row: number; keptRow: number }[] }`

Removes rows repeating a key within one upload.

- Two rows are duplicates when, for every key column, their values are equal after trimming and lower-casing. Columns are compared one by one (values `"a|b","c"` differ from `"a","b|c"`). A missing column counts as an empty value.
- A row with any empty key value (after trimming) is never a duplicate and is always kept.
- From each group of duplicates, keep the first or the last row, according to `keep`.
- `kept` holds the surviving rows, unaltered, in their original relative order. `duplicates` has one entry per removed row, sorted by `row`; `keptRow` is the row number of the survivor of its group.
- Throws an `Error` if `keyColumns` is empty.

Examples, with `rows = [{e:"A@x.io",n:"1"}, {e:"b@x.io",n:"2"}, {e:" a@x.io ",n:"3"}]`:
- `dedupeRows(rows, ["e"], "first")` → `{ kept: [rows[0], rows[1]], duplicates: [{row:3, keptRow:1}] }`
- `dedupeRows(rows, ["e"], "last")` → `{ kept: [rows[1], rows[2]], duplicates: [{row:1, keptRow:3}] }`

## 3. `planUpsert(incoming: Row[], existing: Row[], key: string, blanks: "ignore" | "clear")`

Decides what loading `incoming` over `existing` records would do. Returns

```
{
  create: Row[];
  update: { key: string; changes: Record<string, { from: string; to: string }> }[];
  unchanged: string[];
  rejected: { row: number; reason: "missing-key" | "duplicate-key" }[];
}
```

- Keys are the values of column `key`, trimmed, compared case-sensitively.
- An incoming row whose key is missing or empty is rejected as `missing-key`. The second and later incoming rows with the same key are rejected as `duplicate-key`; the first is processed normally.
- Existing records with an empty or missing key are ignored. If several existing records share a key, the first is used. Existing records not mentioned by the upload produce nothing.
- **New key:** add a row to `create` with every value trimmed (including the key). With `"ignore"`, columns whose trimmed value is empty are left out; with `"clear"`, they are kept as `""`.
- **Existing key:** compare only the columns present in the incoming row, except the key column. Compare trimmed values; a column missing from the existing record counts as `""`. If the incoming value is empty, `"ignore"` leaves the column alone, while `"clear"` changes it to `""` if the existing trimmed value is not empty.
- In a change, `from` is the existing value as stored (untrimmed, `""` if missing) and `to` is the trimmed incoming value.
- A matched row with at least one change goes in `update`, otherwise its key goes in `unchanged`.
- All four lists follow the order of the incoming rows. `row` refers to `incoming`.

Examples, with `existing = [{id:"1",name:"Ann",city:"Oslo"}]`:
- `planUpsert([{id:"1",name:"Anne",city:""}, {id:"2",name:" Bo ",city:""}], existing, "id", "ignore")` → `{ create: [{id:"2",name:"Bo"}], update: [{key:"1", changes:{name:{from:"Ann",to:"Anne"}}}], unchanged: [], rejected: [] }`
- `planUpsert([{id:"1",city:""}, {id:" ",city:"x"}], existing, "id", "clear")` → `{ create: [], update: [{key:"1", changes:{city:{from:"Oslo",to:""}}}], unchanged: [], rejected: [{row:2, reason:"missing-key"}] }`

## 4. `orderByParent(rows: Row[], idColumn: string, parentColumn: string, knownIds: string[])`

Rows may reference a parent row (e.g. categories, or employees and managers). This orders them so every parent is loaded before its children. Returns `{ ordered: Row[]; errors: { row: number; reason: "missing-id" | "duplicate-id" | "unknown-parent" | "cycle" | "blocked" }[] }`.

- Ids and parent references are trimmed and compared case-sensitively. A missing column counts as empty. `knownIds` are ids already stored (given already trimmed).
- A row with an empty id is `missing-id`. The second and later rows with the same id are `duplicate-id`; references to that id mean the first such row. Rows with either error are not checked further.
- A row with an empty parent is a root. Otherwise the parent is the row in the file with that id; only if there is none is `knownIds` consulted (a parent found there needs no ordering). If it is in neither, the row is `unknown-parent`.
- Every row that is part of a loop of parent references within the file (including a row that is its own parent) is `cycle`.
- A row not in a loop whose chain of parents reaches an `unknown-parent` or `cycle` row is `blocked`.
- `ordered` contains the original row objects that have no error. Build it by repeatedly taking the earliest row (in file order), not yet taken and without an error, whose parent is empty, is satisfied by `knownIds`, or has already been taken.
- `errors` is sorted by `row`, one entry per failed row.

Examples, writing rows as `id←parent`:
- rows `c←b`, `a←(empty)`, `b←a`, `d←(empty)` with `knownIds = []` → `ordered` is `a, b, c, d`; `errors` is `[]`.
- rows `x←y`, `y←x`, `z←x`, `w←q`, `v←k` with `knownIds = ["k"]` → `ordered` is `v`; `errors` is `[{row:1,reason:"cycle"},{row:2,reason:"cycle"},{row:3,reason:"blocked"},{row:4,reason:"unknown-parent"}]`.

## 5. `chunkRows(rows: Row[], maxRows: number, maxChars: number): { batches: { startRow: number; endRow: number; rows: Row[] }[]; oversized: number[] }`

Splits rows into load batches.

- A row's size is the sum of the `.length` of all its values (column names do not count).
- Batches are filled in order, each taking as many consecutive rows as fit: at most `maxRows` rows and a total size of at most `maxChars`.
- A row whose own size exceeds `maxChars` goes in no batch; its row number is listed in `oversized` (ascending). It also ends the current batch, so a batch never spans it.
- `startRow` and `endRow` are the row numbers of the batch's first and last rows. No batch is empty.
- Throws a `RangeError` if `maxRows` or `maxChars` is not a positive integer.

Examples, with `r = [{a:"aa"}, {a:"bb"}, {a:"cccccc"}, {a:"d"}]`:
- `chunkRows(r, 10, 5)` → `{ batches: [{startRow:1,endRow:2,rows:[r[0],r[1]]}, {startRow:4,endRow:4,rows:[r[3]]}], oversized: [3] }`
- `chunkRows(r, 1, 100)` → four batches of one row each (`startRow` = `endRow` = 1, 2, 3, 4), `oversized: []`

## 6. `buildErrorCsv(headers: string[], rows: Row[], errors: { row: number; column?: string; message: string }[]): string`

Produces a CSV of the failed rows, for the user to fix and upload again.

- The first line is `row`, then `headers`, then `errors`.
- Then one line per row that has at least one error, in ascending row number: the row number, the row's value for each header (`""` if missing), and the errors cell. Cells are separated by `,`.
- The errors cell joins that row's errors, in the order given, with `"; "`. Each is `column: message` when `column` is a non-empty string, otherwise just `message`.
- Spreadsheet formula protection: any header name, value or errors cell that starts with `=`, `+`, `-`, `@`, tab or `\r` is prefixed with a single quote `'`. Exception: a cell that is entirely a signed number (`+` or `-`, digits, optionally a `.` followed by digits) is left as is.
- After that, a cell is wrapped in `"` (with inner `"` doubled) if it contains `,`, `"`, `\n` or `\r`, or starts or ends with a space.
- Lines are joined with `\r\n`, with no trailing line break. With no errors the result is just the header line.
- Throws a `RangeError` if any error's `row` is not an integer from 1 to `rows.length`.

Examples (results written as JavaScript string literals):
- `buildErrorCsv(["name","qty"], [{name:"ok",qty:"1"},{name:"=SUM(A1)",qty:"-5"}], [{row:2,column:"qty",message:"must be positive"},{row:2,message:"bad, row"}])` → `'row,name,qty,errors\r\n2,\'=SUM(A1),-5,"qty: must be positive; bad, row"'`
- `buildErrorCsv(["a"], [{a:'say "hi"'}], [{row:1,message:"no"}])` → `'row,a,errors\r\n1,"say ""hi""",no'`
