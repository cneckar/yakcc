# Core logic for a per-stage environment secrets CLI

Write the core logic of a CLI that keeps environment variables per stage (such as `dev` or `prod`) and injects them into commands. Encryption, file access and process spawning are handled elsewhere: everything here works on already-decrypted values, takes plain values and returns plain values.

Create `src/index.ts` (TypeScript, ES module) exporting the six functions below. You may add other files under `src/`. Use only the standard library.

General rules:
- No function may modify its arguments.
- Errors are thrown as `Error` instances with exactly the message shown.
- "Sorted" means the default JavaScript string order (`["B", "_A", "a"]`).

## 1. `resolveStage(stages, name)`

```
stages: Record<string, { extends?: string; vars: Record<string, string | null> }>
name:   string
returns Record<string, { value: string; from: string }>
```

A stage may extend one parent stage, which may extend another, and so on. The result holds the effective variables of stage `name`. A stage's own entry wins over anything inherited. `from` is the name of the stage that supplied the value (a child that repeats the parent's value is still the supplier). An entry of `null` removes the inherited variable; a stage further down the chain may set it again. A `null` for a variable that was never set does nothing. An empty string is a normal value.

Errors:
- `unknown stage: X` if `name`, or any `extends` along its chain, names a stage that does not exist.
- `cycle: A -> B -> A` if the chain returns to a stage already visited. The message lists the stages in the order followed from `name`, ending with the first repeated one. For example, if `a` extends `b`, `b` extends `c` and `c` extends `b`, the message for `a` is `cycle: a -> b -> c -> b`.

Examples, with
```
stages = {
  base: { vars: { HOST: "localhost", DEBUG: "1" } },
  prod: { extends: "base", vars: { HOST: "example.com", DEBUG: null } }
}
```
- `resolveStage(stages, "prod")` → `{ HOST: { value: "example.com", from: "prod" } }`
- `resolveStage(stages, "base")` → `{ HOST: { value: "localhost", from: "base" }, DEBUG: { value: "1", from: "base" } }`

## 2. `buildChildEnv(parent, secrets, options?)`

```
parent:  Record<string, string | undefined>
secrets: Record<string, string>
options: { override?: boolean; only?: string[]; except?: string[] }
returns { env: Record<string, string>; injected: string[]; skipped: string[] }
```

Builds the environment for the child command.

- A secret is *selected* if its name matches at least one pattern in `only` (when `only` is omitted, every name qualifies; an empty array selects nothing) and matches no pattern in `except`.
- In a pattern, `*` matches any run of characters, including none. Every other character is literal. A pattern must match the whole name, case-sensitively.
- `env` starts as all entries of `parent` whose value is not `undefined`. Selected secrets are then added.
- If a selected secret's name already has a defined value in `parent`: with `override` true (the default) the secret replaces it; with `override` false the parent value stays.
- `injected` is the sorted names of the secrets written into `env`. `skipped` is the sorted names of selected secrets left out because the parent value was kept. Unselected secrets appear in neither.

Examples:
- `buildChildEnv({ PATH: "/bin", A: "old" }, { A: "new", B: "2" })` → `{ env: { PATH: "/bin", A: "new", B: "2" }, injected: ["A", "B"], skipped: [] }`
- `buildChildEnv({ DB_URL: "x" }, { DB_URL: "y", DB_PASS: "p", API: "k" }, { override: false, only: ["DB_*"] })` → `{ env: { DB_URL: "x", DB_PASS: "p" }, injected: ["DB_PASS"], skipped: ["DB_URL"] }`

## 3. `expandArgs(args, env)`

```
args: string[]
env:  Record<string, string>
returns string[]
```

Substitutes variables into command arguments. Each argument is scanned left to right and yields exactly one output argument, even if it ends up empty or contains spaces. A `NAME` is a letter or `_` followed by letters, digits or `_` (ASCII only).

