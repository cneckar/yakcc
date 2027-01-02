# Core logic for a SQL database migration runner

Write the pure logic behind a migration runner in TypeScript. Create `src/index.ts` (you may add other files under `src/`) and export the six functions below from `src/index.ts`. Use only the standard library. Nothing here touches a database, the disk or the clock: every function takes values and returns values, and none may modify its arguments. "Throws" means throwing an `Error` (or a subclass); the message text matters only where this brief gives it.

## 1. Naming a new migration

`migrationFilename(name: string, at: Date, existing: string[]): string`

Returns `<timestamp>_<slug>.sql`.

- **Timestamp:** `at` in UTC as `YYYYMMDDHHMMSS`; milliseconds are ignored. You may assume years from 1000 to 9999. An invalid `Date` throws.
- **Slug:** ASCII letters `A–Z` are lowercased. Then every run of characters other than `a–z` and `0–9` (including non-ASCII letters) becomes a single `_`. Leading and trailing `_` are removed. The result is cut to at most 50 characters, and any `_` left at the end by the cut is removed. An empty slug throws.
- **Collisions:** `existing` holds filenames. If any of them starts with `<timestamp>_`, whatever its slug, add one second to the timestamp (with normal calendar carry) and check again, until the timestamp is free.

```ts
migrationFilename("Add users table!", new Date("2024-03-05T07:08:09.999Z"), [])
// "20240305070809_add_users_table.sql"
migrationFilename("  Drop--Index ", new Date("2024-12-31T23:59:59Z"), ["20241231235959_other.sql"])
// "20250101000000_drop_index.sql"
```

## 2. Parsing a migration file

`parseMigration(source: string): { up: string; down: string | null; transaction: boolean }`

`\r\n` is treated as `\n`. A **marker line** is a line which, after trimming whitespace, is exactly `-- migrate:up` or `-- migrate:down`. The up marker may also carry the option `transaction:false`, separated from it by one or more spaces or tabs.

The following throw:

- any other line whose trimmed text starts with `-- migrate:` (unknown direction, unknown option, option on the down marker);
- no up marker, more than one up marker, or more than one down marker;
- a down marker before the up marker;
- any line before the up marker that is neither blank nor (after trimming) starting with `--`.

A section is the lines after its marker, up to the next marker or the end of the file. Blank (empty or whitespace-only) lines at the start and end of a section are removed; the remaining lines are kept exactly as written, joined with `\n`, with no trailing newline.

`down` is `null` when there is no down marker, and `""` when the marker exists but its section is empty. `up` may also be `""`. `transaction` is `false` only when the up marker has `transaction:false`.

```ts
parseMigration("-- add t\n-- migrate:up\n\nCREATE TABLE t (\n  id int\n);\n\n-- migrate:down\nDROP TABLE t;\n")
// { up: "CREATE TABLE t (\n  id int\n);", down: "DROP TABLE t;", transaction: true }
parseMigration("-- migrate:up transaction:false\r\nCREATE INDEX CONCURRENTLY i ON t (id);\r\n")
// { up: "CREATE INDEX CONCURRENTLY i ON t (id);", down: null, transaction: false }
```

## 3. Splitting SQL into statements

`splitStatements(sql: string): string[]`

Statements are separated by `;`. A semicolon does not separate when it is inside any of these:

- a single-quoted string, where `''` is an escaped quote;
- a double-quoted identifier, where `""` is an escaped quote;
- a line comment, from `--` to the next newline or the end of input;
- a block comment, from `/*` to the first following `*/` (they do not nest);
- a dollar-quoted string, from an opening `$tag$` to the next occurrence of exactly the same `$tag$`. The tag is either empty or matches `[A-Za-z_][A-Za-z0-9_]*`. A `$` immediately preceded by an ASCII letter, digit, `_` or `$` never opens a dollar quote.

Backslashes have no special meaning. Whichever construct opens first wins: comment or quote openers inside another of these constructs are ordinary text.

