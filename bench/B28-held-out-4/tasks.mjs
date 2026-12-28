// SPDX-License-Identifier: Apache-2.0
// Held-out set 4 (#2347; steward 00:05 UTC 12-28): written and frozen before either change is built:
// (i) the equivalent-candidate rule in the default arm, and (ii) the wrong-example change. At least 6
// fit tasks whose module is called with the task’s own arguments, at least 3 of them with outputs that
// cannot be worked out by hand (`hand: false`: a hash, an encoding, a checksum, an id layout), at least
// 1 with two equivalent packages in the pack (`equivalent`), and 4 tasks with nothing to reuse. A fit
// case’s answer is the served module’s own, run in the module’s realm (harness/gen-fit.mjs); every case
// also passes solutions written from the spec alone (harness/spec-check.mjs) and agrees with the
// published packages, the equivalents included (harness/published-check.mjs).
export const frozen = {
  commit: "ecfc0beea616829334e16930ba0f980b4c386ea7",
  pin: "starter-pack-2026-12-27-2fb50d96a6f4",
  roots: 200,
};

export const tasks = [
  {
    id: "crc32-latin1",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: false,
    equivalent: ["@allex/crc32@1.0.4/lib/crc32.js#crc32"],
    published: {
      "@aegenet/belt-crc32@2.5.4/dist/index.cjs#l": "crc32",
    },
    lib: {
      id: "@aegenet/belt-crc32@2.5.4/dist/index.cjs#l",
      name: "l",
    },
    spec: "Write `export function solve(text: string): number` that returns the CRC-32 checksum of `text` as an unsigned 32-bit integer. Each character is one byte, its character code; every character in the input is at most U+00FF. The checksum is the one zlib, gzip and PNG use: the reflected polynomial 0xEDB88320, an initial value of 0xFFFFFFFF, and a final XOR with 0xFFFFFFFF. The empty string gives 0.",
    referenceGlue: "export function solve(text: string) { return lib.l(text); }",
    cases: [
      {
        args: [""],
        returns: 0,
      },
      {
        args: ["a"],
        returns: 3904355907,
      },
      {
        args: ["abc"],
        returns: 891568578,
      },
      {
        args: ["hello"],
        returns: 907060870,
      },
      {
        args: ["Hello, World!"],
        returns: 3964322768,
      },
      {
        args: ["The quick brown fox jumps over the lazy dog"],
        returns: 1095738169,
      },
      {
        args: ["123456789"],
        returns: 3421780262,
      },
      {
        args: [" "],
        returns: 3916222277,
      },
      {
        args: ["\n"],
        returns: 852952723,
      },
      {
        args: ["café"],
        returns: 2880679963,
      },
      {
        args: ["naïve résumé"],
        returns: 2014423290,
      },
      {
        args: ["ÿþý"],
        returns: 149598061,
      },
      {
        args: [
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ],
        returns: 2943384164,
      },
      {
        args: ["0123456789abcdef"],
        returns: 1757737011,
      },
      {
        args: ['{"k":1}'],
        returns: 481014798,
      },
    ],
  },
  {
    id: "fnv1a32",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: false,
    lib: {
      id: "fnv1a@1.1.1/index.js#hash",
      name: "hash",
    },
    spec: "Write `export function solve(text: string): number` that returns the 32-bit FNV-1a hash of `text` as an unsigned 32-bit integer. Start from the offset basis 2166136261; for each UTF-16 code unit of `text` in order, XOR the code unit into the hash, then multiply by the FNV prime 16777619, modulo 2^32. The empty string gives 2166136261.",
    referenceGlue: "export function solve(text: string) { return lib.hash(text); }",
    cases: [
      {
        args: [""],
        returns: 2166136261,
      },
      {
        args: ["a"],
        returns: 3826002220,
      },
      {
        args: ["b"],
        returns: 3876335077,
      },
      {
        args: ["ab"],
        returns: 1294271946,
      },
      {
        args: ["foobar"],
        returns: 3214735720,
      },
      {
        args: ["hello"],
        returns: 1335831723,
      },
      {
        args: ["Hello"],
        returns: 4116459851,
      },
      {
        args: ["hello world"],
        returns: 3582672807,
      },
      {
        args: ["The quick brown fox"],
        returns: 2924308450,
      },
      {
        args: ["0"],
        returns: 890022063,
      },
      {
        args: ["/api/v1/users"],
        returns: 626657529,
      },
      {
        args: ["café"],
        returns: 856211068,
      },
      {
        args: ["日本"],
        returns: 1610399396,
      },
      {
        args: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
        returns: 3647934341,
      },
    ],
  },
  {
    id: "base64url-utf8",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: false,
    lib: {
      id: "b2a@1.1.2/lib/index.js#btoau",
      name: "btoau",
    },
    spec: 'Write `export function solve(text: string): string` that encodes `text` as base64 of its UTF-8 bytes, in the URL-safe alphabet: `-` in place of `+` and `_` in place of `/`. Keep the `=` padding, so the output\'s length is a multiple of 4. The empty string gives `""`.',
    referenceGlue: "export function solve(text: string) { return lib.btoau(text); }",
    cases: [
      {
        args: [""],
        returns: "",
      },
      {
        args: ["a"],
        returns: "YQ==",
      },
      {
        args: ["ab"],
        returns: "YWI=",
      },
      {
        args: ["abc"],
        returns: "YWJj",
      },
      {
        args: ["hello"],
        returns: "aGVsbG8=",
      },
      {
        args: ["Hello, World!"],
        returns: "SGVsbG8sIFdvcmxkIQ==",
      },
      {
        args: ["héllo"],
        returns: "aMOpbGxv",
      },
      {
        args: ["日本語"],
        returns: "5pel5pys6Kqe",
      },
      {
        args: ["😀"],
        returns: "8J-YgA==",
      },
      {
        args: ["~~~"],
        returns: "fn5-",
      },
      {
        args: ["???"],
        returns: "Pz8_",
      },
      {
        args: [">>>"],
        returns: "Pj4-",
      },
      {
        args: ["a b\tc\n"],
        returns: "YSBiCWMK",
      },
      {
        args: ["€100"],
        returns: "4oKsMTAw",
      },
    ],
  },
  {
    id: "uuid-v1-to-v6",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: false,
    equivalent: ["react-native-uuid@3.0.0/dist/cjs/v1ToV6.js#v1ToV6"],
    lib: {
      id: "uuid@14.0.3/dist-node/v1ToV6.js#v1ToV6",
      name: "v1ToV6",
    },
    spec: "Write `export function solve(uuid: string): string` that converts a version-1 UUID to the version-6 UUID with the same timestamp, clock sequence and node (RFC 9562), returned lowercase in the 8-4-4-4-12 form. A version-1 UUID stores its 60-bit timestamp as `time_low` (8 hex digits), `time_mid` (4) and the low 12 bits of `time_high` after the version digit; version 6 stores the same 60 bits most-significant first: the first 48 bits as the first 12 hex digits (8-4), then the version digit `6`, then the last 12 bits. The last two groups are copied unchanged. Input may be upper or lower case. The input's version digit is not checked: whatever it is, it is replaced by `6`. The nil UUID (all zeros) and the max UUID (all `f`) are converted the same way. Throw an Error unless the input is a UUID in the 8-4-4-4-12 form whose 13th hex digit (the version) is 1 to 8 and whose 17th (the variant) is `8`, `9`, `a` or `b`, or is the nil or max UUID; nothing may come before or after it.",
    referenceGlue: "export function solve(uuid: string) { return lib.v1ToV6(uuid); }",
    cases: [
      {
        args: ["c232ab00-9414-11ec-b3c8-9e6bdeced846"],
        returns: "1ec9414c-232a-6b00-b3c8-9e6bdeced846",
      },
      {
        args: ["C232AB00-9414-11EC-B3C8-9E6BDECED846"],
        returns: "1ec9414c-232a-6b00-b3c8-9e6bdeced846",
      },
      {
        args: ["00000000-0000-1000-8000-000000000000"],
        returns: "00000000-0000-6000-8000-000000000000",
      },
      {
        args: ["5b1ea730-1f02-11ee-be56-0242ac120002"],
        returns: "1ee1f025-b1ea-6730-be56-0242ac120002",
      },
      {
        args: ["ffffffff-ffff-1fff-bfff-ffffffffffff"],
        returns: "ffffffff-ffff-6fff-bfff-ffffffffffff",
      },
      {
        args: ["12345678-9abc-1def-9012-3456789abcde"],
        returns: "def9abc1-2345-6678-9012-3456789abcde",
      },
      {
        args: ["c232ab00-9414-41ec-b3c8-9e6bdeced846"],
        returns: "1ec9414c-232a-6b00-b3c8-9e6bdeced846",
      },
      {
        args: ["00000000-0000-0000-0000-000000000000"],
        returns: "00000000-0000-6000-0000-000000000000",
      },
      {
        args: ["ffffffff-ffff-ffff-ffff-ffffffffffff"],
        returns: "ffffffff-ffff-6fff-ffff-ffffffffffff",
      },
      {
        args: ["not-a-uuid"],
        throws: true,
      },
      {
        args: ["c232ab00-9414-01ec-b3c8-9e6bdeced846"],
        throws: true,
      },
      {
        args: ["c232ab00-9414-11ec-c3c8-9e6bdeced846"],
        throws: true,
      },
      {
        args: ["c232ab009414-11ec-b3c8-9e6bdeced846"],
        throws: true,
      },
      {
        args: [" c232ab00-9414-11ec-b3c8-9e6bdeced846"],
        throws: true,
      },
      {
        args: ["{c232ab00-9414-11ec-b3c8-9e6bdeced846}"],
        throws: true,
      },
      {
        args: [""],
        throws: true,
      },
    ],
  },
  {
    id: "duration-to-ms",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "@lukeed/ms@2.0.2/dist/index.js#parse",
      name: "parse",
    },
    spec: 'Write `export function solve(text: string): number` that converts a duration such as `"2.5 hrs"` to milliseconds. The text is a number (an optional `-`, digits, and an optional fraction such as `.5` or `1.25`), optional spaces, then an optional unit, case-insensitive: `ms`, `msec`, `msecs`, `millisecond` or `milliseconds` (1); `s`, `sec`, `secs`, `second` or `seconds` (1000); `m`, `min`, `mins`, `minute` or `minutes` (60000); `h`, `hr`, `hrs`, `hour` or `hours` (3600000); `d`, `day` or `days` (86400000); `w`, `wk`, `wks`, `week` or `weeks` (604800000); `y`, `yr`, `yrs`, `year` or `years` (365.25 days, 31557600000). With no unit the number is milliseconds. Return the number times the unit, as a JavaScript number.',
    referenceGlue: "export function solve(text: string) { return lib.parse(text); }",
    cases: [
      {
        args: ["100"],
        returns: 100,
      },
      {
        args: ["1s"],
        returns: 1000,
      },
      {
        args: ["1 sec"],
        returns: 1000,
      },
      {
        args: ["2.5 hrs"],
        returns: 9000000,
      },
      {
        args: ["90m"],
        returns: 5400000,
      },
      {
        args: ["1h"],
        returns: 3600000,
      },
      {
        args: ["1d"],
        returns: 86400000,
      },
      {
        args: ["2 weeks"],
        returns: 1209600000,
      },
      {
        args: ["1y"],
        returns: 31557600000,
      },
      {
        args: ["1.5 years"],
        returns: 47336400000,
      },
      {
        args: ["-3 days"],
        returns: -259200000,
      },
      {
        args: ["10 MINUTES"],
        returns: 600000,
      },
      {
        args: ["250ms"],
        returns: 250,
      },
      {
        args: [".5s"],
        returns: 500,
      },
      {
        args: ["3 msecs"],
        returns: 3,
      },
      {
        args: ["1wk"],
        returns: 604800000,
      },
    ],
  },
  {
    id: "ms-to-parts",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "parse-ms@5.0.0/index.js#parseMilliseconds",
      name: "parseMilliseconds",
    },
    spec: "Write `export function solve(ms: number): { days: number; hours: number; minutes: number; seconds: number; milliseconds: number; microseconds: number; nanoseconds: number }` that splits a whole, non-negative number of milliseconds into its parts: `days` is ms / 86400000 rounded down; `hours` (0 to 23), `minutes` (0 to 59), `seconds` (0 to 59) and `milliseconds` (0 to 999) are what remains in each unit, rounded down; `microseconds` and `nanoseconds` are 0 for whole milliseconds. Every key is present, in that order.",
    referenceGlue: "export function solve(ms: number) { return lib.parseMilliseconds(ms); }",
    cases: [
      {
        args: [0],
        returns: {
          days: 0,
          hours: 0,
          minutes: 0,
          seconds: 0,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [1],
        returns: {
          days: 0,
          hours: 0,
          minutes: 0,
          seconds: 0,
          milliseconds: 1,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [999],
        returns: {
          days: 0,
          hours: 0,
          minutes: 0,
          seconds: 0,
          milliseconds: 999,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [1000],
        returns: {
          days: 0,
          hours: 0,
          minutes: 0,
          seconds: 1,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [1337000],
        returns: {
          days: 0,
          hours: 0,
          minutes: 22,
          seconds: 17,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [59999],
        returns: {
          days: 0,
          hours: 0,
          minutes: 0,
          seconds: 59,
          milliseconds: 999,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [60000],
        returns: {
          days: 0,
          hours: 0,
          minutes: 1,
          seconds: 0,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [3600000],
        returns: {
          days: 0,
          hours: 1,
          minutes: 0,
          seconds: 0,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [3661001],
        returns: {
          days: 0,
          hours: 1,
          minutes: 1,
          seconds: 1,
          milliseconds: 1,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [86399999],
        returns: {
          days: 0,
          hours: 23,
          minutes: 59,
          seconds: 59,
          milliseconds: 999,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [86400000],
        returns: {
          days: 1,
          hours: 0,
          minutes: 0,
          seconds: 0,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [90061001],
        returns: {
          days: 1,
          hours: 1,
          minutes: 1,
          seconds: 1,
          milliseconds: 1,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [1234567890],
        returns: {
          days: 14,
          hours: 6,
          minutes: 56,
          seconds: 7,
          milliseconds: 890,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
      {
        args: [604800000],
        returns: {
          days: 7,
          hours: 0,
          minutes: 0,
          seconds: 0,
          milliseconds: 0,
          microseconds: 0,
          nanoseconds: 0,
        },
      },
    ],
  },
  {
    id: "clock-duration",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "format-duration@4.0.0/dist/index.js#formatDuration",
      name: "formatDuration",
    },
    spec: "Write `export function solve(ms: number): string` that formats a duration in milliseconds like a clock. Take the absolute value, rounded toward zero, and split it into days, hours (0 to 23), minutes (0 to 59) and seconds (0 to 59), dropping the milliseconds. With at least one day, write `D:HH:MM:SS`; else with at least one hour, `H:MM:SS`; else `M:SS`. The first number has no padding; every later one has two digits. Put a `-` in front when `ms` is -1000 or less; a duration between -1000 and 0 has no sign.",
    referenceGlue: "export function solve(ms: number) { return lib.formatDuration(ms); }",
    cases: [
      {
        args: [0],
        returns: "0:00",
      },
      {
        args: [999],
        returns: "0:00",
      },
      {
        args: [1000],
        returns: "0:01",
      },
      {
        args: [59999],
        returns: "0:59",
      },
      {
        args: [60000],
        returns: "1:00",
      },
      {
        args: [61000],
        returns: "1:01",
      },
      {
        args: [3599999],
        returns: "59:59",
      },
      {
        args: [3600000],
        returns: "1:00:00",
      },
      {
        args: [3723000],
        returns: "1:02:03",
      },
      {
        args: [86399000],
        returns: "23:59:59",
      },
      {
        args: [86400000],
        returns: "1:00:00:00",
      },
      {
        args: [90061000],
        returns: "1:01:01:01",
      },
      {
        args: [-500],
        returns: "0:00",
      },
      {
        args: [-1000],
        returns: "-0:01",
      },
      {
        args: [-3723000],
        returns: "-1:02:03",
      },
      {
        args: [1500.9],
        returns: "0:01",
      },
    ],
  },
  {
    id: "run-length",
    class: "none",
    size: "small",
    spec: 'Write `export function solve(text: string): string` that run-length encodes `text`: each maximal run of the same character becomes the run\'s length followed by the character, so `"aaabcc"` becomes `"3a1b2c"`. Characters are UTF-16 code units; the empty string gives `""`.',
    referenceScratch:
      "export function solve(text: string) { let out = ''; for (let i = 0; i < text.length; ) { let j = i; while (j < text.length && text[j] === text[i]) j++; out += String(j - i) + text[i]; i = j; } return out; }",
    cases: [
      {
        args: [""],
        returns: "",
      },
      {
        args: ["a"],
        returns: "1a",
      },
      {
        args: ["aaabcc"],
        returns: "3a1b2c",
      },
      {
        args: ["abc"],
        returns: "1a1b1c",
      },
      {
        args: ["aaaaaaaaaaaa"],
        returns: "12a",
      },
      {
        args: ["aabbaa"],
        returns: "2a2b2a",
      },
      {
        args: ["  x  "],
        returns: "2 1x2 ",
      },
      {
        args: ["1112"],
        returns: "3112",
      },
      {
        args: ["zzzzzzzzzzzzzzzzzzzzy"],
        returns: "20z1y",
      },
      {
        args: ["AaAa"],
        returns: "1A1a1A1a",
      },
    ],
  },
  {
    id: "brackets-balanced",
    class: "none",
    size: "small",
    spec: "Write `export function solve(text: string): boolean` that tells whether the brackets `()`, `[]` and `{}` in `text` are balanced: every closing bracket closes the most recent unclosed opening bracket of the same kind, and none is left open at the end. Every other character is ignored.",
    referenceScratch:
      "export function solve(text: string) { const pair: Record<string, string> = { ')': '(', ']': '[', '}': '{' }; const st: string[] = []; for (const ch of text) { if (ch === '(' || ch === '[' || ch === '{') st.push(ch); else if (ch in pair) { if (st.pop() !== pair[ch]) return false; } } return st.length === 0; }",
    cases: [
      {
        args: [""],
        returns: true,
      },
      {
        args: ["()"],
        returns: true,
      },
      {
        args: ["([]{})"],
        returns: true,
      },
      {
        args: ["(]"],
        returns: false,
      },
      {
        args: ["(("],
        returns: false,
      },
      {
        args: ["))"],
        returns: false,
      },
      {
        args: ["a(b[c]d)e"],
        returns: true,
      },
      {
        args: ["{[()()]}"],
        returns: true,
      },
      {
        args: ["{[(])}"],
        returns: false,
      },
      {
        args: ["f(x) = [1, {2}]"],
        returns: true,
      },
      {
        args: ["]["],
        returns: false,
      },
    ],
  },
  {
    id: "spiral-order",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(grid: number[][]): number[]` that lists a rectangular grid's values in clockwise spiral order: along the top row left to right, down the right column, along the bottom row right to left, up the left column, then the same for the grid inside, until every value is listed once. An empty grid, or one whose rows are empty, gives `[]`.",
    referenceScratch:
      "export function solve(grid: number[][]) { const out: number[] = []; if (grid.length === 0 || grid[0].length === 0) return out; let top = 0, bottom = grid.length - 1, left = 0, right = grid[0].length - 1; while (top <= bottom && left <= right) { for (let c = left; c <= right; c++) out.push(grid[top][c]); for (let r = top + 1; r <= bottom; r++) out.push(grid[r][right]); if (top < bottom) for (let c = right - 1; c >= left; c--) out.push(grid[bottom][c]); if (left < right) for (let r = bottom - 1; r > top; r--) out.push(grid[r][left]); top++; bottom--; left++; right--; } return out; }",
    cases: [
      {
        args: [[]],
        returns: [],
      },
      {
        args: [[[]]],
        returns: [],
      },
      {
        args: [[[1]]],
        returns: [1],
      },
      {
        args: [[[1, 2, 3]]],
        returns: [1, 2, 3],
      },
      {
        args: [[[1], [2], [3]]],
        returns: [1, 2, 3],
      },
      {
        args: [
          [
            [1, 2],
            [3, 4],
          ],
        ],
        returns: [1, 2, 4, 3],
      },
      {
        args: [
          [
            [1, 2, 3],
            [4, 5, 6],
            [7, 8, 9],
          ],
        ],
        returns: [1, 2, 3, 6, 9, 8, 7, 4, 5],
      },
      {
        args: [
          [
            [1, 2, 3, 4],
            [5, 6, 7, 8],
            [9, 10, 11, 12],
          ],
        ],
        returns: [1, 2, 3, 4, 8, 12, 11, 10, 9, 5, 6, 7],
      },
      {
        args: [
          [
            [1, 2],
            [3, 4],
            [5, 6],
            [7, 8],
          ],
        ],
        returns: [1, 2, 4, 6, 8, 7, 5, 3],
      },
      {
        args: [
          [
            [1, 2, 3, 4, 5],
            [6, 7, 8, 9, 10],
            [11, 12, 13, 14, 15],
            [16, 17, 18, 19, 20],
            [21, 22, 23, 24, 25],
          ],
        ],
        returns: [
          1, 2, 3, 4, 5, 10, 15, 20, 25, 24, 23, 22, 21, 16, 11, 6, 7, 8, 9, 14, 19, 18, 17, 12, 13,
        ],
      },
    ],
  },
  {
    id: "next-permutation",
    class: "none",
    size: "medium",
    spec: "Write `export function solve(values: number[]): number[]` that returns the next permutation of `values` in lexicographic order, as a new array: find the rightmost position `i` with `values[i] < values[i + 1]`, swap `values[i]` with the rightmost later value greater than it, then reverse everything after position `i`. When there is no such `i` (the values never increase), return them sorted ascending. Values may repeat; the input is not changed.",
    referenceScratch:
      "export function solve(values: number[]) { const a = values.slice(); let i = a.length - 2; while (i >= 0 && a[i] >= a[i + 1]) i--; if (i >= 0) { let j = a.length - 1; while (a[j] <= a[i]) j--; [a[i], a[j]] = [a[j], a[i]]; } let l = i + 1, r = a.length - 1; while (l < r) { [a[l], a[r]] = [a[r], a[l]]; l++; r--; } return a; }",
    cases: [
      {
        args: [[]],
        returns: [],
      },
      {
        args: [[1]],
        returns: [1],
      },
      {
        args: [[1, 2, 3]],
        returns: [1, 3, 2],
      },
      {
        args: [[3, 2, 1]],
        returns: [1, 2, 3],
      },
      {
        args: [[1, 1, 5]],
        returns: [1, 5, 1],
      },
      {
        args: [[1, 3, 2]],
        returns: [2, 1, 3],
      },
      {
        args: [[2, 3, 1]],
        returns: [3, 1, 2],
      },
      {
        args: [[1, 5, 1]],
        returns: [5, 1, 1],
      },
      {
        args: [[5, 4, 7, 5, 3, 2]],
        returns: [5, 5, 2, 3, 4, 7],
      },
      {
        args: [[1, 2, 2, 3, 3]],
        returns: [1, 2, 3, 2, 3],
      },
      {
        args: [[0, 0, 0]],
        returns: [0, 0, 0],
      },
      {
        args: [[4, 1, 3, 2]],
        returns: [4, 2, 1, 3],
      },
    ],
  },
];