- `$$` produces a single `$`.
- `${NAME}` produces the value of `NAME` (which may be empty). If `NAME` is not in `env`, throw `missing variable: NAME`, reporting the first such failure in argument order, then left to right.
- `${NAME:-fallback}` produces the value of `NAME` if it is present and non-empty, otherwise `fallback`. The fallback is everything up to the first `}`, may be empty, and is used literally (no substitution inside it).
- Any other `$` is an ordinary character, and scanning continues with the character after it. This covers `$NAME`, `${1X}`, `${A-b}` and a `${` with no closing `}`.

Substituted values are never scanned again.

Examples:
- `expandArgs(["--url=${URL}", "$$HOME"], { URL: "http://h" })` → `["--url=http://h", "$HOME"]`
- `expandArgs(["${PORT:-80}", "$PORT"], {})` → `["80", "$PORT"]`

## 4. `redactOutput(text, secrets, options?)`

```
text:    string
secrets: Record<string, string>
options: { minLength?: number }   // default 4
returns  string
```

Hides secret values in a command's output.

- For each secret, the strings to hide are its whole value and, if the value contains line breaks (`\n` or `\r\n`), also each of its lines (without the line break characters). Any such string shorter than `minLength`, or empty, is not hidden (this applies to the whole value and to each line separately). Matching is literal and case-sensitive.
- Find every occurrence of every such string in the original `text`, including occurrences that overlap each other.
- Occurrences that share at least one character are merged into one region (transitively). Occurrences that merely touch stay separate.
- Each region is replaced by `[REDACTED:NAME]`. `NAME` belongs to the occurrence in the region that starts earliest; among those starting at the same place, the longest; if still tied, the name that sorts first.

Examples:
- `redactOutput("token=abcd1234 ok", { TOKEN: "abcd1234" })` → `"token=[REDACTED:TOKEN] ok"`
- `redactOutput("xxhello-worldxx abc", { A: "hello-", B: "o-world", C: "abc" })` → `"xx[REDACTED:A]xx abc"` (`C` is shorter than 4)

## 5. `replayHistory(entries, upTo?)`

```
entries: Array<{ version: number; op: "set" | "unset"; key: string; value?: string }>
upTo:    number
returns  Record<string, string>
```

Each stage keeps a change log. Versions are positive integers. Entries are applied in ascending version order, regardless of their order in the array; entries with the same version keep their array order. Only entries with `version <= upTo` are applied (all of them if `upTo` is omitted). `set` assigns the value (which may be empty); `unset` removes the key and does nothing if it is absent.

If any `set` entry has no `value`, whether or not it would be applied, throw `missing value: KEY`.

Examples, with
```
log = [
  { version: 1, op: "set", key: "A", value: "1" },
  { version: 2, op: "set", key: "B", value: "2" },
  { version: 3, op: "unset", key: "A" }
]
```
- `replayHistory(log)` → `{ B: "2" }`
- `replayHistory(log, 2)` → `{ A: "1", B: "2" }`

## 6. `planRollback(entries, target)`

```
entries: same as replayHistory
target:  number
returns  Array<{ version: number; op: "set" | "unset"; key: string; value?: string }>
```

Returns the new log entries that, appended to `entries`, make the current state equal to the state at version `target`. History is never rewritten.

- The latest version is the highest version in `entries`, or 0 if there are none. `target` must be an integer from 0 to the latest version inclusive, otherwise throw `invalid version: N` (`N` is the given target).
- All returned entries have version `latest + 1`.
- There is one entry per key whose current state differs from its state at `target`: `set` with the old value, or `unset` (with no `value` property) if the key did not exist then. Keys that already match are omitted.
- Entries are sorted by `key`.

Examples, with `log` as above:
- `planRollback(log, 1)` → `[{ version: 4, op: "set", key: "A", value: "1" }, { version: 4, op: "unset", key: "B" }]`
- `planRollback(log, 3)` → `[]`
