# CSV import and validation pipeline: core logic

Create `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. All functions are pure: they take values, return values and do not modify their arguments. Export the seven functions below.

## Shared types

```ts
type FieldType = "string" | "integer" | "number" | "boolean" | "date";
type FieldSpec = { name: string; type: FieldType; required?: boolean; unique?: boolean; aliases?: string[] };
type Value = string | number | boolean | null;
type ValidRow = { row: number; values: Record<string, Value> };
type RowError = { row: number; field: string; code: "required" | "invalid_type" | "duplicate"; value: string };
```

Field names within one list of specs are distinct. Returned objects have exactly the properties shown.

## 1. `parseCsv(text: string, delimiter?: string): string[][]`

Splits CSV text into records of fields. The delimiter defaults to `,`.

- One leading byte order mark (U+FEFF) is ignored.
- Records end with `\n`, `\r\n` or a lone `\r`. A final line ending does not create an extra record.
- A line with no characters at all is skipped. A line containing only `""` is not blank: it is a record with one empty field.
- A field whose first character is `"` is quoted. Inside it, delimiters and line endings are ordinary text (line endings are kept exactly as written), and `""` means one `"`.
- A `"` anywhere else in an unquoted field is ordinary text.
- Fields are not trimmed. Records may have different lengths. Empty text gives `[]`.
- Throws an `Error` if a quoted field is never closed, if a closing quote is followed by anything other than the delimiter, a line ending or the end of text, or if the delimiter is not exactly one character or is `"`, `\r` or `\n`.

Examples:
- `parseCsv('a,b\r\n"x,y","say ""hi"""\n')` → `[["a","b"],["x,y",'say "hi"']]`
- `parseCsv("a; b\n\n;", ";")` → `[["a"," b"],["",""]]`

## 2. `mapColumns(headers: string[], fields: FieldSpec[]): { mapping: Record<string, number>; missing: string[]; unmapped: number[] }`

Decides which column feeds each field.

- Headers, field names and aliases are compared after lowercasing and removing every character other than `a`–`z` and `0`–`9`. A header that becomes empty never matches.
- First, every field, in list order, takes the leftmost unused column matching its **name**. Only after that, each still unmatched field, in list order, tries its **aliases** in the order given, taking the leftmost unused column matching the first alias that has one.
- A column is used by at most one field.
- `mapping` holds field name → zero-based column index, for matched fields only. `missing` lists the names of unmatched **required** fields in list order. `unmapped` lists unused column indexes in ascending order.

Examples (with `fields = [{name:"email",type:"string",required:true,aliases:["E-mail Address"]},{name:"age",type:"integer"}]`):
- `mapColumns(["Age ", "e-mail address", "Notes"], fields)` → `{ mapping: { email: 1, age: 0 }, missing: [], unmapped: [2] }`
- `mapColumns(["name"], fields)` → `{ mapping: {}, missing: ["email"], unmapped: [0] }`

## 3. `parseValue(raw: string, type: FieldType): { ok: true; value: Value } | { ok: false }`

Converts one cell. The text is trimmed first. If it is then empty, the result is `{ ok: true, value: null }` for every type. Never throws for a valid type.

- `string`: the trimmed text.
- `integer`: optional `+` or `-`, then either plain digits (leading zeros allowed) or 1–3 digits followed by one or more groups of a comma and exactly 3 digits. The result must be a safe integer.
- `number`: as `integer`, optionally followed by `.` and at least one digit. Digits are required before the point. No exponents, no `Infinity`/`NaN`. The safe integer limit does not apply.
- For both numeric types, negative zero is returned as `0`.
- `boolean`: `true`, `yes`, `y`, `1` → `true`; `false`, `no`, `n`, `0` → `false`; case-insensitive.
- `date`: `YYYY-MM-DD` (2-digit month and day) or US-style `M/D/YYYY` (month and day 1 or 2 digits). The year has 4 digits, 1000–9999. It must be a real calendar date, including leap year rules. The value is the string `YYYY-MM-DD`.

Anything else gives `{ ok: false }`.

Examples:
- `parseValue(" -1,234 ", "integer")` → `{ ok: true, value: -1234 }`
- `parseValue("2/29/2024", "date")` → `{ ok: true, value: "2024-02-29" }`
- `parseValue("12,34", "number")` → `{ ok: false }`

## 4. `validateRows(rows: string[][], mapping: Record<string, number>, fields: FieldSpec[]): { valid: ValidRow[]; errors: RowError[] }`

`rows` are the data records, without the header. The row number of `rows[i]` is `i + 2`.

