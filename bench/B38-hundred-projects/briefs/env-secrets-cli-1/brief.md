# Core logic for an environment secrets manager CLI

The tool stores encrypted environment variables per stage (`dev`, `prod`, ...) and injects them into commands. You are writing only its pure logic: no file, network, process, clock or randomness access. Keys and IVs are passed in.

Create `src/index.ts` (TypeScript, run directly by Node 22, so use only type syntax that can be stripped: no `enum`, `namespace` or parameter properties). Export everything below from it. You may add other files under `src/`, importing them with their `.ts` extension. Use only the Node standard library.

A **valid name** matches `[A-Za-z_][A-Za-z0-9_]*` in full. "Throws" means throwing an `Error` (or subclass). Where a message requirement is given, the message must contain that text. Sorting of names is by default JavaScript string order (so `B` comes before `a`). Examples are written as TypeScript values and string literals, so `\n` in them is a real newline and `\\` is one backslash.

## 1. `parseDotenv(text: string): Record<string, string>`

Parses `.env` text. Lines are separated by `\n`; one trailing `\r` on a line is removed.

- Lines that are blank, or whose first non-whitespace character is `#`, are ignored.
- Otherwise a line is: optional leading whitespace, optionally the word `export` followed by whitespace, a valid name, optional spaces/tabs, `=`, and the value. Anything else is an error.
- Spaces and tabs between `=` and the value are skipped.
- **Double-quoted value** (starts with `"`): ends at the next unescaped `"`. The escapes `\n`, `\r`, `\t`, `\\` and `\"` become newline, carriage return, tab, backslash and quote. Any other backslash pair is kept unchanged (both characters).
- **Single-quoted value** (starts with `'`): everything up to the next `'`, taken literally.
- After a closing quote there may only be whitespace, optionally followed by a comment starting with `#`. A missing closing quote, or other trailing text, is an error. Quoted values cannot span lines.
- **Unquoted value**: a `#` that is immediately preceded by a space or tab (anywhere after the `=`) starts a comment; any other `#` is part of the value. Trailing spaces and tabs are removed. The value may be empty and may contain `=`.
- If a name appears twice, the last one wins.
- Errors throw with a message containing `line N`, where N is the 1-based line number.

Examples:

- `parseDotenv("# db\nexport HOST = localhost # local\nPASS=a#b\nX= #none\nY=#yes")` → `{ HOST: "localhost", PASS: "a#b", X: "", Y: "#yes" }`
- `parseDotenv("A=\"1\\n2\"\nB='1\\n2' # raw")` → `{ A: "1\n2", B: "1\\n2" }`
- `parseDotenv("A=1\noops")` throws, message contains `line 2`

## 2. `formatDotenv(vars: Record<string, string>): string`

Writes variables as `.env` text: one `NAME=value` line per entry, names sorted, every line (including the last) ending in `\n`. An empty object gives `""`.

- A value made only of the characters `A-Z a-z 0-9 _ . / : @ -` (or empty) is written bare.
- Any other value is wrapped in double quotes, with backslash, `"`, newline, carriage return and tab written as `\\`, `\"`, `\n`, `\r`, `\t` (two characters each).
- A name that is not valid throws, with the name in the message.

Examples:

- `formatDotenv({ B: "hello world", A: "x/y" })` → `"A=x/y\nB=\"hello world\"\n"`
- `formatDotenv({ K: "a\nb", E: "" })` → `"E=\nK=\"a\\nb\"\n"`

## 3. `encryptSecret(plaintext: string, key: Uint8Array, iv: Uint8Array, context: string): string`

Encrypts one value with AES-256-GCM. The plaintext is encoded as UTF-8. The UTF-8 bytes of `context` (for example `"prod/DB_PASSWORD"`) are the additional authenticated data, so a token cannot be moved to another stage or name. The result is `v1:<iv>:<tag>:<ciphertext>`, each of the last three in standard padded base64; the tag is 16 bytes. An empty plaintext gives an empty last part.

Throws if `key` is not 32 bytes or `iv` is not 12 bytes.

Examples, with `key` = 32 bytes all `0x01` and `iv` = 12 bytes all `0x02`:

- `encryptSecret("hunter2", key, iv, "prod/DB_PASSWORD")` → `"v1:AgICAgICAgICAgIC:rjVO4nYtCVdjYq2+7RW/Xw==:b6OnPS8l8w=="`
- `encryptSecret("", key, iv, "dev/EMPTY")` → `"v1:AgICAgICAgICAgIC:NwtsnCg2atEz7BEwRF2RUw==:"`

## 4. `decryptSecret(token: string, key: Uint8Array, context: string): string`

Reverses `encryptSecret`. Throws if the key is not 32 bytes; if the token does not have exactly four `:`-separated parts with the first equal to `v1`; if the decoded IV is not 12 bytes or the decoded tag is not exactly 16 bytes (shortened tags must be rejected); or if authentication fails (wrong key, wrong context or altered data).

Examples, with the same `key`:

- `decryptSecret("v1:AgICAgICAgICAgIC:rjVO4nYtCVdjYq2+7RW/Xw==:b6OnPS8l8w==", key, "prod/DB_PASSWORD")` → `"hunter2"`
- `decryptSecret("v1:AgICAgICAgICAgIC:NwtsnCg2atEz7BEwRF2RUw==:", key, "dev/EMPTY")` → `""`
- `decryptSecret("v1:AgICAgICAgICAgIC:rjVO4nYtCVdjYq2+7RW/Xw==:b6OnPS8l8w==", key, "dev/DB_PASSWORD")` throws

