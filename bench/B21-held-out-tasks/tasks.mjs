// SPDX-License-Identifier: Apache-2.0
// B21 tasks: a second held-out set for the module-reuse benchmarks (#1854), in B14's format.
// Written after B19 writers v2 and v3 were fixed and never used to tune them. No task's `lib` is
// a module any B14 or B20 task uses. Each task:
//   id, spec        the only task text a model sees (exports `solve`)
//   lib             the corpus module that implements the hard part (hidden from the model; used
//                   to grade whether the reuse arm found it, and by B19's doesJob)
//   referenceGlue   a passing solution that reuses lib
//   referenceScratch  a passing standalone solution, for the small tasks only
//   cases / check   the held-out test: tagged-JSON cases ({args, returns} or {args, throws}).
//                   Never shown to any client.
// Expected values follow the published semantics (node-semver's README for range matching and
// minVersion; ISO 9362 and ISO 3166-1; RFC 9562 for version-3 UUIDs and the version field;
// IEEE EUI-48 / EUI-64 text forms; RFC 6901; RFC 3339 section 5.6; ISO 3297; Levenshtein
// distance) and were cross-checked against the corpus modules with verify.mjs. Each spec states
// the rules its cases test, and every rule it states holds for its target, so a correct
// from-scratch solution passes too. Five tasks (versions-in-range, mac-address-bits,
// json-pointer-write, uuid-version, close-words) need a little glue around the module call.