- A record whose cells are all empty or whitespace (including cells of unmapped columns) is skipped: it is neither valid nor an error. It still counts for numbering.
- A field's cell is `""` if the field is not in `mapping` or the record is too short.
- Each cell is converted as by `parseValue`. A failed conversion is an `invalid_type` error. An empty result for a required field is a `required` error. `value` in the error is the original, untrimmed cell.
- A record with no errors appears in `valid`; its `values` has every field name, with `null` for empty optional fields. A record with any error appears only in `errors`.
- Errors are ordered by row, then by field list order. `unique` is not checked here.

Examples (with `f = [{name:"id",type:"integer",required:true},{name:"ok",type:"boolean"}]`):
- `validateRows([["7",""]], {id:0, ok:1}, f)` → `{ valid: [{row:2, values:{id:7, ok:null}}], errors: [] }`
- `validateRows([[""," maybe"]], {id:0, ok:1}, f)` → `{ valid: [], errors: [{row:2,field:"id",code:"required",value:""},{row:2,field:"ok",code:"invalid_type",value:" maybe"}] }`

## 5. `dedupeRows(rows: ValidRow[], fields: FieldSpec[]): { unique: ValidRow[]; errors: RowError[] }`

Rejects rows that repeat a value in a `unique` field. Rows are processed in the order given.

- Each unique field is checked independently (not as a combined key). Strings are compared ignoring case. `null` never counts as a duplicate.
- A row is rejected if any of its unique values equals that of an earlier **kept** row. A rejected row contributes none of its values to later comparisons.
- A rejected row gets one `duplicate` error per clashing field, in field list order, with `value` equal to `String()` of that row's value.

Examples (with `f = [{name:"id",type:"string",unique:true}]`):
- `dedupeRows([{row:2,values:{id:"A"}},{row:3,values:{id:"a"}}], f)` → `{ unique: [{row:2,values:{id:"A"}}], errors: [{row:3,field:"id",code:"duplicate",value:"a"}] }`
- `dedupeRows([{row:2,values:{id:null}},{row:3,values:{id:null}}], f)` → `{ unique: [{row:2,values:{id:null}},{row:3,values:{id:null}}], errors: [] }`

## 6. `formatErrorReport(errors: RowError[]): string`

Produces a CSV report.

- The first line is `row,field,code,value`; then one line per error, sorted by row number ascending (errors on the same row keep their given order).
- Lines are joined with `\n`, with no trailing newline. No errors gives just the header.
- In the `field` and `value` columns, text starting with `=`, `+`, `-` or `@` is first prefixed with `'` (to stop spreadsheets running it as a formula).
- Then a cell is wrapped in `"`, with inner `"` doubled, if it contains `,`, `"`, `\r` or `\n`, or begins or ends with a space. Otherwise it is written as is.

Examples:
- `formatErrorReport([])` → `"row,field,code,value"`
- `formatErrorReport([{row:3,field:"a",code:"invalid_type",value:"=1,2"},{row:2,field:"b",code:"required",value:""}])` → `"row,field,code,value\n2,b,required,\n3,a,invalid_type,\"'=1,2\""`

## 7. `importCsv(text: string, fields: FieldSpec[]): { rows: Record<string, Value>[]; errors: RowError[]; missing: string[]; total: number; imported: number; rejected: number }`

Runs the whole pipeline on comma-delimited text. The first record is the header.

- Errors thrown by `parseCsv` are passed on.
- `missing` is as in `mapColumns` (empty text has no headers). If it is not empty, nothing is validated: `rows` and `errors` are empty and `total`, `imported`, `rejected` are all `0`.
- Otherwise the data records are validated, and the valid ones deduplicated.
- `rows` holds the `values` of the surviving rows in file order. `errors` holds validation and duplicate errors together, ordered by row (several errors on one row stay in field list order).
- `total` counts data records excluding skipped all-whitespace ones, `imported` is `rows.length`, and `rejected` is `total - imported` (rows, not errors).
- Row numbers count records returned by `parseCsv` (the header is 1), so blank lines skipped by the parser do not count.

Examples (with `f = [{name:"id",type:"integer",required:true,unique:true}]`):
- `importCsv("ID\n1\n\n1\nx\n", f)` → `{ rows: [{id:1}], errors: [{row:3,field:"id",code:"duplicate",value:"1"},{row:4,field:"id",code:"invalid_type",value:"x"}], missing: [], total: 3, imported: 1, rejected: 2 }`
- `importCsv("name\nbob", f)` → `{ rows: [], errors: [], missing: ["id"], total: 0, imported: 0, rejected: 0 }`
