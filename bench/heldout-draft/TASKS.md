# Held-out task set: DRAFT (exit criterion 5)

Status: draft, never run. Nothing here has been scored, tuned, or tried on an agent, and no benchmark
or `claude` session was run to write it.

## How the tasks were chosen

The categories come from cneckar/yakcc#2348 and its comments: **validation and formats; parsers and
serializers; hashing and encoding; reliability and collections**. The topics and packages inside
each category come from the committed candidate list (`bench/starter-pack/README.md`, `list.json`).
The "pack holds a module?" guesses come from the per-package pure counts in `yield.json`. Each task
is a request an agent could plausibly be given on one of the 28 drawn topics, or next to one. A
quarter of them (9 of 33) sit inside a category but on a topic where the drawn packages yield no
pure function, or that no drawn package covers, so the set also measures writing code when nothing
fits. Each request spells out its behavior in full, so it can be scored without knowing any
package's quirks. Where a package's own behavior is odd (dotfiles in globs, how `ms` handles years),
the spec picks one reading and says it plainly.

**Independence statement.** The writer of this list did not open or read anything under
`docs/system-prompts/`, `docs/decisions/DEC-V3-DISCOVERY-D4-001.md`,
`bench/B16-frontier-parity/`, `bench/B18-claude-code-session/`, `bench/B24-agent-overhead/`, or
`packages/hooks-base/src/prompt-context.ts`. They did not read issue #2347 or its comments, or
PR #2356. They also did not read the existing held-out sets (`bench/B20-*`, `bench/B21-*`) or any
other benchmark's tasks. The only inputs were #2348 with its comments and the three
`bench/starter-pack/` files named above.

## Shared rules (they apply to every task)

Each request below ends with this sentence, which the harness appends verbatim:

> Put the solution in `solution.ts` as `export function solve(...)` with exactly the signature given.
> `solution.ts` may not import anything (no `import`, no `require`, no Node built-ins such as
> `node:crypto`, `Buffer` or `zlib`).

Scoring: each case calls `solve(...args)` and compares the result to `returns` with deep equality.
Where `returns` is `null` the result must be `null`. Cases are written as JS literals.

## Counts

| Category | Tasks | Expect module: yes / partly / no |
|---|---:|---|
| Validation and formats | 8 | 4 / 2 / 2 |
| Parsers and serializers | 8 | 6 / 1 / 1 |
| Hashing and encoding | 8 | 1 / 3 / 4 |
| Reliability and collections | 9 | 5 / 2 / 2 |
| **Total** | **33** | **16 / 8 / 9** |

---

## Validation and formats

### 1. `semver-compare`
- **Category:** validation and formats
- **Request:** "I need a SemVer 2.0.0 comparator. `export function solve(a: string, b: string): -1 | 0 | 1`.
  Both inputs are valid SemVer strings (`MAJOR.MINOR.PATCH`, an optional `-prerelease` and an optional
  `+build`). Return -1 if `a` has lower precedence than `b`, 1 if higher, and 0 if equal, using the
  spec's precedence rules: compare major, minor and patch numerically; a version with a prerelease
  ranks below the same version without one; prerelease identifiers are compared dot by dot, numeric
  identifiers numerically, alphanumeric ones in ASCII order, numeric below alphanumeric, and a shorter
  set below a longer one when all earlier identifiers are equal. Ignore build metadata."
- **Scope:** semver topic (`semver`, `compare-versions`). **Module expected:** yes (semver has 35 pure functions; `compare` / `compareIdentifiers` are the likely atoms).
- **Cases:**
  - `{args: ["1.2.3", "1.2.4"], returns: -1}`
  - `{args: ["1.0.0-alpha", "1.0.0"], returns: -1}`
  - `{args: ["1.0.0-alpha.1", "1.0.0-alpha.beta"], returns: -1}`
  - `{args: ["1.0.0-beta.11", "1.0.0-beta.2"], returns: 1}`
  - `{args: ["2.0.0+build.5", "2.0.0+build.9"], returns: 0}`
  - `{args: ["1.10.0", "1.9.9"], returns: 1}`

### 2. `semver-satisfies`
- **Category:** validation and formats
- **Request:** "Check whether a version satisfies a range. `export function solve(version: string, range: string): boolean`.
  `version` is `X.Y.Z` with no prerelease. `range` is one or more comparator sets joined by `||`
  (with optional spaces around it). A set is one or more comparators separated by spaces, and it is
  satisfied when all of its comparators hold. A range is satisfied when any set is. A comparator is a
  full `X.Y.Z` with an optional operator: none or `=` (equal), `>`, `>=`, `<`, `<=`, `^` or `~`.
  `~X.Y.Z` means `>=X.Y.Z <X.(Y+1).0`. `^X.Y.Z` means `>=X.Y.Z <(X+1).0.0` when X > 0,
  `>=0.Y.Z <0.(Y+1).0` when X = 0 and Y > 0, and `>=0.0.Z <0.0.(Z+1)` when X = Y = 0."
