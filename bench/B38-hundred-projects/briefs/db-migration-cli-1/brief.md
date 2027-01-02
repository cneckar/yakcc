# Core logic for a database migration runner

Implement the pure logic behind a tool that creates, orders, applies and rolls back SQL schema migrations. Nothing here touches a database, the file system or the clock: every function takes values and returns values.

Create `src/index.ts` (TypeScript; other files under `src/` are allowed) and export everything below from it. Use only the language's standard library, including Node's built-in modules.

## Shared definitions

**Errors.** Export a class `MigrationError extends Error` with a string property `code`. Every error described below is a thrown `MigrationError` with the stated code. The message is up to you.

**Versions** are strings of one or more ASCII digits, possibly very long (more than 20 digits must work). They are compared **as whole numbers**, not as text: `"9"` is lower than `"10"`, and `"001"` and `"1"` are the same version. This applies everywhere versions are matched or ordered. Returned versions keep their original spelling.

**Types.**

```ts
type MigrationFile    = { version: string; name: string; checksum: string };
type ReversibleFile   = MigrationFile & { down: string | null };
type AppliedMigration = { version: string; checksum: string };
type StatusEntry      = { version: string; name: string | null;
                          state: "applied" | "pending" | "modified" | "missing" };
```

`files` arguments describe the migrations that exist now; `applied` arguments describe those recorded as run. Both may be in any order. You may assume `applied` never contains the same version twice.

## 1. `createMigrationFilename(name: string, now: Date): string`

Returns `<timestamp>_<slug>.sql`.

- The timestamp is `now` in **UTC** as `YYYYMMDDHHMMSS` (milliseconds dropped). You may assume years 0000–9999.
- The slug is made from `name`: ASCII letters `A`–`Z` are lowercased; then every run of characters other than `a`–`z` and `0`–`9` (including non-ASCII letters) becomes a single `_`; leading and trailing `_` are removed.
- An empty slug throws `INVALID_NAME`. An invalid `Date` throws `INVALID_DATE`. If both apply, `INVALID_NAME`.

Examples:

- `("Add users table", new Date("2024-03-05T07:08:09.999Z"))` → `"20240305070809_add_users_table.sql"`
- `("  Drop--OLD index!! ", new Date("2023-12-31T23:59:59Z"))` → `"20231231235959_drop_old_index.sql"`

## 2. `parseMigrationFilename(filename: string): { version: string; name: string } | null`

A migration filename is: one or more digits, an underscore, a non-empty name made of ASCII letters, digits, `_` or `-`, then `.sql` (lowercase). The version is the leading digits; the name is everything between that first underscore and `.sql`. Anything else, including a path with directories, returns `null`. Never throws.

Examples:

- `"0002_add_email.sql"` → `{ version: "0002", name: "add_email" }`
- `"7_Fix-2_things.sql"` → `{ version: "7", name: "Fix-2_things" }`
- `"notes.sql"` → `null`

## 3. `parseMigration(content: string): { up: string; down: string | null }`

Splits a migration file into its two sections.

- `\r\n` is treated as `\n` (the returned text uses `\n`).
- A marker is a whole line which, after trimming surrounding whitespace, is exactly `-- migrate:up` or `-- migrate:down` (case-sensitive). Any other line is ordinary text.
- `up` is the text after the up marker up to the down marker (or the end). `down` is the text after the down marker to the end. Each is trimmed of surrounding whitespace.
- `down` is `null` when there is no down marker, and `""` when the marker exists but its section is empty. `up` may be `""`.
- Before the up marker only blank lines and lines starting (after trimming) with `--` are allowed.

Errors, checked in this order:

1. `DUPLICATE_MARKER`: either marker appears more than once.
2. `MISSING_UP`: there is no up marker.
3. `MARKER_ORDER`: the down marker comes before the up marker.
4. `CONTENT_BEFORE_UP`: some other text precedes the up marker.

Examples:

- `"-- migrate:up\nCREATE TABLE a (id int);\n\n-- migrate:down\nDROP TABLE a;\n"` → `{ up: "CREATE TABLE a (id int);", down: "DROP TABLE a;" }`
- `"-- note\r\n  -- migrate:up  \r\nSELECT 1;\r\nSELECT 2;\r\n"` → `{ up: "SELECT 1;\nSELECT 2;", down: null }`

## 4. `checksum(content: string): string`

The SHA-256, as 64 lowercase hex characters, of the UTF-8 bytes of the content after this normalisation:

1. every `\r\n` becomes `\n`;
2. spaces and tabs at the end of every line (including the last) are removed;
3. then all `\n` characters at the very end are removed.

Nothing else changes (leading whitespace and letter case matter).

Examples:

- `"SELECT 1;"`, and also `"SELECT 1;  \r\n\r\n"` → `"17db4fd369edb9244b9f91d9aeed145c3d04ad8ba6e95d06247f07a63527d11a"`
- `"CREATE TABLE a (id int);\t\r\nDROP TABLE b;\n"` → `"b4a28f400ab51a28b73a073f1684861b9333ac78c5b36fc50855c98d13fd7697"`

## 5. `splitStatements(sql: string): string[]`

Splits SQL into statements at semicolons. A semicolon does **not** split when it is inside:

- a single-quoted string `'...'` or a double-quoted identifier `"..."`. A doubled quote (`''` or `""`) stands for a literal quote and does not end it. Backslashes have no special meaning.
- a line comment, from `--` to the end of the line or input;
- a block comment, from `/*` to the first following `*/` (no nesting);
- a dollar-quoted block: it opens with `$$` or `$tag$` (tag: a letter or `_`, then letters, digits or `_`; ASCII only) and closes at the next occurrence of exactly the same delimiter. A `$` directly preceded by an ASCII letter, digit, `_` or `$` does not open a block. So `$1` and `a$$` open nothing.

Whatever starts first wins: for example, `--` inside a string is not a comment, and a quote inside a comment opens nothing.

Each returned statement is the text between splitting semicolons, without the semicolon, trimmed of surrounding whitespace; comments inside it are kept as written (so a comment following a `;` belongs to the next piece). Pieces containing nothing but whitespace and comments are dropped. The last statement needs no semicolon.

An unclosed string, identifier, block comment or dollar-quoted block throws `UNTERMINATED`.

Examples:

- `"INSERT INTO t VALUES ('a;b');\nSELECT 2;"` → `["INSERT INTO t VALUES ('a;b')", "SELECT 2"]`
- `"SELECT 1; -- one; done\nSELECT 2;\n-- end"` → `["SELECT 1", "-- one; done\nSELECT 2"]`
- `"DO $x$ a; $$ b; $x$; SELECT $1"` → `["DO $x$ a; $$ b; $x$", "SELECT $1"]`

## 6. `getStatus(files: MigrationFile[], applied: AppliedMigration[]): StatusEntry[]`

Returns one entry per version found in either list, sorted by version ascending.

- `pending`: in `files` only.
- `applied`: in both, with identical checksums.
- `modified`: in both, with different checksums.
- `missing`: in `applied` only; `name` is `null`.

The entry's `version` is spelled as in `files` when the file exists, otherwise as in `applied`. Two files with the same version throw `DUPLICATE_VERSION`.

Examples (`F(v, n, c)` means `{version: v, name: n, checksum: c}`, `A(v, c)` means `{version: v, checksum: c}`):

- `([F("10","b","y"), F("9","a","x")], [A("9","x")])` → `[{version:"9",name:"a",state:"applied"}, {version:"10",name:"b",state:"pending"}]`
- `([F("002","b","new")], [A("2","old"), A("1","z")])` → `[{version:"1",name:null,state:"missing"}, {version:"002",name:"b",state:"modified"}]`

## 7. `planUp(files, applied, options?: { target?: string; allowOutOfOrder?: boolean }): string[]`

`files: MigrationFile[]`, `applied: AppliedMigration[]`. Returns the versions to apply (spelled as in `files`), ascending: all pending ones, or with `target`, the pending ones whose version is not above `target`. A target below everything pending gives `[]`.

Errors, checked in this order:

1. `DUPLICATE_VERSION`: as in `getStatus`.
2. `UNKNOWN_TARGET`: `target` is given and no file has that version.
3. `CHECKSUM_MISMATCH`: any migration is `modified` (even one beyond the target).
4. `MISSING_MIGRATION`: any migration is `missing` (even one beyond the target).
5. `OUT_OF_ORDER`: `allowOutOfOrder` is not `true` and some version that would be returned is lower than the highest applied version. With `allowOutOfOrder: true` it is simply included.

Examples, with `files = [F("1","a","x"), F("2","b","y"), F("3","c","z")]`:

- `(files, [A("1","x")])` → `["2","3"]`
- `(files, [A("2","y")], { allowOutOfOrder: true, target: "2" })` → `["1"]`

## 8. `planDown(files, applied, options?: { steps?: number; target?: string }): string[]`

`files: ReversibleFile[]`, `applied: AppliedMigration[]`. Returns the applied versions to roll back, **highest first**, spelled as in `files`.

- With neither option, roll back one: the highest applied version.
- `steps: n` rolls back the `n` highest applied versions, or all of them if there are fewer. Pending files are ignored.
- `target: v` rolls back every applied version above `v`; `v` itself stays applied. `v` must be an applied version, or have the value zero (roll back everything).
- If there is nothing to roll back, return `[]`.
- Checksums are not compared here.

Errors, checked in this order:

1. `DUPLICATE_VERSION`: two files share a version.
2. `INVALID_OPTIONS`: both `steps` and `target` are given, or `steps` is not a positive integer.
3. `UNKNOWN_TARGET`: `target` is neither zero nor an applied version.
4. Then each selected version is examined, highest first, and the first problem found is thrown: `MISSING_MIGRATION` if it has no file; `IRREVERSIBLE` if its file's `down` is `null` or only whitespace. Versions not selected are not examined.

Examples, with `files = [R("1","DROP A;"), R("2",null), R("3","DROP C;")]` (`R(v, d)` is a file with version `v` and `down: d`):

- `(files, [A("1","x"), A("2","x"), A("3","x")])` → `["3"]`
- `(files, [A("1","x")], { target: "0" })` → `["1"]`
- `(files, [A("1","x"), A("2","x"), A("3","x")], { steps: 2 })` → throws `IRREVERSIBLE`