Each returned statement is trimmed of surrounding whitespace and does not include its separating `;`. Comments stay in the statement text. A piece consisting only of whitespace and comments is dropped. The last statement needs no `;`. An unterminated string, identifier, block comment or dollar quote throws.

```ts
splitStatements("INSERT INTO t VALUES ('a;b');\n-- done; really\nSELECT 1")
// ["INSERT INTO t VALUES ('a;b')", "-- done; really\nSELECT 1"]
splitStatements("CREATE FUNCTION f() AS $fn$ BEGIN; END $fn$;; /* x; */ ;")
// ["CREATE FUNCTION f() AS $fn$ BEGIN; END $fn$"]
```

## 4. Substituting variables

`substituteVariables(sql: string, vars: Record<string, string>): string`

Each `${name}`, where `name` matches `[A-Za-z_][A-Za-z0-9_]*`, is replaced by `vars[name]`. This applies everywhere in the text, including inside quotes and comments.

- The text is scanned left to right. The three characters `$${` produce the literal two characters `${`, and scanning continues after them (so `$${name}` becomes `${name}`).
- Any other `${` not followed by a valid name and `}` is left unchanged.
- Inserted values are used literally and are not expanded again. An empty string is a valid value.
- Only the object's own properties count as defined.
- If any referenced names are undefined, throw an `Error` whose message is exactly `Missing variables: ` followed by those names, each listed once, in order of first appearance, separated by `, `.

```ts
substituteVariables("GRANT SELECT ON ${schema}.t TO ${role};", { schema: "app", role: "ro" })
// "GRANT SELECT ON app.t TO ro;"
substituteVariables("SELECT '$${a}', '${a}', '$1'", { a: "${b}" })
// "SELECT '${a}', '${b}', '$1'"
```

## 5. Replaying the history log

`replayHistory(events: { version: string; direction: "up" | "down"; ok: boolean }[]): { applied: string[]; dirty: string | null }`

Events are in chronological order. `applied` lists the currently applied versions in the order they were applied. A failed event (`ok: false`) leaves `applied` unchanged and makes its version **dirty**.

While nothing is dirty, every event (successful or failed) must be valid: `up` requires a version that is not applied, and `down` requires one that is applied. Otherwise throw. A successful `up` appends the version; a successful `down` removes it.

While a version is dirty:

- any event for a different version throws;
- events for the dirty version may go in either direction and have no precondition;
- a failed one leaves it dirty;
- a successful one clears the dirty state. `up` then means the version is applied (appended if absent, left in its place if already there); `down` means it is not applied (removed if present).

```ts
replayHistory([
  { version: "1", direction: "up", ok: true },
  { version: "2", direction: "up", ok: true },
  { version: "1", direction: "down", ok: true },
])
// { applied: ["2"], dirty: null }
replayHistory([
  { version: "1", direction: "up", ok: true },
  { version: "2", direction: "up", ok: false },
])
// { applied: ["1"], dirty: "2" }
```

## 6. Planning transactions

`planExecution(migrations: { statements: string[]; transaction: boolean }[], mode: "each" | "all" | "none"): string[]`

Returns the flat list of statements to execute, keeping the given order of migrations and statements, with the strings `"BEGIN"` and `"COMMIT"` inserted:

- `"each"`: every migration with `transaction: true` is wrapped in its own `BEGIN` … `COMMIT`.
- `"all"`: each longest run of consecutive migrations with `transaction: true` shares one `BEGIN` … `COMMIT`. A migration with `transaction: false` ends the run and runs unwrapped.
- `"none"`: nothing is wrapped.

A migration with no statements is ignored completely: it produces no `BEGIN`/`COMMIT` and does not end a run.

```ts
const m = [
  { statements: ["A"], transaction: true },
  { statements: ["B"], transaction: true },
  { statements: ["C"], transaction: false },
]
planExecution(m, "each") // ["BEGIN", "A", "COMMIT", "BEGIN", "B", "COMMIT", "C"]
planExecution(m, "all")  // ["BEGIN", "A", "B", "COMMIT", "C"]
```