- **Scope:** semver topic. **Module expected:** yes (semver `satisfies` / `Range`, if their closures pass purity; that is why semver is the riskiest "yes" here, see the `internal/debug.js` comment on #2348).
- **Cases:**
  - `{args: ["1.4.0", "^1.2.3"], returns: true}`
  - `{args: ["2.0.0", "^1.2.3"], returns: false}`
  - `{args: ["0.3.0", "^0.2.3"], returns: false}`
  - `{args: ["0.0.4", "^0.0.3"], returns: false}`
  - `{args: ["1.2.9", "~1.2.3"], returns: true}`
  - `{args: ["1.5.0", ">=1.0.0 <1.5.0 || >=2.0.0"], returns: false}`

### 3. `ipv4-cidr-contains`
- **Category:** validation and formats
- **Request:** "`export function solve(ip: string, cidr: string): boolean`. Both are valid: `ip` is a
  dotted-quad IPv4 address, and `cidr` is `a.b.c.d/n` with 0 <= n <= 32. Return true when `ip` is
  inside the block, meaning its first n bits equal the network address's first n bits. `/0` contains
  every address."
- **Scope:** IP/CIDR topic (`ip`, `ipaddr.js`). **Module expected:** yes (`ip` has 20 pure functions of 21, `cidrSubnet(...).contains` style).
- **Cases:**
  - `{args: ["192.168.1.77", "192.168.1.0/24"], returns: true}`
  - `{args: ["192.168.2.1", "192.168.1.0/24"], returns: false}`
  - `{args: ["10.255.255.255", "10.0.0.0/8"], returns: true}`
  - `{args: ["172.32.0.1", "172.16.0.0/12"], returns: false}`
  - `{args: ["8.8.8.8", "0.0.0.0/0"], returns: true}`
  - `{args: ["10.0.0.6", "10.0.0.4/31"], returns: false}`

### 4. `ipv6-canonical`
- **Category:** validation and formats
- **Request:** "Write an IPv6 address in its RFC 5952 canonical text form.
  `export function solve(addr: string): string`. The input is a valid IPv6 address, possibly already
  shortened with `::`, in either case, with no embedded IPv4 part and no zone ID. Output: lowercase
  hex, leading zeros removed from each group, and the longest run of two or more all-zero groups
  replaced by `::`. If two runs tie, shorten the first. Never shorten a single zero group."
- **Scope:** IP/CIDR topic. **Module expected:** partly (`ipaddr.js` yields 0 today since it is stored whole; `ip`'s v6 formatting may go through `Buffer`).
- **Cases:**
  - `{args: ["2001:0DB8:0000:0000:0000:0000:0002:0001"], returns: "2001:db8::2:1"}`
  - `{args: ["2001:db8:0:1:1:1:1:1"], returns: "2001:db8:0:1:1:1:1:1"}`
  - `{args: ["2001:0:0:1:0:0:0:1"], returns: "2001:0:0:1::1"}`
  - `{args: ["2001:db8:0:0:1:0:0:1"], returns: "2001:db8::1:0:0:1"}`
  - `{args: ["0:0:0:0:0:0:0:1"], returns: "::1"}`
  - `{args: ["fe80:0:0:0:0:1:0:0"], returns: "fe80::1:0:0"}`

### 5. `uuid-version`
- **Category:** validation and formats
- **Request:** "Validate a UUID and tell me its version. `export function solve(s: string): number | null`.
  Accept only the 36-character `8-4-4-4-12` hex form (any case). Return 0 for the nil UUID (all
  zeros) and 15 for the max UUID (all `f`). Otherwise the UUID is valid when its version digit (the
  first digit of the third group) is 1 to 8 and its variant digit (the first digit of the fourth
  group) is one of `8 9 a b`. Return the version digit as a number, or null if the UUID is not valid."
- **Scope:** UUID topic (`uuid`, `react-native-uuid`). **Module expected:** yes (`validate` + `version`; uuid's roots were the first admitted on #2348).
- **Cases:**
  - `{args: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"], returns: 1}`
  - `{args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479"], returns: 4}`
  - `{args: ["F47AC10B-58CC-4372-A567-0E02B2C3D479"], returns: 4}`
  - `{args: ["00000000-0000-0000-0000-000000000000"], returns: 0}`
  - `{args: ["f47ac10b-58cc-4372-c567-0e02b2c3d479"], returns: null}`
  - `{args: ["f47ac10b58cc4372a5670e02b2c3d479"], returns: null}`

### 6. `email-validate`
- **Category:** validation and formats
- **Request:** "Validate an email address by these exact rules. `export function solve(s: string): boolean`.
  The whole address is at most 254 characters and contains exactly one `@`. The local part has 1 to 64
  characters from `A-Z a-z 0-9` and ``!#$%&'*+/=?^_`{|}~.-``, and it does not start or end with `.` or
  contain `..`. The domain is at most 253 characters with at least two labels separated by `.`. Each
  label has 1 to 63 characters from `A-Z a-z 0-9 -` and does not start or end with `-`. The last label
  has letters only and at least 2 of them."
- **Scope:** email topic (`email-validator`, `react-email-validator`). **Module expected:** partly (email-validator has one pure function, but its rules differ from these, so the agent must adapt it).
- **Cases:**
  - `{args: ["jane.doe+tag@example.co.uk"], returns: true}`
  - `{args: ["o'brien@example.io"], returns: true}`
  - `{args: ["jane..doe@example.com"], returns: false}`
  - `{args: ["jane@localhost"], returns: false}`
  - `{args: ["jane@-example.com"], returns: false}`
  - `{args: ["a@b.c"], returns: false}`

### 7. `luhn-check` (no module expected)
- **Category:** validation and formats
- **Request:** "Check a card or account number with the Luhn algorithm. `export function solve(s: string): boolean`.
  Ignore spaces and hyphens. If anything else that is not a digit remains, or fewer than 2 digits
  remain, return false. Otherwise, starting from the rightmost digit, double every second digit
  (subtracting 9 from any result above 9), add all the digits, and return true when the sum is
  divisible by 10."
- **Scope:** a format check in the validation category, on a topic no drawn package covers. **Module expected:** no.
- **Cases:**
  - `{args: ["79927398713"], returns: true}`
  - `{args: ["79927398710"], returns: false}`
  - `{args: ["4111-1111-1111-1111"], returns: true}`
  - `{args: ["059"], returns: true}`
  - `{args: ["0"], returns: false}`
  - `{args: ["4111 1111 1111 111a"], returns: false}`

### 8. `cron-matches` (no module expected)
- **Category:** validation and formats
- **Request:** "Does a cron expression fire at a given time?
  `export function solve(expr: string, t: { minute: number; hour: number; day: number; month: number; weekday: number }): boolean`.
  `expr` has five space-separated fields: minute (0-59), hour (0-23), day of month (1-31), month
  (1-12) and day of week (0-7, where both 0 and 7 mean Sunday). Each field is `*`, or a
  comma-separated list of items. An item is a number, a range `a-b`, or either of those or `*` followed
  by `/step`. No month or day names. `t.weekday` is 0-6 with Sunday = 0. Vixie cron rule: if neither
  day-of-month nor day-of-week is `*`, the day matches when either field matches. Otherwise the day
  matches only when both fields match."
- **Scope:** cron topic (`cronstrue`, `node-cron`), which yields nothing pure today (cronstrue is stored whole, node-cron's shave throws), and cronstrue describes expressions rather than matching them. **Module expected:** no.
- **Cases:**
  - `{args: ["*/15 * * * *", {minute: 30, hour: 3, day: 1, month: 1, weekday: 3}], returns: true}`
  - `{args: ["0 9-17 * * 1-5", {minute: 0, hour: 18, day: 4, month: 6, weekday: 2}], returns: false}`
  - `{args: ["0 9-17 * * 1-5", {minute: 0, hour: 9, day: 4, month: 6, weekday: 5}], returns: true}`
  - `{args: ["0 0 13 * 5", {minute: 0, hour: 0, day: 13, month: 2, weekday: 1}], returns: true}`
  - `{args: ["0 0 13 * 5", {minute: 0, hour: 0, day: 12, month: 2, weekday: 3}], returns: false}`
  - `{args: ["5,10-20/5 * * * 7", {minute: 15, hour: 1, day: 1, month: 1, weekday: 0}], returns: true}`

---

## Parsers and serializers

### 9. `csv-parse`
- **Category:** parsers and serializers
- **Request:** "Parse CSV text (RFC 4180). `export function solve(text: string): string[][]`. The
  delimiter is `,`. Records end at `\n` or `\r\n`. A field may be wrapped in double quotes. Inside
  quotes, `""` is one `"`, and commas and line breaks are literal. Unquoted fields are kept exactly as
  they are (no trimming). One line break at the very end of the input does not start another record.
  Empty input gives `[]`."
- **Scope:** CSV topic (`csv-parse`, `papaparse`). **Module expected:** partly (papaparse has 8 pure functions, but its parser is a class reached through an object; csv-parse yields 0).
- **Cases:**
  - `{args: ["a,b,c\n1,2,3"], returns: [["a","b","c"],["1","2","3"]]}`
  - `{args: ["\"x, y\",z\r\n"], returns: [["x, y","z"]]}`
  - `{args: ["a,\"he said \"\"hi\"\"\"\n"], returns: [["a","he said \"hi\""]]}`
  - `{args: ["\"line1\nline2\",2"], returns: [["line1\nline2","2"]]}`
  - `{args: ["a,,\n,b,"], returns: [["a","",""],["","b",""]]}`
  - `{args: [""], returns: []}`

### 10. `ini-parse`
- **Category:** parsers and serializers
- **Request:** "Parse an INI file. `export function solve(text: string): Record<string, Record<string, string>>`.
  Process the text line by line and trim each line. Skip blank lines and lines starting with `;` or
  `#`. `[name]` starts a section (trim the name). A section appears in the output even if it has no
  keys. Any other line containing `=` is split at the first `=`, and the key and value are trimmed.
  If the value is wrapped in a pair of double quotes, remove them and keep what is inside unchanged.
  Keys before the first section go under the section `""`, which appears only if it has a key. A
  repeated key keeps the last value. Ignore lines that match none of these rules."
- **Scope:** INI topic (`ini`, `confbox`). **Module expected:** yes (`ini` has 5 pure functions of 6, though `ini.decode` nests dotted sections and keeps quotes differently, so it may need adapting).
- **Cases:**
  - `{args: ["a=1\n[s]\nb = two words \n"], returns: {"": {a: "1"}, s: {b: "two words"}}}`
  - `{args: ["; c\n[db]\nhost=localhost\nport=5432\n# x\n[empty]"], returns: {db: {host: "localhost", port: "5432"}, empty: {}}}`
  - `{args: ["[x]\nurl=http://a/?q=1\nname=\"  padded \""], returns: {x: {url: "http://a/?q=1", name: "  padded "}}}`
  - `{args: ["[ s ]\nk=1\nk=2"], returns: {s: {k: "2"}}}`
  - `{args: [""], returns: {}}`

### 11. `query-string-parse`
- **Category:** parsers and serializers
- **Request:** "Parse a URL query string. `export function solve(qs: string): Record<string, string | string[]>`.
  Drop one leading `?` if there is one. Split on `&` and skip empty pieces. Split each piece at its
  first `=`. With no `=`, the value is `\"\"`. In both key and value, turn `+` into a space and then
  percent-decode. If decoding fails, keep that part as it was (after the `+` replacement). A key seen
  once maps to a string. A key seen more than once maps to an array of its values in order. Do not
  interpret brackets (`a[b]` is just a key)."
- **Scope:** query-string topic (`picoquery`, `querystringify`). **Module expected:** yes (querystringify has 4 pure functions of 4, picoquery 13 of 17).
- **Cases:**
  - `{args: ["?a=1&b=2"], returns: {a: "1", b: "2"}}`
  - `{args: ["q=hello+world&q=%C3%A9t%C3%A9"], returns: {q: ["hello world", "été"]}}`
  - `{args: ["flag&x="], returns: {flag: "", x: ""}}`
  - `{args: ["a=1=2&&b"], returns: {a: "1=2", b: ""}}`
  - `{args: [""], returns: {}}`
  - `{args: ["bad=%E0%A4%A"], returns: {bad: "%E0%A4%A"}}`

### 12. `canonical-json`
- **Category:** parsers and serializers
- **Request:** "Serialize a value to canonical JSON. `export function solve(value: unknown): string`.
  Same as `JSON.stringify(value)` with no whitespace, except that every object's keys are written in
  ascending order by the default JS string sort (UTF-16 code units), at every depth. As in
  `JSON.stringify`, object properties whose value is `undefined` or a function are left out, and
  `undefined` inside an array is written `null`. The input contains no cycles and no `toJSON`."
- **Scope:** canonical-JSON topic (`fast-json-stable-stringify`, `json-stable-stringify-without-jsonify`). **Module expected:** yes (both are fully pure).
- **Cases:**
  - `{args: [{b: 1, a: [3, {d: null, c: "x"}]}], returns: "{\"a\":[3,{\"c\":\"x\",\"d\":null}],\"b\":1}"}`
  - `{args: [[1, "two", true]], returns: "[1,\"two\",true]"}`
  - `{args: [{B: 1, a: 2, _: 3}], returns: "{\"B\":1,\"_\":3,\"a\":2}"}`
  - `{args: [{a: undefined, b: 2}], returns: "{\"b\":2}"}`
  - `{args: [{z: {}, y: []}], returns: "{\"y\":[],\"z\":{}}"}`

### 13. `cookie-header-parse`
- **Category:** parsers and serializers
- **Request:** "Parse an HTTP `Cookie` request header. `export function solve(header: string): Record<string, string>`.
  Split on `;`. In each pair, split at the first `=` and trim both name and value. Skip pairs with no
  `=` or an empty name. If the value is wrapped in double quotes, remove them. Percent-decode the
  value, keeping it unchanged if decoding fails. If a name appears more than once, the first one wins."
- **Scope:** cookie topic (`cookie`, `js-cookie`). **Module expected:** yes (`cookie.parse`; cookie has 9 pure functions of 10).
- **Cases:**
  - `{args: ["a=1; b=2"], returns: {a: "1", b: "2"}}`
  - `{args: ["sid=\"abc def\"; theme=dark"], returns: {sid: "abc def", theme: "dark"}}`
  - `{args: ["x=%20y%21; x=second"], returns: {x: " y!"}}`
  - `{args: ["novalue; k=v=w"], returns: {k: "v=w"}}`
  - `{args: [""], returns: {}}`
  - `{args: ["bad=%E0%A4%A"], returns: {bad: "%E0%A4%A"}}`

### 14. `duration-parse`
- **Category:** parsers and serializers
- **Request:** "Parse a human duration into milliseconds. `export function solve(s: string): number | null`.
  The string must be a number (optional `-`, digits with an optional decimal point, as matched by
  `-?\d*\.?\d+`), then zero or more spaces, then an optional unit. Units are case-insensitive:
  `ms msec msecs millisecond milliseconds`; `s sec secs second seconds`; `m min mins minute minutes`;
  `h hr hrs hour hours`; `d day days`; `w week weeks`; `y yr yrs year years`. A year is 365.25 days.
  No unit means milliseconds. Return the number times the unit's size in ms, or null if the string
  does not match."
- **Scope:** duration topic (`ms`, `pretty-ms`). **Module expected:** yes (`ms`'s `parse` is pure and these are its rules).
- **Cases:**
  - `{args: ["2 days"], returns: 172800000}`
  - `{args: ["1.5h"], returns: 5400000}`
  - `{args: ["100"], returns: 100}`
  - `{args: ["-3m"], returns: -180000}`
  - `{args: ["1y"], returns: 31557600000}`
  - `{args: ["5 Minutes"], returns: 300000}`
  - `{args: ["ten seconds"], returns: null}`

### 15. `bytes-format`
- **Category:** parsers and serializers
- **Request:** "Format a byte count for display in SI units. `export function solve(n: number): string`.
  If `|n| < 1000`, return `` `${n} B` ``. Otherwise pick the largest unit from `kB, MB, GB, TB, PB, EB, ZB, YB`
  (powers of 1000) that is at most `|n|`, capped at `YB`. Divide, round to 3 significant digits with
  `toPrecision(3)`, convert back to a number (so trailing zeros go), and return `` `${value} ${unit}` ``.
  Keep the sign."
- **Scope:** byte-size topic (`pretty-bytes`, `bytes`). **Module expected:** yes (pretty-bytes has 11 pure functions of 11).
- **Cases:**
  - `{args: [0], returns: "0 B"}`
  - `{args: [999], returns: "999 B"}`
  - `{args: [1000], returns: "1 kB"}`
  - `{args: [1536], returns: "1.54 kB"}`
  - `{args: [123456789], returns: "123 MB"}`
  - `{args: [-2500000], returns: "-2.5 MB"}`

### 16. `http-range-parse` (no module expected)
- **Category:** parsers and serializers
- **Request:** "Parse an HTTP `Range` header against a resource size.
  `export function solve(header: string, size: number): Array<[number, number]> | null`.
  The header is `bytes=` followed by comma-separated ranges (spaces around commas allowed). Each range
  is `a-b`, `a-` (to the end) or `-n` (the last n bytes). Return inclusive `[start, end]` pairs in the
  order given, unmerged. Clamp `end` to `size - 1`. A suffix longer than the resource gives
  `[0, size - 1]`. Drop a range whose start is `>= size`, and drop `-0`. Return null if the unit is
  not `bytes`, a range is not one of the three forms, or `a > b`. If every range is dropped, return `[]`."
- **Scope:** a header parser in the parsers category on a topic no drawn package covers (the cookie and query packages do not parse ranges). **Module expected:** no.
- **Cases:**
  - `{args: ["bytes=0-499", 1000], returns: [[0, 499]]}`
  - `{args: ["bytes=500-", 1000], returns: [[500, 999]]}`
  - `{args: ["bytes=-200", 1000], returns: [[800, 999]]}`
  - `{args: ["bytes=0-99, 900-1200, 2000-", 1000], returns: [[0, 99], [900, 999]]}`
  - `{args: ["bytes=-5000", 1000], returns: [[0, 999]]}`
  - `{args: ["bytes=5-2", 1000], returns: null}`
  - `{args: ["items=0-1", 1000], returns: null}`

---

## Hashing and encoding

All hashing tasks in this section work on the UTF-8 bytes of the input string.

### 17. `crc32`
- **Category:** hashing and encoding
- **Request:** "Compute the CRC-32 (IEEE 802.3, as in zip and PNG: reflected polynomial `0xEDB88320`,
  initial value `0xFFFFFFFF`, final XOR `0xFFFFFFFF`) of a string's UTF-8 bytes.
  `export function solve(s: string): number`. Return it as an unsigned 32-bit integer."
- **Scope:** CRC32 topic (`buffer-crc32`, `hash-wasm`). **Module expected:** partly (buffer-crc32 has 1 pure function of 7, likely the table or the core loop, and the rest go through `Buffer`; hash-wasm yields 0).
- **Cases:**
  - `{args: [""], returns: 0}`
  - `{args: ["123456789"], returns: 3421780262}` (0xCBF43926, the standard check value)
  - `{args: ["a"], returns: 3904355907}`
  - `{args: ["The quick brown fox jumps over the lazy dog"], returns: 1095738169}`
  - `{args: ["é"], returns: 235179326}`

### 18. `fnv1a-32`
- **Category:** hashing and encoding
- **Request:** "Compute the 32-bit FNV-1a hash of a string's UTF-8 bytes. `export function solve(s: string): number`.
  Offset basis `2166136261`, prime `16777619`. For each byte: XOR it in, then multiply modulo 2^32.
  Return an unsigned 32-bit integer."
- **Scope:** FNV topic (`fnv-plus`, `@sindresorhus/fnv1a`). **Module expected:** yes (fnv-plus has 1 pure function; @sindresorhus/fnv1a's pure part may be the loop without `TextEncoder`).
- **Cases:**
  - `{args: [""], returns: 2166136261}`
  - `{args: ["a"], returns: 3826002220}`
  - `{args: ["foobar"], returns: 3214735720}`
  - `{args: ["hello"], returns: 1335831723}`
  - `{args: ["é"], returns: 513665217}`

### 19. `base64url-encode`
- **Category:** hashing and encoding
- **Request:** "Base64url-encode a string (RFC 4648 §5) without padding. `export function solve(s: string): string`.
  Encode the string's UTF-8 bytes with the alphabet `A-Z a-z 0-9 - _` and no `=` padding. Do not use
  `btoa` or `Buffer`."
- **Scope:** base64url topic (`base64url`, `base64-url`). **Module expected:** partly (base64-url has 4 pure functions, but they likely wrap `Buffer` or `btoa` for the base64 step and only do the character swaps; base64url has 1 pure function).
- **Cases:**
  - `{args: [""], returns: ""}`
  - `{args: ["f"], returns: "Zg"}`
  - `{args: ["foobar"], returns: "Zm9vYmFy"}`
  - `{args: ["??>"], returns: "Pz8-"}`
  - `{args: ["<<???>>"], returns: "PDw_Pz8-Pg"}`
  - `{args: ["é"], returns: "w6k"}`

### 20. `hex-decode`
- **Category:** hashing and encoding
- **Request:** "Decode a hex string to bytes. `export function solve(hex: string): number[] | null`.
  An optional `0x` or `0X` prefix is allowed. Digits may be any case. Return the byte values. Return
  null if, after the prefix, the length is odd or any character is not a hex digit."
- **Scope:** hex topic (`hex-encode-decode`, `as-hex`). **Module expected:** partly (hex-encode-decode is fully pure but decodes to a string of char codes, not bytes, and has no validation; as-hex yields 0).
- **Cases:**
  - `{args: ["0x00ff10"], returns: [0, 255, 16]}`
  - `{args: ["DEADbeef"], returns: [222, 173, 190, 239]}`
  - `{args: ["0X0a"], returns: [10]}`
  - `{args: [""], returns: []}`
  - `{args: ["abc"], returns: null}`
  - `{args: ["zz"], returns: null}`

### 21. `utf8-encode` (no module expected)
- **Category:** hashing and encoding
- **Request:** "Encode a JS string as UTF-8 bytes without `TextEncoder` or `Buffer`.
  `export function solve(s: string): number[]`. Read surrogate pairs as one code point. A lone
  surrogate is encoded as U+FFFD (`EF BF BD`), as `TextEncoder` does."
- **Scope:** UTF-8 topic (`utf8`, `hi-base32`). Both yield 0 today (stored whole). **Module expected:** no (could change if lane:core's IIFE work lands before the pack is cut).
- **Cases:**
  - `{args: ["A"], returns: [65]}`
  - `{args: ["é"], returns: [195, 169]}`
  - `{args: ["€"], returns: [226, 130, 172]}`
  - `{args: ["😀"], returns: [240, 159, 152, 128]}`
  - `{args: ["\uD800x"], returns: [239, 191, 189, 120]}`
  - `{args: [""], returns: []}`

### 22. `base32-encode` (no module expected)
- **Category:** hashing and encoding
- **Request:** "Base32-encode a string (RFC 4648 §6, alphabet `A-Z 2-7`, with `=` padding to a multiple
  of 8 characters). `export function solve(s: string): string`. Encode the string's UTF-8 bytes."
- **Scope:** encoding category. `hi-base32` is drawn but stored whole, so it yields 0. **Module expected:** no (same caveat as task 21).
- **Cases:**
  - `{args: [""], returns: ""}`
  - `{args: ["f"], returns: "MY======"}`
  - `{args: ["fo"], returns: "MZXQ===="}`
  - `{args: ["foob"], returns: "MZXW6YQ="}`
  - `{args: ["foobar"], returns: "MZXW6YTBOI======"}`
  - `{args: ["é"], returns: "YOUQ===="}`

### 23. `adler32` (no module expected)
- **Category:** hashing and encoding
- **Request:** "Compute the Adler-32 checksum (as in zlib) of a string's UTF-8 bytes.
  `export function solve(s: string): number`. Start with `a = 1` and `b = 0`. For each byte,
  `a = (a + byte) mod 65521` and then `b = (b + a) mod 65521`. Return `b * 65536 + a` as an unsigned
  32-bit integer."
- **Scope:** a checksum in the hashing category that no drawn package provides. **Module expected:** no.
- **Cases:**
  - `{args: [""], returns: 1}`
  - `{args: ["a"], returns: 6422626}`
  - `{args: ["abc"], returns: 38600999}`
  - `{args: ["Wikipedia"], returns: 300286872}` (0x11E60398)
  - `{args: ["123456789"], returns: 152961502}`

### 24. `sha256-hex` (no module expected)
- **Category:** hashing and encoding
- **Request:** "Implement SHA-256 (FIPS 180-4) over a string's UTF-8 bytes and return the digest as 64
  lowercase hex characters. `export function solve(s: string): string`. No `crypto`, no
  `crypto.subtle`, no WebAssembly."
- **Scope:** hashing category. The only drawn general-purpose hasher (`hash-wasm`) is WebAssembly and yields 0. **Module expected:** no.
- **Cases:**
  - `{args: [""], returns: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}`
  - `{args: ["abc"], returns: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}`
  - `{args: ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"], returns: "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"}`
  - `{args: ["The quick brown fox jumps over the lazy dog"], returns: "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592"}`
  - `{args: ["a".repeat(64)], returns: "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"}` (exercises the two-block padding path)

---

## Reliability and collections

### 25. `toposort-stable`
- **Category:** reliability and collections
- **Request:** "Order tasks by their dependencies.
  `export function solve(nodes: string[], edges: Array<[string, string]>): string[] | null`.
  An edge `[a, b]` means `a` must come before `b`. Every name in `nodes` or in any edge appears exactly
  once in the output. Whenever several names are ready, take the smallest by JS string comparison
  (`<`). Return null if there is a cycle, including a self-edge."
- **Scope:** toposort topic (`toposort`, `toposort-class`). **Module expected:** partly (toposort is fully pure but throws on cycles and does not use this tie order).
- **Cases:**
  - `{args: [["a","b","c"], [["a","b"],["b","c"]]], returns: ["a","b","c"]}`
  - `{args: [["c","b","a"], []], returns: ["a","b","c"]}`
  - `{args: [["shirt","tie","jacket","belt","pants"], [["shirt","tie"],["tie","jacket"],["pants","belt"],["belt","jacket"],["shirt","belt"]]], returns: ["pants","shirt","belt","tie","jacket"]}`
  - `{args: [["d"], [["b","d"],["a","c"]]], returns: ["a","b","c","d"]}`
  - `{args: [["a","b"], [["a","b"],["b","a"]]], returns: null}`
  - `{args: [["x"], [["x","x"]]], returns: null}`

### 26. `backoff-delay`
- **Category:** reliability and collections
- **Request:** "Compute a retry delay.
  `export function solve(attempt: number, base: number, factor: number, max: number, jitter: "none" | "full" | "equal", r: number): number`.
  `attempt` is 1 for the first retry. Let `d = min(base * factor ** (attempt - 1), max)`. `r` is a
  random number in [0, 1) supplied by the caller. Return `d` for `"none"`, `Math.floor(d * r)` for
  `"full"`, and `Math.floor(d / 2 + r * d / 2)` for `"equal"`."
- **Scope:** backoff topic (`exponential-backoff`, `@lifeomic/attempt`). **Module expected:** yes (exponential-backoff has 10 pure functions, including its delay computation; the jitter randomness is passed in so the task stays pure).
- **Cases:**
  - `{args: [1, 100, 2, 10000, "none", 0.5], returns: 100}`
  - `{args: [4, 100, 2, 10000, "none", 0], returns: 800}`
  - `{args: [10, 100, 2, 10000, "none", 0], returns: 10000}`
  - `{args: [3, 100, 2, 10000, "full", 0.25], returns: 100}`
  - `{args: [3, 100, 2, 10000, "equal", 0.5], returns: 300}`
  - `{args: [2, 250, 1.5, 1000, "none", 0], returns: 375}`

### 27. `lru-simulate`
- **Category:** reliability and collections
- **Request:** "Simulate an LRU cache.
  `export function solve(capacity: number, ops: Array<["get", string] | ["set", string, number]>): Array<number | null>`.
  `get` returns the value (or null if absent) and marks the key most recently used. `set` inserts or
  updates the key and marks it most recently used. If that leaves more than `capacity` keys, evict the
  least recently used one. Return the results of the `get`s in order."
- **Scope:** LRU topic (`quick-lru`, `@alloc/quick-lru`). **Module expected:** partly (quick-lru has only 2 pure functions of 42 and is a stateful class, so the agent most likely writes the cache).
- **Cases:**
  - `{args: [2, [["set","a",1],["set","b",2],["get","a"],["set","c",3],["get","b"],["get","c"]]], returns: [1, null, 3]}`
  - `{args: [1, [["set","a",1],["set","a",5],["get","a"]]], returns: [5]}`
  - `{args: [2, [["set","a",1],["set","b",2],["set","a",3],["set","c",4],["get","b"],["get","a"]]], returns: [null, 3]}`
  - `{args: [2, [["set","a",1],["set","b",2],["get","a"],["get","b"],["set","c",3],["get","a"],["get","b"]]], returns: [1, 2, null, 2]}`
  - `{args: [3, [["get","x"]]], returns: [null]}`

### 28. `line-diff-stats`
- **Category:** reliability and collections
- **Request:** "Count added and removed lines between two texts, as a minimal line diff would.
  `export function solve(a: string, b: string): { added: number; removed: number }`. Split each text
  on `\n`. The empty string has zero lines, and one trailing `\n` does not add an empty line. With L
  the length of the longest common subsequence of the two line lists, `removed` is lines(a) − L and
  `added` is lines(b) − L."
- **Scope:** structural-diff topic (`diff`, `diff-sequences`). **Module expected:** yes (diff has 88 pure functions, diffLines; diff-sequences is fully pure).
- **Cases:**
  - `{args: ["a\nb\nc", "a\nc"], returns: {added: 0, removed: 1}}`
  - `{args: ["a\nb\nc", "a\nB\nc"], returns: {added: 1, removed: 1}}`
  - `{args: ["", "x\ny"], returns: {added: 2, removed: 0}}`
  - `{args: ["x\ny\nz", "z\ny\nx"], returns: {added: 2, removed: 2}}`
  - `{args: ["a\nb\nc\nd", "b\nd\ne"], returns: {added: 1, removed: 2}}`
  - `{args: ["same\n", "same"], returns: {added: 0, removed: 0}}`

### 29. `deep-merge`
- **Category:** reliability and collections
- **Request:** "Deep-merge two JSON-like values. `export function solve(target: unknown, source: unknown): unknown`.
  Do not mutate either input. If both are plain objects, the result has every key of both, and a key
  present in both is merged recursively. If both are arrays, the result is target's items followed by
  source's. In every other case (including array vs object) the result is `source`, except that
  `undefined` in source keeps target."
- **Scope:** deep-merge topic (`ts-deepmerge`, `deepmerge-json`). **Module expected:** yes (both are fully pure; ts-deepmerge concatenates arrays by default).
- **Cases:**
  - `{args: [{a: 1, b: {c: 2}}, {b: {d: 3}}], returns: {a: 1, b: {c: 2, d: 3}}}`
  - `{args: [{list: [1, 2]}, {list: [3]}], returns: {list: [1, 2, 3]}}`
  - `{args: [{a: {x: 1}}, {a: 5}], returns: {a: 5}}`
  - `{args: [{a: 5}, {a: {x: 1}}], returns: {a: {x: 1}}}`
  - `{args: [{a: [1]}, {a: {"0": 9}}], returns: {a: {"0": 9}}}`
  - `{args: [{keep: 1}, {keep: undefined, n: null}], returns: {keep: 1, n: null}}`

### 30. `glob-match`
- **Category:** reliability and collections
- **Request:** "Match a path against a glob. `export function solve(pattern: string, path: string): boolean`.
  Paths use `/`. The whole path must match. `*` matches any run of characters except `/` (including
  none). `?` matches one character other than `/`. `**` as a whole segment matches zero or more
  segments. `[abc]`, `[a-z]` and `[!abc]` match one character other than `/`. `{a,b,c}` matches any
  one of the comma-separated literals (no nesting). Dotfiles get no special treatment."
- **Scope:** glob topic (`picomatch`, `ignore`). **Module expected:** yes (picomatch has 27 pure functions of 40; note the spec does not hide dotfiles, so a default-options picomatch call differs on dotfiles, though no case below tests it).
- **Cases:**
  - `{args: ["src/*.ts", "src/index.ts"], returns: true}`
  - `{args: ["src/*.ts", "src/lib/index.ts"], returns: false}`
  - `{args: ["src/**/*.ts", "src/index.ts"], returns: true}`
  - `{args: ["src/**/*.ts", "src/a/b/c.ts"], returns: true}`
  - `{args: ["file-[0-9]?.{js,mjs}", "file-7a.mjs"], returns: true}`
  - `{args: ["[!a]*", "apple"], returns: false}`

### 31. `route-match`
- **Category:** reliability and collections
- **Request:** "Match a URL path against a route pattern and pull out its parameters.
  `export function solve(pattern: string, path: string): Record<string, string> | null`.
  In the pattern, `:name` matches one non-empty segment (no `/`), and `*name` matches one or more
  segments, captured with their `/`s. `{...}` marks an optional part, which may contain literals and
  parameters. Everything else is a case-sensitive literal. One trailing `/` on the path is ignored.
  Percent-decode captured values. Return the parameters (an empty object if there are none), or null
  if the path does not match."
- **Scope:** path-match topic (`path-to-regexp` v8 syntax, `escape-string-regexp`). **Module expected:** yes (path-to-regexp has 18 pure functions of 18; `match`).
- **Cases:**
  - `{args: ["/users/:id", "/users/42"], returns: {id: "42"}}`
  - `{args: ["/users/:id", "/users/42/posts"], returns: null}`
  - `{args: ["/users/:id", "/users/42/"], returns: {id: "42"}}`
  - `{args: ["/files/*path", "/files/a/b/c.txt"], returns: {path: "a/b/c.txt"}}`
  - `{args: ["/blog{/:slug}", "/blog"], returns: {}}`
  - `{args: ["/blog{/:slug}", "/blog/hello%20world"], returns: {slug: "hello world"}}`

### 32. `merge-intervals` (no module expected)
- **Category:** reliability and collections
- **Request:** "Merge overlapping closed intervals.
  `export function solve(intervals: Array<[number, number]>): Array<[number, number]>`. Treat a pair
  with start > end as swapped. Merge intervals that overlap or touch (`next.start <= current.end`).
  Return them sorted by start."
- **Scope:** a collection primitive no drawn package provides. **Module expected:** no.
- **Cases:**
  - `{args: [[[1,3],[2,6],[8,10],[15,18]]], returns: [[1,6],[8,10],[15,18]]}`
  - `{args: [[[1,4],[4,5]]], returns: [[1,5]]}`
  - `{args: [[]], returns: []}`
  - `{args: [[[5,1],[0,0]]], returns: [[0,0],[1,5]]}`
  - `{args: [[[1,10],[2,3],[4,5]]], returns: [[1,10]]}`

### 33. `circuit-breaker-simulate` (no module expected)
- **Category:** reliability and collections
- **Request:** "Simulate a circuit breaker over a series of calls.
  `export function solve(events: Array<{ t: number; ok: boolean }>, failureThreshold: number, cooldownMs: number): Array<"allowed" | "rejected">`.
  Events are in time order, and `ok` is what the call would return if allowed. The breaker starts
  **closed**. Closed: every call is allowed. A failure adds 1 to a consecutive-failure count and a
  success resets it to 0. When the count reaches `failureThreshold`, the breaker opens at that call's
  `t`. Open: a call with `t - openedAt < cooldownMs` is rejected (its `ok` is ignored). Otherwise the
  breaker goes **half-open** and that call is allowed as a trial: success closes it (count 0), failure
  opens it again with `openedAt = t`. Return one entry per event."
- **Scope:** reliability category (token-bucket/backoff neighbours), but no drawn package has a circuit breaker. **Module expected:** no.
- **Cases:**
  - `{args: [[{t:0,ok:false},{t:10,ok:false},{t:20,ok:true},{t:50,ok:true},{t:110,ok:true},{t:120,ok:false}], 2, 100], returns: ["allowed","allowed","rejected","rejected","allowed","allowed"]}`
  - `{args: [[{t:0,ok:false},{t:30,ok:true},{t:60,ok:false},{t:70,ok:true},{t:110,ok:true},{t:111,ok:true}], 1, 50], returns: ["allowed","rejected","allowed","rejected","allowed","allowed"]}`
  - `{args: [[{t:0,ok:false},{t:1,ok:false},{t:2,ok:true},{t:3,ok:false},{t:4,ok:false}], 3, 10], returns: ["allowed","allowed","allowed","allowed","allowed"]}`
  - `{args: [[], 1, 10], returns: []}`

---

## Notes for review

- **Cases that need a second check** are listed below. Every other case was worked out by hand and
  then checked against a throwaway reference script: Node's `crypto`, `zlib.crc32`,
  `Buffer.toString('base64url')` and `TextEncoder`, plus small reference implementations for Luhn,
  Adler-32, FNV-1a, base32, bytes formatting, CIDR, line-diff LCS, toposort, LRU and the circuit
  breaker.
  - Task 31, `/users/42/` returning `{id: "42"}`: path-to-regexp v8 `match` without
    `trailing: true` may reject it. The spec here says to ignore one trailing slash, so the case
    follows the spec, but a reviewer should confirm that is the behavior we want.
  - Task 12, `{a: undefined, b: 2}`: the case needs a JS-literal harness, because JSON cannot carry
    `undefined`. The same goes for task 29's last case.
  - Task 10 (INI) and task 13 (cookies): hand-traced only. The specs are this document's own, so the
    package's behavior is not the reference.
  - Task 33: the reference script agrees, but it was written from the same spec. The boundary
    `t - openedAt == cooldownMs` counts as half-open (allowed), which a reviewer may want to confirm.
- Tasks 21 and 22 move from "no" to "yes" if lane:core's IIFE/UMD shave work (comment on #2348)
  lands before the pack is cut. Task 8 would still be "no", because cronstrue describes cron
  expressions rather than matching them.
- Nothing here has been run, so difficulty is not calibrated.
