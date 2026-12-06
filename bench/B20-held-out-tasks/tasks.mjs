// SPDX-License-Identifier: Apache-2.0
// B20 tasks: a held-out set for the module-reuse benchmarks (#1854), in B14's format. Written
// after B19 writer v2's rules were fixed and never used to tune them. No task's `lib` is a
// module any B14 task uses. Each task:
//   id, spec        the only task text a model sees (exports `solve`)
//   lib             the corpus module that implements the hard part (hidden from the model; used
//                   to grade whether the reuse arm found it, and by B19's doesJob)
//   referenceGlue   a passing solution that reuses lib
//   referenceScratch  a passing standalone solution, for the small tasks only
//   cases / check   the held-out test: tagged-JSON cases ({args, returns} or {args, throws}).
//                   Never shown to any client.
// Expected values follow the published semantics (node-semver's README for inc, diff and
// coerce; RFC 6901; ISO 13616 and the IBAN registry; ISO 2108; ISO 6166; GS1 check digits;
// RFC 791 / RFC 4291 / RFC 4007 text forms) and were cross-checked against the corpus modules
// with verify.mjs. Each spec states the rules its cases test, so a correct from-scratch
// solution passes too.

export const tasks = [
  {
    id: "bump-version",
    size: "large",
    lib: { file: "semver-7.8.0/functions/inc.js", name: "inc" },
    spec: "Write `export function solve(version: string, part: string, preid?: string): string | null` that returns the next semantic version (semver 2.0.0) after `version` for a release of kind `part`, with npm's rules, or null when `version` is not a valid semver version. `part` is one of: `major`, `minor`, `patch` (bump that field and zero the lower ones; except that a prerelease is released as its own major.minor.patch when it is already on that boundary: `patch` always does so, `minor` when its patch is 0, `major` when its minor and patch are 0, so `1.2.3-beta.2` patch is `1.2.3` and `1.0.0-rc.1` major is `1.0.0`); `premajor`, `preminor`, `prepatch` (bump that field, zero the lower ones, and add the prerelease `<preid>.0`, or `0` when no `preid`); `prerelease` (on a release, bump patch and add `<preid>.0`; on a prerelease whose identifier is `preid` (or any, when no `preid`), increment its trailing number; on a prerelease with a different identifier, switch to `<preid>.0` on the same major.minor.patch). Build metadata is dropped.",
    referenceGlue:
      "export function solve(version: string, part: string, preid?: string) { return lib.inc(version, part, preid); }",
    cases: [
      { args: ["1.2.3", "major"], returns: "2.0.0" },
      { args: ["1.2.3", "minor"], returns: "1.3.0" },
      { args: ["1.2.3-beta.2", "patch"], returns: "1.2.3" },
      { args: ["1.2.0-rc.1", "minor"], returns: "1.2.0" },
      { args: ["1.2.3", "premajor", "rc"], returns: "2.0.0-rc.0" },
      { args: ["1.2.3", "prepatch", "rc"], returns: "1.2.4-rc.0" },
      { args: ["1.2.3", "prerelease", "beta"], returns: "1.2.4-beta.0" },
      { args: ["1.2.3-beta.2", "prerelease", "beta"], returns: "1.2.3-beta.3" },
      { args: ["1.2.3-alpha.5", "prerelease", "beta"], returns: "1.2.3-beta.0" },
      { args: ["not.a.version", "patch"], returns: null },
    ],
  },
  {
    id: "version-change-kind",
    size: "large",
    lib: { file: "semver-7.8.0/functions/diff.js", name: "diff" },
    spec: "Write `export function solve(a: string, b: string): string | null` that classifies the change between two semantic versions (semver 2.0.0, order of arguments does not matter) as npm does. Equal versions (build metadata is ignored) give null. Otherwise take the first of major, minor, patch that differs and answer `major`, `minor` or `patch`, prefixed with `pre` when the higher of the two versions is a prerelease (`premajor`, `preminor`, `prepatch`); when only the prerelease part differs, answer `prerelease`. One special case: going from a prerelease to its own release (`1.0.0-rc.1` to `1.0.0`) answers what kind of release that is: `major` for x.0.0, `minor` for x.y.0, else `patch`. Throw an Error if either version is not valid.",
    referenceGlue: "export function solve(a: string, b: string) { return lib.diff(a, b); }",
    cases: [
      { args: ["1.2.3", "2.0.0"], returns: "major" },
      { args: ["2.0.0", "1.0.0"], returns: "major" },
      { args: ["0.1.0", "0.2.0"], returns: "minor" },
      { args: ["1.2.3", "1.2.4"], returns: "patch" },
      { args: ["1.2.3", "1.3.0-rc.1"], returns: "preminor" },
      { args: ["1.2.3-beta.1", "1.2.3-beta.2"], returns: "prerelease" },
      { args: ["1.0.0-rc.1", "1.0.0"], returns: "major" },
      { args: ["1.2.3-beta.1", "1.2.3"], returns: "patch" },
      { args: ["1.2.3+build.1", "1.2.3+build.2"], returns: null },
      { args: ["1.2", "1.2.3"], throws: true },
    ],
  },
  {
    id: "version-from-text",
    size: "medium",
    lib: { file: "semver-7.8.0/functions/coerce.js", name: "coerce" },
    spec: "Write `export function solve(text: string): string | null` that finds the first version-like number in free text and returns it as a full `major.minor.patch` string, or null when there is none. A version-like number is a run of one to three dot-separated decimal numbers not preceded by a digit; missing minor or patch become 0, a fourth or later numeric part is ignored, and any prerelease or build suffix is dropped. Leading zeros are dropped from each number.",
    referenceGlue:
      "export function solve(text: string) { const v = lib.coerce(text); return v === null ? null : v.version; }",
    cases: [
      { args: ["v2"], returns: "2.0.0" },
      { args: ["3.1 beta"], returns: "3.1.0" },
      { args: ["foo 1.2.3.4 bar"], returns: "1.2.3" },
      { args: ["42.6.7.9.3-alpha"], returns: "42.6.7" },
      { args: ["version 10 of 12"], returns: "10.0.0" },
      { args: ["1.2.3-beta.1+build.5"], returns: "1.2.3" },
      { args: ["=1.2"], returns: "1.2.0" },
      { args: ["no digits here"], returns: null },
    ],
  },
  {
    id: "json-pointer-read",
    size: "medium",
    lib: { file: "jsonpointer-5.0.1/jsonpointer.js", name: "get" },
    spec: "Write `export function solve(doc: object, pointer: string, fallback: unknown): unknown` that returns the value in the JSON document `doc` that the RFC 6901 JSON Pointer `pointer` refers to, or `fallback` when there is none. The empty pointer means the whole document; otherwise the pointer is `/`-separated reference tokens, where `~1` stands for `/` and `~0` for `~` (decoded once, so `~01` is the key `~1`); a token names an object key or a decimal array index. A path that runs through a missing key, an out-of-range index, or a non-container value has no value. Throw an Error when a non-empty pointer does not start with `/`.",
    referenceGlue:
      "export function solve(doc: object, pointer: string, fallback: unknown) { const v = lib.get(doc, pointer); return v === undefined ? fallback : v; }",
    cases: [
      { args: [{ foo: ["bar", "baz"] }, "/foo/1", "-"], returns: "baz" },
      { args: [{ foo: ["bar", "baz"] }, "", "-"], returns: { foo: ["bar", "baz"] } },
      { args: [{ "": 0, a: 1 }, "/", "-"], returns: 0 },
      { args: [{ "a/b": 1, "m~n": 8 }, "/a~1b", "-"], returns: 1 },
      { args: [{ "a/b": 1, "m~n": 8 }, "/m~0n", "-"], returns: 8 },
      { args: [{ "~1": "tilde-one", "/": "slash" }, "/~01", "-"], returns: "tilde-one" },
      { args: [{ " ": 7, "c%d": 2 }, "/c%d", "-"], returns: 2 },
      { args: [{ foo: ["bar", "baz"] }, "/foo/2", "missing"], returns: "missing" },
      { args: [{ a: { b: null } }, "/a/b", "missing"], returns: null },
      { args: [{ a: { b: 5 } }, "/a/b/c/d", "missing"], returns: "missing" },
      { args: [{ foo: 1 }, "foo", "-"], throws: true },
    ],
  },
  {
    id: "read-property-path",
    size: "medium",
    lib: { file: "lodash-4.17.21/get.js", name: "get" },
    spec: 'Write `export function solve(obj: object, path: string, fallback: unknown): unknown` that reads a nested value by a JavaScript-style property path and returns `fallback` when the value there is `undefined` or the path runs through `null`, `undefined` or a missing key. The path joins keys with `.` and also allows bracket segments: `[0]` (an index or key) and quoted keys `[\'e f\']` or `["e f"]`, which may contain dots and spaces; `a[0].b`, `a.0.b` and `a[0]["b"]` all mean the same path. A `null` found at the end of the path is returned as is.',
    referenceGlue:
      "export function solve(obj: object, path: string, fallback: unknown) { return lib.get(obj, path, fallback); }",
    cases: [
      { args: [{ a: [{ b: { c: 3 } }] }, "a[0].b.c", "-"], returns: 3 },
      { args: [{ a: [{ b: { c: 3 } }] }, "a.0.b.c", "-"], returns: 3 },
      { args: [{ a: [{ b: { c: 3 } }] }, 'a[0]["b"].c', "-"], returns: 3 },
      { args: [{ a: [{ b: { c: 3 } }] }, "a[0].b.x", "dflt"], returns: "dflt" },
      { args: [{ a: [{ b: { c: 3 } }] }, "a[1].b", "dflt"], returns: "dflt" },
      { args: [{ d: { "e f": 2, "g.h": 4 } }, "d['e f']", "-"], returns: 2 },
      { args: [{ d: { "e f": 2, "g.h": 4 } }, "d['g.h']", "-"], returns: 4 },
      { args: [{ z: null }, "z", "dflt"], returns: null },
      { args: [{ z: null }, "z.q", "dflt"], returns: "dflt" },
    ],
  },
  {
    id: "valid-iban",
    size: "large",
    lib: { file: "validator-13.15.35/lib/isIBAN.js", name: "isIBAN" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is a valid International Bank Account Number (ISO 13616): a two-letter country code with a registered IBAN format, two check digits, and the basic bank account number in that country's registered length and character layout, whose mod-97 check (move the first four characters to the end, letters A=10 … Z=35, the number mod 97 must be 1) passes. Spaces between groups (the print format) are allowed and ignored, and letters may be in either case.",
    referenceGlue: "export function solve(text: string) { return lib.isIBAN(text); }",
    cases: [
      { args: ["GB82 WEST 1234 5698 7654 32"], returns: true },
      { args: ["GB82WEST12345698765432"], returns: true },
      { args: ["DE89 3704 0044 0532 0130 00"], returns: true },
      { args: ["FR14 2004 1010 0505 0001 3M02 606"], returns: true },
      { args: ["nl91abna0417164300"], returns: true },
      { args: ["GB82 WEST 1234 5698 7654 33"], returns: false },
      { args: ["DE89 3704 0044 0532 0130 0"], returns: false },
      { args: ["DE89 3704 0044 0532 0130 0000"], returns: false },
      { args: ["XX82 WEST 1234 5698 7654 32"], returns: false },
    ],
  },
  {
    id: "valid-isbn",
    size: "small",
    lib: { file: "validator-13.15.35/lib/isISBN.js", name: "isISBN" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is a valid ISBN-10 or ISBN-13 (ISO 2108) by its check digit. Hyphens and spaces between digits are ignored. An ISBN-10 is nine digits and a check character (a digit, or uppercase `X` for 10) whose weighted sum (weights 10 down to 1) is divisible by 11; an ISBN-13 is thirteen digits whose sum with alternating weights 1 and 3 is divisible by 10.",
    referenceGlue: "export function solve(text: string) { return lib.isISBN(text); }",
    referenceScratch:
      "export function solve(text: string) { const s = text.replace(/[\\s-]+/g, ''); if (/^[0-9]{9}[0-9X]$/.test(s)) { let sum = 0; for (let i = 0; i < 10; i++) sum += (10 - i) * (s[i] === 'X' ? 10 : Number(s[i])); return sum % 11 === 0; } if (/^[0-9]{13}$/.test(s)) { let sum = 0; for (let i = 0; i < 13; i++) sum += (i % 2 ? 3 : 1) * Number(s[i]); return sum % 10 === 0; } return false; }",
    cases: [
      { args: ["978-0-306-40615-7"], returns: true },
      { args: ["9780306406157"], returns: true },
      { args: ["0-306-40615-2"], returns: true },
      { args: ["0-8044-2957-X"], returns: true },
      { args: ["978 0 306 40615 7"], returns: true },
      { args: ["978-0-306-40615-8"], returns: false },
      { args: ["0306406153"], returns: false },
      { args: ["X-306-40615-2"], returns: false },
      { args: ["978-0-306-4061"], returns: false },
    ],
  },
  {
    id: "valid-isin",
    size: "medium",
    lib: { file: "validator-13.15.35/lib/isISIN.js", name: "isISIN" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is a valid International Securities Identification Number (ISO 6166): exactly 12 characters, a two-letter uppercase country prefix, nine uppercase letters or digits, and a check digit. The check digit is computed by the Luhn algorithm over the first 11 characters after replacing each letter by its two-digit value (A=10 … Z=35). No spaces or lowercase letters are allowed.",
    referenceGlue: "export function solve(text: string) { return lib.isISIN(text); }",
    cases: [
      { args: ["US0378331005"], returns: true },
      { args: ["US5949181045"], returns: true },
      { args: ["AU0000XVGZA3"], returns: true },
      { args: ["GB0002634946"], returns: true },
      { args: ["DE000BAY0017"], returns: true },
      { args: ["US0378331004"], returns: false },
      { args: ["AU0000XVGZA2"], returns: false },
      { args: ["us0378331005"], returns: false },
      { args: ["US037833100"], returns: false },
    ],
  },
  {
    id: "ip-version",
    size: "large",
    lib: { file: "validator-13.15.35/lib/isIP.js", name: "isIP" },
    spec: "Write `export function solve(text: string): number` that returns 4 when `text` is an IPv4 address in dotted-decimal form (four decimal numbers 0–255 without leading zeros), 6 when it is an IPv6 address in any RFC 4291 text form (full, `::`-compressed, or with an embedded dotted IPv4 tail), optionally followed by an RFC 4007 zone index `%` plus letters, digits or dots, and 0 otherwise. No surrounding whitespace is allowed.",
    referenceGlue:
      "export function solve(text: string) { return lib.isIP(text, 4) ? 4 : lib.isIP(text, 6) ? 6 : 0; }",
    cases: [
      { args: ["192.168.1.1"], returns: 4 },
      { args: ["255.255.255.255"], returns: 4 },
      { args: ["256.1.1.1"], returns: 0 },
      { args: ["01.2.3.4"], returns: 0 },
      { args: ["::1"], returns: 6 },
      { args: ["2001:db8::8a2e:370:7334"], returns: 6 },
      { args: ["2001:0db8:0000:0000:0000:ff00:0042:8329"], returns: 6 },
      { args: ["::ffff:192.0.2.128"], returns: 6 },
      { args: ["fe80::1%eth0"], returns: 6 },
      { args: ["2001:db8:::1"], returns: 0 },
      { args: ["1:2:3:4:5:6:7:8:9"], returns: 0 },
    ],
  },
  {
    id: "valid-gtin",
    size: "small",
    lib: { file: "validator-13.15.35/lib/isEAN.js", name: "isEAN" },
    spec: "Write `export function solve(text: string): boolean` that returns true when `text` is a valid EAN-8, EAN-13 or GTIN-14 barcode number: exactly 8, 13 or 14 digits and nothing else, whose last digit is the GS1 check digit. The check digit is computed from the other digits weighted alternately 3 and 1 starting from the digit next to it (the rightmost of them gets 3): it is (10 − sum mod 10) mod 10.",
    referenceGlue: "export function solve(text: string) { return lib.isEAN(text); }",
    referenceScratch:
      "export function solve(text: string) { if (!/^(\\d{8}|\\d{13}|\\d{14})$/.test(text)) return false; const d = [...text].map(Number); const check = d.pop()!; let sum = 0; for (let i = d.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += d[i] * w; return (10 - (sum % 10)) % 10 === check; }",
    cases: [
      { args: ["4006381333931"], returns: true },
      { args: ["73513537"], returns: true },
      { args: ["96385074"], returns: true },
      { args: ["10012345678902"], returns: true },
      { args: ["4006381333932"], returns: false },
      { args: ["73513536"], returns: false },
      { args: ["036000291452"], returns: false },
      { args: ["400638133393a"], returns: false },
    ],
  },
];
