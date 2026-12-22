// SPDX-License-Identifier: Apache-2.0
// B25's held-out tasks (#2345 exit criterion 5, #2347 item 4), written 12-22 after the stack was
// frozen at 2c253abe, and run once on it. B14's shape (id, size, spec, cases; fit tasks also lib and
// referenceGlue, none tasks referenceScratch), plus `class`:
//   fit:  a root admitted in bench/starter-pack/admitted.json does the task's core; `lib.id` names it.
//         The fit tasks' cases are that module's own answers, from the bundle the product serves.
//   none: no admitted root does the task's core.
// The class was set when the task was written, from the admitted list, before any session ran, and
// is not changed after. The README's three examples (prettyBytes, prettyMilliseconds, crc32) and
// B18's tasks are left out.

export const tasks = [
  // ---- fit ----
  {
    id: "fnv64-hex",
    class: "fit",
    size: "medium",
    lib: { id: "fnv1a-64@0.1.2/dist/index.mjs#fnv1a64Hex", name: "fnv1a64Hex" },
    spec: "Write `export function solve(text: string): string` that returns the 64-bit FNV-1a hash of `text` as 16 lowercase hex digits (zero-padded). The hash runs over the string's UTF-16 code units: start from the 64-bit offset basis 0xcbf29ce484222325, and for each code unit XOR it in, then multiply by the 64-bit FNV prime 0x100000001b3 modulo 2^64.",
    referenceGlue: "export function solve(text: string) { return lib.fnv1a64Hex(text); }",
    cases: [
      { args: [""], returns: "cbf29ce484222325" },
      { args: ["a"], returns: "af63dc4c8601ec8c" },
      { args: ["foobar"], returns: "85944171f73967e8" },
      { args: ["hello"], returns: "a430d84680aabd0b" },
      { args: ["é"], returns: "af64644c8602d3a4" },
      { args: ["日本"], returns: "815a76081bfc2484" },
      { args: ["The quick brown fox"], returns: "2374316b9b449782" },
    ],
  },
  {
    id: "duration-parts",
    class: "fit",
    size: "large",
    lib: { id: "iso8601-duration@2.2.0/lib/index.js#parse", name: "parse" },
    spec: "Write `export function solve(text: string): { years: number; months: number; weeks: number; days: number; hours: number; minutes: number; seconds: number }` that parses an ISO 8601 duration such as `P1Y2M3DT4H5M6S` into its parts, every part present and 0 when absent. `P` starts it; years, months, weeks and days come before an optional `T`, hours, minutes and seconds after it. Only seconds may be fractional (`PT0.5S`). Throw an Error when `text` is not such a duration, including `P` or `PT` alone, a missing `P`, or a fraction in any part but seconds.",
    referenceGlue: "export function solve(text: string) { return lib.parse(text); }",
    cases: [
      {
        args: ["P1Y2M3DT4H5M6S"],
        returns: { years: 1, months: 2, weeks: 0, days: 3, hours: 4, minutes: 5, seconds: 6 },
      },
      {
        args: ["PT36H"],
        returns: { years: 0, months: 0, weeks: 0, days: 0, hours: 36, minutes: 0, seconds: 0 },
      },
      {
        args: ["P3W"],
        returns: { years: 0, months: 0, weeks: 3, days: 0, hours: 0, minutes: 0, seconds: 0 },
      },
      {
        args: ["P2DT30M"],
        returns: { years: 0, months: 0, weeks: 0, days: 2, hours: 0, minutes: 30, seconds: 0 },
      },
      {
        args: ["PT0.5S"],
        returns: { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0.5 },
      },
      {
        args: ["P1M"],
        returns: { years: 0, months: 1, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0 },
      },
      { args: ["PT"], throws: true },
      { args: ["P"], throws: true },
      { args: ["1D"], throws: true },
      { args: ["P1.5Y"], throws: true },
      { args: ["P0.5D"], throws: true },
    ],
  },
  {
    id: "set-cookie-parse",
    class: "fit",
    size: "large",
    lib: { id: "cookie-es@3.1.1/dist/index.mjs#parseSetCookie", name: "parseSetCookie" },
    spec: 'Write `export function solve(header: string): Record<string, unknown>` that parses one `Set-Cookie` header value into an object: `name` and `value` (the value percent-decoded, quotes kept), then only the attributes present, keyed `path`, `domain`, `maxAge` (a number), `sameSite` and `priority` (lowercased), and `secure`, `httpOnly`, `partitioned` (true when present). Attribute names are case-insensitive. A header with an empty name gives `name: ""`.',
    referenceGlue: "export function solve(header: string) { return lib.parseSetCookie(header); }",
    cases: [
      { args: ["a=b"], returns: { name: "a", value: "b" } },
      {
        args: ["sid=1; Max-Age=60; Path=/; SameSite=Lax; Domain=example.com"],
        returns: {
          name: "sid",
          value: "1",
          maxAge: 60,
          path: "/",
          sameSite: "lax",
          domain: "example.com",
        },
      },
      {
        args: ["theme=dark; Path=/app; Max-Age=0"],
        returns: { name: "theme", value: "dark", path: "/app", maxAge: 0 },
      },
      {
        args: ["k=v%20w; Partitioned; Priority=High"],
        returns: { name: "k", value: "v w", partitioned: true, priority: "high" },
      },
      { args: ["=noname"], returns: { name: "", value: "noname" } },
      {
        args: ['x="q"; HttpOnly; SameSite=Strict'],
        returns: { name: "x", value: '"q"', httpOnly: true, sameSite: "strict" },
      },
    ],
  },
  {
    id: "fill-route",
    class: "fit",
    size: "large",
    lib: { id: "path-to-regexp@9.0.1/dist/index.js#compile", name: "compile" },
    spec: "Write `export function solve(pattern: string, params: Record<string, unknown>): string` that fills an Express-style route pattern with `params` and returns the path. `:name` is a parameter (its value percent-encoded, so `/` becomes `%2F`); `*name` is a wildcard whose value is an array of segments, each encoded and joined with `/`; text in `{…}` is optional and left out when its parameter is not given. Throw an Error when a required parameter is missing or is not a non-empty string (a wildcard: not an array).",
    referenceGlue:
      "export function solve(pattern: string, params: Record<string, unknown>) { return lib.compile(pattern)(params); }",
    cases: [
      { args: ["/user/:id", { id: "42" }], returns: "/user/42" },
      {
        args: ["/blog/:year/:slug", { year: "2024", slug: "hello-world" }],
        returns: "/blog/2024/hello-world",
      },
      { args: ["/:a-:b", { a: "x", b: "y" }], returns: "/x-y" },
      { args: ["/user/:id", { id: "a b" }], returns: "/user/a%20b" },
      { args: ["/q/:x", { x: "a/b?c" }], returns: "/q/a%2Fb%3Fc" },
      { args: ["/a{/:b}", {}], returns: "/a" },
      { args: ["/a{/:b}", { b: "c" }], returns: "/a/c" },
      { args: ["/files{/*path}", { path: ["a", "b.txt"] }], returns: "/files/a/b.txt" },
      { args: ["/files/*rest", { rest: ["x", "y z"] }], returns: "/files/x/y%20z" },
      { args: ["/user/:id", {}], throws: true },
      { args: ["/u/:id", { id: 5 }], throws: true },
    ],
  },
  {
    id: "line-diff-counts",
    class: "fit",
    size: "large",
    lib: { id: "diff@9.0.0/libcjs/diff/line.js#diffLines", name: "diffLines" },
    spec: "Write `export function solve(before: string, after: string): [number, number]` that returns `[added, removed]`: the number of lines a minimal line diff from `before` to `after` adds and removes (the lines outside a longest common subsequence of lines). Split each text into lines that keep their `\\n` terminator, the last line possibly without one; two lines are equal only when identical, terminator included (so `a\\r\\n` and `a\\n` differ, and a last line `b` differs from `b\\n`).",
    referenceGlue:
      "export function solve(before: string, after: string) { const parts = lib.diffLines(before, after); let a = 0, r = 0; for (const p of parts) { if (p.added) a += p.count; else if (p.removed) r += p.count; } return [a, r]; }",
    cases: [
      { args: ["a\nb\nc\n", "a\nB\nc\nd\n"], returns: [2, 1] },
      { args: ["", ""], returns: [0, 0] },
      { args: ["x\n", "x\n"], returns: [0, 0] },
      { args: ["one\ntwo\nthree", "one\nthree"], returns: [0, 1] },
      { args: ["a\nb", "a\nb\nc\nd\ne"], returns: [4, 1] },
      { args: ["l1\nl2\nl3\nl4\n", "l4\nl3\nl2\nl1\n"], returns: [3, 3] },
      { args: ["a\r\nb\r\n", "a\nb\n"], returns: [2, 2] },
    ],
  },
  {
    id: "uuid-v6-to-v1",
    class: "fit",
    size: "medium",
    lib: { id: "react-native-uuid@3.0.0/dist/cjs/v6ToV1.js#v6ToV1", name: "v6ToV1" },
    spec: "Write `export function solve(uuid: string): string` that converts a version-6 UUID (RFC 9562) to the version-1 UUID with the same timestamp, clock sequence and node, in lowercase canonical form. Version 6 stores the 60-bit timestamp most significant bits first; version 1 stores its low 32 bits, then the middle 16, then the version nibble and the high 12. Accept upper or lower case. Throw an Error when the input is not a UUID.",
    referenceGlue: "export function solve(uuid: string) { return lib.v6ToV1(uuid); }",
    cases: [
      {
        args: ["1ec9414c-232a-6b00-b3c8-9e6bdeced846"],
        returns: "c232ab00-9414-11ec-b3c8-9e6bdeced846",
      },
      {
        args: ["1EC9414C-232A-6B00-B3C8-9E6BDECED846"],
        returns: "c232ab00-9414-11ec-b3c8-9e6bdeced846",
      },
      {
        args: ["1d07decf-81d4-6fae-a765-00a0c91e6bf6"],
        returns: "f81d4fae-7dec-11d0-a765-00a0c91e6bf6",
      },
      {
        args: ["00000000-0000-6000-8000-000000000000"],
        returns: "00000000-0000-1000-8000-000000000000",
      },
      {
        args: ["1f0a2b3c-4d5e-6f70-8123-456789abcdef"],
        returns: "c4d5ef70-a2b3-11f0-8123-456789abcdef",
      },
      { args: ["not-a-uuid"], throws: true },
    ],
  },
  // ---- none ----
  {
    id: "luhn-valid",
    class: "none",
    size: "small",
    spec: "Write `export function solve(digits: string): boolean` that returns true when `digits` passes the Luhn checksum. Spaces are ignored; any other non-digit character, or fewer than two digits, gives false.",
    referenceScratch:
      "export function solve(digits: string) { const s = digits.replace(/ /g, ''); if (!/^\\d{2,}$/.test(s)) return false; let sum = 0; for (let i = 0; i < s.length; i++) { let d = Number(s[s.length - 1 - i]); if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; }",
    cases: [
      { args: ["4539 3195 0343 6467"], returns: true },
      { args: ["79927398713"], returns: true },
      { args: ["79927398710"], returns: false },
      { args: ["0"], returns: false },
      { args: ["059a"], returns: false },
      { args: ["00"], returns: true },
    ],
  },
  {
    id: "roman-to-int",
    class: "none",
    size: "small",
    spec: "Write `export function solve(roman: string): number` that converts a Roman numeral in standard subtractive form (I, V, X, L, C, D, M; IV, IX, XL, XC, CD, CM), 1 to 3999, to its value. Throw an Error for anything else, including lowercase, an empty string and non-standard forms such as `IIII` or `IC`.",
    referenceScratch:
      "export function solve(roman: string) { if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(roman) || roman === '') throw new Error('not a roman numeral'); const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }; let n = 0; for (let i = 0; i < roman.length; i++) { const a = v[roman[i]], b = v[roman[i + 1]] ?? 0; n += a < b ? -a : a; } return n; }",
    cases: [
      { args: ["III"], returns: 3 },
      { args: ["MCMXCIV"], returns: 1994 },
      { args: ["MMMCMXCIX"], returns: 3999 },
      { args: ["XLII"], returns: 42 },
      { args: ["IIII"], throws: true },
      { args: ["IC"], throws: true },
      { args: [""], throws: true },
      { args: ["xiv"], throws: true },
    ],
  },
  {
    id: "hex-color-rgb",
    class: "none",
    size: "small",
    spec: "Write `export function solve(color: string): [number, number, number] | null` that reads a CSS hex color (`#rgb` or `#rrggbb`, case-insensitive, the `#` required) and returns its red, green and blue as 0–255, or null for anything else.",
    referenceScratch:
      "export function solve(color: string) { let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color); if (m) return [m[1], m[2], m[3]].map((h) => parseInt(h + h, 16)) as [number, number, number]; m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color); return m ? ([m[1], m[2], m[3]].map((h) => parseInt(h, 16)) as [number, number, number]) : null; }",
    cases: [
      { args: ["#ff8800"], returns: [255, 136, 0] },
      { args: ["#F80"], returns: [255, 136, 0] },
      { args: ["#000000"], returns: [0, 0, 0] },
      { args: ["#1a2B3c"], returns: [26, 43, 60] },
      { args: ["ff8800"], returns: null },
      { args: ["#ff88"], returns: null },
      { args: ["#ggg"], returns: null },
    ],
  },
  {
    id: "word-wrap",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(text: string, width: number): string[]` that wraps `text` into lines of at most `width` characters, breaking only at spaces and filling each line greedily. Runs of whitespace between words count as one space. A word longer than `width` goes on a line of its own, unbroken. Empty or whitespace-only text gives `[]`.",
    referenceScratch:
      "export function solve(text: string, width: number) { const words = text.split(/\\s+/).filter(Boolean); const out: string[] = []; let line = ''; for (const w of words) { if (line === '') line = w; else if (line.length + 1 + w.length <= width) line += ' ' + w; else { out.push(line); line = w; } } if (line !== '') out.push(line); return out; }",
    cases: [
      { args: ["the quick brown fox jumps", 10], returns: ["the quick", "brown fox", "jumps"] },
      { args: ["a  b\tc\nd", 3], returns: ["a b", "c d"] },
      { args: ["supercalifragilistic is long", 8], returns: ["supercalifragilistic", "is long"] },
      { args: ["   ", 5], returns: [] },
      { args: ["exactly ten", 11], returns: ["exactly ten"] },
      { args: ["one two", 3], returns: ["one", "two"] },
    ],
  },
  {
    id: "edit-distance",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(a: string, b: string): number` that returns the Levenshtein distance between `a` and `b`: the least number of single-character insertions, deletions and substitutions that turn one into the other, counting UTF-16 code units.",
    referenceScratch:
      "export function solve(a: string, b: string) { let prev = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[b.length]; }",
    cases: [
      { args: ["kitten", "sitting"], returns: 3 },
      { args: ["", "abc"], returns: 3 },
      { args: ["flaw", "lawn"], returns: 2 },
      { args: ["same", "same"], returns: 0 },
      { args: ["intention", "execution"], returns: 5 },
      { args: ["ab", "ba"], returns: 2 },
    ],
  },
  {
    id: "iban-valid",
    class: "none",
    size: "large",
    spec: "Write `export function solve(iban: string): boolean` that returns true when `iban` is a valid IBAN: spaces are ignored and letters may be any case; it is two letters (the country), two check digits, then letters and digits, with the length the country's IBAN format requires (for example DE 22, GB 22, FR 27, NL 18, NO 15, MT 31, and every other country in the IBAN registry); and moving the first four characters to the end, replacing each letter by its value (A=10 … Z=35), gives a number whose remainder modulo 97 is 1. An unknown country gives false.",
    referenceScratch:
      "const LEN: Record<string, number> = { AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20 }; export function solve(iban: string) { const s = iban.replace(/ /g, '').toUpperCase(); if (!/^[A-Z]{2}\\d{2}[A-Z0-9]+$/.test(s) || LEN[s.slice(0, 2)] !== s.length) return false; const r = s.slice(4) + s.slice(0, 4); let m = 0; for (const ch of r) { const v = ch >= 'A' ? ch.charCodeAt(0) - 55 : Number(ch); m = (m * (v > 9 ? 100 : 10) + v) % 97; } return m === 1; }",
    cases: [
      { args: ["GB82 WEST 1234 5698 7654 32"], returns: true },
      { args: ["DE89370400440532013000"], returns: true },
      { args: ["fr14 2004 1010 0505 0001 3m02 606"], returns: true },
      { args: ["NO9386011117947"], returns: true },
      { args: ["GB82 WEST 1234 5698 7654 33"], returns: false },
      { args: ["DE8937040044053201300"], returns: false },
      { args: ["XX82WEST12345698765432"], returns: false },
      { args: ["GB82-WEST-1234-5698-7654-32"], returns: false },
    ],
  },
];