## 5. `resolveStage(stages: Record<string, { extends?: string; vars: Record<string, string | null> }>, name: string): Record<string, string>`

Computes a stage's variables including inheritance. Start with the most distant ancestor and apply each descendant in turn, ending with `name`. A string value (including `""`) sets or overrides the variable. `null` removes an inherited variable (harmless if there is none); a later descendant may set it again. The input is not modified.

- If the requested stage or any parent is not an own property of `stages`, throws with that stage's name in the message.
- If the `extends` chain loops, throws with `cycle` in the message.

Examples, with `s = { base: { vars: { A: "1", B: "2" } }, prod: { extends: "base", vars: { A: "9", B: null } } }`:

- `resolveStage(s, "prod")` → `{ A: "9" }`
- `resolveStage(s, "base")` → `{ A: "1", B: "2" }`
- `resolveStage(s, "qa")` throws, message contains `qa`

## 6. `interpolate(vars: Record<string, string>): Record<string, string>`

Returns a new object with references expanded in every value. Values are read left to right:

- `$$` becomes a literal `$`.
- `${NAME}`, where NAME is a valid name, becomes the fully expanded value of `NAME` in `vars` (references may chain, in any order of definition).
- Any other `$` stays as it is (`$NAME`, `${1x}`, an unclosed `${`, a final `$`).

Text inserted by a reference is not processed a second time. A reference to a name not in `vars` throws with that name in the message. A circular reference (direct or indirect) throws with `cycle` in the message.

Examples:

- `interpolate({ URL: "http://${HOST}:${PORT}", HOST: "x", PORT: "80" })` → `{ URL: "http://x:80", HOST: "x", PORT: "80" }`
- `interpolate({ A: "$$5 $${B} $B", C: "$$$$", D: "${C}" })` → `{ A: "$5 ${B} $B", C: "$$", D: "$$" }`

## 7. `parseArgs(argv: string[]): { command: "set" | "get" | "list" | "rm" | "run"; stage: string; args: string[]; reveal: boolean }`

`argv` holds only the user's arguments. `argv[0]` must be the command. After it, options and positional arguments may be mixed in any order, up to the first `--`.

- Stage: `--stage X`, `--stage=X` or `-s X`; default `"dev"`. X must match `[a-z][a-z0-9-]*` in full. A missing or invalid X throws. If given several times (all valid), the last wins.
- `--reveal` sets `reveal: true` (default `false`); it is allowed only for `get` and `list`.
- Any other token before `--` that starts with `-` throws (other than the X consumed by `--stage`/`-s`).
- `set` takes exactly 2 positionals (name, value), `get` and `rm` exactly 1, `list` none. For these four, everything after `--` is positional, even if it starts with `-`.
- `run` requires `--` followed by at least one token, and no positionals before it. `args` is everything after that first `--`, verbatim.
- A missing or unknown command, or a wrong number of positionals, throws.

Examples:

- `parseArgs(["get", "API_KEY", "--reveal", "-s", "prod"])` → `{ command: "get", stage: "prod", args: ["API_KEY"], reveal: true }`
- `parseArgs(["run", "--stage=qa", "--", "npm", "test", "--", "-s"])` → `{ command: "run", stage: "qa", args: ["npm", "test", "--", "-s"], reveal: false }`
- `parseArgs(["set", "K", "--", "-1"])` → `{ command: "set", stage: "dev", args: ["K", "-1"], reveal: false }`

## 8. `buildEnv(parent: Record<string, string | undefined>, secrets: Record<string, string>, options?: { preserve?: boolean }): { env: Record<string, string>; conflicts: string[] }`

Builds the environment for a child command. `env` contains every `parent` entry whose value is not `undefined`, plus the secrets. When a name is defined in both, the secret wins, unless `preserve` is `true`, in which case the parent's value is kept. `conflicts` lists, sorted, the names defined in both with *different* values (whatever `preserve` is). A parent entry that is `undefined` does not count as defined. Inputs are not modified.

Examples:

- `buildEnv({ PATH: "/bin", A: "1" }, { A: "2", B: "3" })` → `{ env: { PATH: "/bin", A: "2", B: "3" }, conflicts: ["A"] }`
- `buildEnv({ A: "1", B: undefined }, { A: "2", B: "3" }, { preserve: true })` → `{ env: { A: "1", B: "3" }, conflicts: ["A"] }`

## 9. `formatList(vars: Record<string, string>, reveal: boolean): string`

Formats the output of `list`: one line per variable, names sorted. Each line is the name padded with spaces to the length of the longest name, then two spaces, then the shown value. Lines are joined with `\n`, with no trailing newline. An empty object gives `""`.

The shown value is:

- `(empty)` for an empty value, in either mode;
- if `reveal` is true, the value with each newline written as the two characters `\n` and each carriage return as `\r` (nothing else changed);
- otherwise `****` followed by the last 4 characters if the value has at least 12 characters, else just `****`. Characters here are Unicode code points.

Examples:

- `formatList({ TOKEN: "sk_live_12345678", DB: "pw" }, false)` → `"DB     ****\nTOKEN  ****5678"`
- `formatList({ B: "x\ny", AA: "" }, true)` → `"AA  (empty)\nB   x\\ny"`