export const tasks = [
  {
    id: "versions-in-range",
    size: "large",
    lib: { file: "semver-7.8.0/functions/satisfies.js", name: "satisfies" },
    spec: "Write `export function solve(versions: string[], range: string): string[]` that returns the entries of `versions` (semantic versions, semver 2.0.0) that satisfy the version range `range` under npm's range rules, in their input order. Range syntax: comparators `<`, `<=`, `>`, `>=`, `=` (or none) joined by spaces must all hold, and alternatives are joined by `||`; `^1.2.3` means `>=1.2.3 <2.0.0` (the left-most non-zero part may not change); `~1.2.3` means `>=1.2.3 <1.3.0`; `1.x`, `1.2.*` and `*` are x-ranges; `a - b` is a hyphen range from `a` to `b` inclusive, where a partial upper bound like `1.9` means `<1.10.0`. A prerelease version (one with a `-` part) satisfies a range only if it is in range and some comparator of the same alternative has a prerelease on the same major.minor.patch, so `1.2.4-beta.1` does not satisfy `^1.2.3`, but `1.2.3-beta.1` satisfies `>=1.2.3-beta.0 <1.3.0`. An entry that is not a valid version is left out, and an invalid range matches nothing.",
    referenceGlue:
      "export function solve(versions: string[], range: string) { return versions.filter((v) => lib.satisfies(v, range)); }",
    cases: [
      {
        args: [["1.2.3", "1.3.0", "2.0.0", "1.2.4-beta.1", "0.9.9", "1.9.9"], "^1.2.3"],
        returns: ["1.2.3", "1.3.0", "1.9.9"],
      },
      {
        args: [["1.2.3", "1.3.0", "2.0.0", "1.2.4-beta.1", "0.9.9", "1.9.9"], "~1.2.3"],
        returns: ["1.2.3"],
      },
      {
        args: [["1.2.3", "1.3.0", "1.2.4-beta.1", "1.2.3-beta.1"], ">=1.2.3-beta.0 <1.3.0"],
        returns: ["1.2.3", "1.2.3-beta.1"],
      },
      {
        args: [["1.2.3", "1.3.0", "2.0.0", "0.9.9", "3.1.0"], "1.x || >=3.0.0"],
        returns: ["1.2.3", "1.3.0", "3.1.0"],
      },
      {
        args: [["1.2.3", "1.3.0", "2.0.0", "1.9.9", "1.10.0"], "1.2.3 - 1.9"],
        returns: ["1.2.3", "1.3.0", "1.9.9"],
      },
      { args: [["0.2.5", "0.3.0", "0.2.0"], "^0.2.3"], returns: ["0.2.5"] },
      { args: [["1.2.3", "garbage", "0.9.9"], "<1.2.4"], returns: ["1.2.3", "0.9.9"] },
      { args: [["1.2.3", "2.0.0"], "not a range"], returns: [] },
      { args: [["1.2.3", "2.0.0-rc.1", "2.0.0"], "*"], returns: ["1.2.3", "2.0.0"] },
    ],
  },
  {
    id: "lowest-version-in-range",
    size: "large",
    lib: { file: "semver-7.8.0/ranges/min-version.js", name: "minVersion" },
    spec: "Write `export function solve(range: string): string | null` that returns the lowest semantic version (semver 2.0.0) that satisfies the version range `range` under npm's range rules, as `major.minor.patch` with its `-prerelease` part if any, or null when no version satisfies it. Range syntax: comparators `<`, `<=`, `>`, `>=`, `=` (or none) joined by spaces must all hold, and alternatives are joined by `||`; `^1.2.3` means `>=1.2.3 <2.0.0`; `~0.2` means `>=0.2.0 <0.3.0`; `1.x` and `*` are x-ranges; `a - b` is a hyphen range. A prerelease version satisfies a range only if some comparator of the same alternative has a prerelease on the same major.minor.patch, so the lowest version above `1.2.3` is `1.2.4`, and the lowest above `1.2.3-rc.1` is `1.2.3-rc.1.0`. If `0.0.0` satisfies the range the answer is `0.0.0`. Throw an Error when `range` is not a valid range.",
    referenceGlue:
      "export function solve(range: string) { const v = lib.minVersion(range); return v === null ? null : v.version; }",
    cases: [
      { args: ["^1.2.3"], returns: "1.2.3" },
      { args: [">1.2.3"], returns: "1.2.4" },
      { args: [">=1.2.3-beta.1"], returns: "1.2.3-beta.1" },
      { args: [">1.2.3-rc.1"], returns: "1.2.3-rc.1.0" },
      { args: ["~0.2"], returns: "0.2.0" },
      { args: ["2.x || 1.x"], returns: "1.0.0" },
      { args: [">2.1.0 <3.0.0"], returns: "2.1.1" },
      { args: ["<2.0.0"], returns: "0.0.0" },
      { args: ["*"], returns: "0.0.0" },
      { args: ["1.2.3 - 2.3.4"], returns: "1.2.3" },
      { args: [">=3.0.0 <2.0.0"], returns: null },
      { args: ["not a range"], throws: true },
    ],
  },
  {
    id: "valid-bic",
    size: "large",
    lib: { file: "validator-13.15.35/lib/isBIC.js", name: "isBIC" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is a well-formed SWIFT/BIC code (ISO 9362): four letters (the institution), two letters that form an officially assigned ISO 3166-1 alpha-2 country code (or `XK`, used for Kosovo), two letters or digits (the location), and optionally three more letters or digits (the branch), so 8 or 11 characters in all, with nothing else. Letters may be in either case.",
    referenceGlue: "export function solve(text: string) { return lib.isBIC(text); }",
    cases: [
      { args: ["DEUTDEFF"], returns: true },
      { args: ["DEUTDEFF500"], returns: true },
      { args: ["NEDSZAJJXXX"], returns: true },
      { args: ["BOFAUS3N"], returns: true },
      { args: ["deutdeff"], returns: true },
      { args: ["AAAAXKBB"], returns: true },
      { args: ["AAAAXXBB"], returns: false },
      { args: ["AAAAZZBB"], returns: false },
      { args: ["DEU1DEFF"], returns: false },
      { args: ["DEUTDEFF50"], returns: false },
      { args: ["DEUTDEFF5000"], returns: false },
    ],
  },
  {
    id: "name-based-uuid-md5",
    size: "large",
    lib: { file: "uuid-11.1.1/dist/cjs-browser/v3.js", name: "v3" },
    spec: "Write `export function solve(name: string, namespace: string): string` that returns the version-3 (name-based, MD5) UUID of `name` in `namespace` (RFC 9562): the MD5 digest of the namespace's 16 bytes followed by the UTF-8 bytes of `name`, with the high four bits of byte 6 set to 3 (the version) and the top two bits of byte 8 set to binary 10 (the variant), written as lowercase hex in 8-4-4-4-12 groups. `namespace` is UUID text in either case. Throw an Error when `namespace` is not UUID text.",
    referenceGlue:
      "export function solve(name: string, namespace: string) { return lib.v3(name, namespace); }",
    cases: [
      {
        args: ["python.org", "6ba7b810-9dad-11d1-80b4-00c04fd430c8"],
        returns: "6fa459ea-ee8a-3ca4-894e-db77e160355e",
      },
      {
        args: ["www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8"],
        returns: "5df41881-3aed-3515-88a7-2f4a814cf09e",
      },
      {
        args: ["hello", "6ba7b811-9dad-11d1-80b4-00c04fd430c8"],
        returns: "cf3741de-a2dd-36f7-a791-8736e42c4c2f",
      },
      {
        args: ["café", "6ba7b810-9dad-11d1-80b4-00c04fd430c8"],
        returns: "f658bdc1-094e-346d-8373-1cd586a2bccd",
      },
      {
        args: ["", "6ba7b810-9dad-11d1-80b4-00c04fd430c8"],
        returns: "c87ee674-4ddc-3efe-a74e-dfe25da5d7b3",
      },
      {
        args: ["python.org", "6BA7B810-9DAD-11D1-80B4-00C04FD430C8"],
        returns: "6fa459ea-ee8a-3ca4-894e-db77e160355e",
      },
      { args: ["x", "not-a-uuid"], throws: true },
    ],
  },
  {
    id: "mac-address-bits",
    size: "medium",
    lib: { file: "validator-13.15.35/lib/isMACAddress.js", name: "isMACAddress" },
    spec: "Write `export function solve(text: string): number` that returns 48 when `text` is a 48-bit MAC address (EUI-48), 64 when it is a 64-bit one (EUI-64), and 0 otherwise. A 48-bit address is six two-digit hex groups and a 64-bit address is eight, separated by the same separator throughout: `:`, `-` or a whitespace character; or it is written as dot-separated groups of four hex digits (three groups for 48-bit, four for 64-bit). Hex digits may be in either case. Hex digits without separators, mixed separators, and groups of the wrong size or count give 0.",
    referenceGlue:
      "export function solve(text: string) { return lib.isMACAddress(text, { eui: '48' }) ? 48 : lib.isMACAddress(text, { eui: '64' }) ? 64 : 0; }",
    cases: [
      { args: ["00:1A:2B:3C:4D:5E"], returns: 48 },
      { args: ["00-1a-2b-3c-4d-5e"], returns: 48 },
      { args: ["00 1A 2B 3C 4D 5E"], returns: 48 },
      { args: ["001a.2b3c.4d5e"], returns: 48 },
      { args: ["00:1A:2B:3C:4D:5E:6F:70"], returns: 64 },
      { args: ["001a.2b3c.4d5e.6f70"], returns: 64 },
      { args: ["001A2B3C4D5E"], returns: 0 },
      { args: ["00:1A-2B:3C:4D:5E"], returns: 0 },
      { args: ["00:1A:2B:3C:4D"], returns: 0 },
      { args: ["0:1A:2B:3C:4D:5E"], returns: 0 },
      { args: ["00:1G:2B:3C:4D:5E"], returns: 0 },
    ],
  },
  {
    id: "json-pointer-write",
    size: "medium",
    lib: { file: "jsonpointer-5.0.1/jsonpointer.js", name: "set" },
    spec: "Write `export function solve(doc: object, pointer: string, value: unknown): object` that sets the location in the JSON document `doc` that the RFC 6901 JSON Pointer `pointer` refers to, to `value` (which is never `undefined`), changing `doc` in place, and returns `doc`. The pointer is non-empty: `/`-separated reference tokens, where `~1` stands for `/` and `~0` for `~`; a token names an object key or a decimal array index, and the token `-` as the last one on an array appends to it. An existing value at that location is replaced. A missing container on the way is created: as an array when the next token is decimal digits or `-`, as an object when the next token starts with a letter. Throw an Error when the pointer does not start with `/`.",
    referenceGlue:
      "export function solve(doc: object, pointer: string, value: unknown) { lib.set(doc, pointer, value); return doc; }",
    cases: [
      { args: [{ a: 1 }, "/b/c", 2], returns: { a: 1, b: { c: 2 } } },
      { args: [{ a: { b: 1 } }, "/a/b", 5], returns: { a: { b: 5 } } },
      { args: [{ a: [1] }, "/a/-", 9], returns: { a: [1, 9] } },
      { args: [{ a: [1, 2, 3] }, "/a/1", "x"], returns: { a: [1, "x", 3] } },
      { args: [{}, "/x/0/y", true], returns: { x: [{ y: true }] } },
      { args: [{ "a/b": {} }, "/a~1b/m~0n", 1], returns: { "a/b": { "m~n": 1 } } },
      { args: [{ a: 1 }, "/c", null], returns: { a: 1, c: null } },
      { args: [{}, "a/b", 1], throws: true },
    ],
  },
  {
    id: "uuid-version",
    size: "medium",
    lib: { file: "uuid-11.1.1/dist/cjs-browser/version.js", name: "version" },
    spec: "Write `export function solve(text: string): number | null` that returns the version number of the UUID `text`, or null when `text` is not a UUID. A UUID is 32 hex digits in 8-4-4-4-12 hyphen-separated groups, letters in either case, whose version digit (the first digit of the third group) is 1 to 8 and whose variant digit (the first digit of the fourth group) is 8, 9, a or b; the version is the value of that version digit. The nil UUID (all zeros) has version 0 and the max UUID (all f) has version 15.",
    referenceGlue:
      "export function solve(text: string) { try { return lib.version(text); } catch { return null; } }",
    cases: [
      { args: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"], returns: 1 },
      { args: ["a3bb189e-8bf9-3888-9912-ace4e6543002"], returns: 3 },
      { args: ["9f1c3f2e-6c1e-4b8e-9c7f-2f3e4d5a6b7c"], returns: 4 },
      { args: ["9F1C3F2E-6C1E-4B8E-9C7F-2F3E4D5A6B7C"], returns: 4 },
      { args: ["886313e1-3b8a-5372-9b90-0c9aee199e5d"], returns: 5 },
      { args: ["017f22e2-79b0-7cc3-98c4-dc0c0c07398f"], returns: 7 },
      { args: ["00000000-0000-0000-0000-000000000000"], returns: 0 },
      { args: ["ffffffff-ffff-ffff-ffff-ffffffffffff"], returns: 15 },
      { args: ["9f1c3f2e-6c1e-9b8e-9c7f-2f3e4d5a6b7c"], returns: null },
      { args: ["9f1c3f2e-6c1e-4b8e-7c7f-2f3e4d5a6b7c"], returns: null },
      { args: ["9f1c3f2e6c1e4b8e9c7f2f3e4d5a6b7c"], returns: null },
      { args: ["not a uuid"], returns: null },
    ],
  },
  {
    id: "rfc3339-timestamp",
    size: "medium",
    lib: { file: "validator-13.15.35/lib/isRFC3339.js", name: "isRFC3339" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is an RFC 3339 date-time (section 5.6) and nothing else: `YYYY-MM-DD` with month 01–12 and day 01–31, then `T`, `t` or a space, then `HH:MM:SS` with hour 00–23, minute 00–59 and second 00–60, an optional fraction (`.` and one or more digits), and a required offset: `Z`, `z`, or `+` or `-` followed by `HH:MM` (hour 00–23, minute 00–59).",
    referenceGlue: "export function solve(text: string) { return lib.isRFC3339(text); }",
    cases: [
      { args: ["2026-12-06T10:20:30Z"], returns: true },
      { args: ["2026-12-06t10:20:30z"], returns: true },
      { args: ["2026-12-06 10:20:30.123+05:30"], returns: true },
      { args: ["2026-12-06T23:59:60Z"], returns: true },
      { args: ["2026-12-06T10:20:30-23:59"], returns: true },
      { args: ["2026-12-06T10:20:30"], returns: false },
      { args: ["2026-13-06T10:20:30Z"], returns: false },
      { args: ["2026-12-06T24:00:00Z"], returns: false },
      { args: ["2026-12-06T10:20Z"], returns: false },
      { args: ["2026-12-06T10:20:30+0530"], returns: false },
      { args: ["2026-12-06T10:20:30.Z"], returns: false },
      { args: ["2026-12-06"], returns: false },
    ],
  },
  {
    id: "valid-issn",
    size: "small",
    lib: { file: "validator-13.15.35/lib/isISSN.js", name: "isISSN" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is a valid ISSN (ISO 3297): four digits, an optional hyphen, three digits, and a check character (a digit, or `X` or `x` for 10), and nothing else, whose weighted sum (weights 8 down to 1 over the eight characters) is divisible by 11.",
    referenceGlue: "export function solve(text: string) { return lib.isISSN(text); }",
    referenceScratch:
      "export function solve(text: string) { if (!/^\\d{4}-?\\d{3}[\\dXx]$/.test(text)) return false; const s = text.replace('-', '').toUpperCase(); let sum = 0; for (let i = 0; i < 8; i++) sum += (8 - i) * (s[i] === 'X' ? 10 : Number(s[i])); return sum % 11 === 0; }",
    cases: [
      { args: ["0378-5955"], returns: true },
      { args: ["03785955"], returns: true },
      { args: ["2049-3630"], returns: true },
      { args: ["1050-124X"], returns: true },
      { args: ["1050-124x"], returns: true },
      { args: ["0378-5954"], returns: false },
      { args: ["0317-847X"], returns: false },
      { args: ["0378 5955"], returns: false },
      { args: ["378-5955"], returns: false },
      { args: ["03785-955"], returns: false },
    ],
  },
  {
    id: "close-words",
    size: "small",
    lib: { file: "fastest-levenshtein-1.0.16/esm/mod.js", name: "distance" },
    spec: "Write `export function solve(word: string, words: string[], maxEdits: number): string[]` that returns the entries of `words`, in their input order, whose Levenshtein edit distance to `word` is at most `maxEdits`. The distance is the fewest single-character insertions, deletions and substitutions that turn one string into the other; comparison is case-sensitive.",
    referenceGlue:
      "export function solve(word: string, words: string[], maxEdits: number) { return words.filter((w) => lib.distance(word, w) <= maxEdits); }",
    referenceScratch:
      "export function solve(word: string, words: string[], maxEdits: number) { const d = (a: string, b: string) => { let prev = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[b.length]; }; return words.filter((w) => d(word, w) <= maxEdits); }",
    cases: [
      {
        args: ["kitten", ["sitting", "kitchen", "mitten", "bitten"], 2],
        returns: ["kitchen", "mitten", "bitten"],
      },
      {
        args: ["kitten", ["sitting", "kitchen", "mitten"], 3],
        returns: ["sitting", "kitchen", "mitten"],
      },
      { args: ["flaw", ["lawn", "flow", "claw", "flaws"], 1], returns: ["flow", "claw", "flaws"] },
      { args: ["Apple", ["apple", "Apple", "APPLE"], 0], returns: ["Apple"] },
      { args: ["Apple", ["apple", "APPLE"], 1], returns: ["apple"] },
      { args: ["", ["", "a", "ab"], 1], returns: ["", "a"] },
      { args: ["abc", [], 2], returns: [] },
    ],
  },
];
