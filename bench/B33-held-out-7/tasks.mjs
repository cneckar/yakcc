// SPDX-License-Identifier: Apache-2.0
// Held-out set 7 (#2347; the steward, #1667 12-30 19:26 to 12-31 14:50): drawn by the written order on the
// refilled pack of 252 roots, by lane:c. 10 fit tasks a pinned module does as asked (6 not by-hand-sized,
// at most two a package; 4 by-hand-sized) and 6 none tasks, every one a near variant of a drawn root. No
// task, module or equivalent of sets 1-6. Each task was written by a fresh subagent given only its root's
// published package and the rule page (README); arguments and answers are B12's tagged values. Every fit
// task is direct but parse-text-patch-hunks, a glue task (the steward, #1667 12-31 15:01).
export const frozen = {
  commit: "8037506a9653c3b808bd4722230ff0efd5d133e5",
  pin: "starter-pack-2026-12-31-8037506a9653",
  roots: 252,
};

export const tasks = [
  {
    id: "parse-semantic-version",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "semver-ts@1.0.3/dist/index.cjs#parse",
      name: "parse",
    },
    spec: 'Write `export function solve(ver: string): { version: string; fullVersion: string; major: number; minor: number; patch: number; prerelease: (string | number)[]; build: string[] } | null` that parses a strict semantic version string (SemVer 2.0.0) and returns its parts, or `null` if the string is not a valid version.\n\nRules:\n- Leading and trailing whitespace is ignored. After that, the string may start with one lowercase `v` placed directly before the major number (no other prefix, no uppercase `V`, no space after the `v`).\n- The core is exactly three dot-separated non-negative decimal integers `MAJOR.MINOR.PATCH`; none may have a leading zero (a lone `0` is fine).\n- An optional prerelease follows a `-`: one or more dot-separated identifiers, each non-empty and made only of ASCII letters, digits and `-`. An identifier made only of digits must not have a leading zero (a lone `0` is fine) and is returned as a number; every other identifier is returned as a string (so `0a` or `00b` stays a string).\n- An optional build metadata part follows a `+` (after the prerelease, if any): one or more dot-separated non-empty identifiers of ASCII letters, digits and `-`. Build identifiers are always returned as strings, and leading zeros are allowed there.\n- Anything else (missing or extra core numbers, empty identifiers, other characters) makes the input invalid: return `null`.\n- `version` is `MAJOR.MINOR.PATCH`, followed by `-` and the prerelease identifiers joined by `.` when there are any; `fullVersion` is `version` followed by `+` and the build identifiers joined by `.` when there are any. Neither includes the `v` or whitespace. `prerelease` and `build` are empty arrays when absent.\n\nExamples:\n- `solve("1.2.3")` returns `{"version":"1.2.3","fullVersion":"1.2.3","major":1,"minor":2,"patch":3,"prerelease":[],"build":[]}`\n- `solve("v1.0.0-alpha.1+build.007")` returns `{"version":"1.0.0-alpha.1","fullVersion":"1.0.0-alpha.1+build.007","major":1,"minor":0,"patch":0,"prerelease":["alpha",1],"build":["build","007"]}`\n- `solve(" \\t2.10.0-rc.1  ")` returns `{"version":"2.10.0-rc.1","fullVersion":"2.10.0-rc.1","major":2,"minor":10,"patch":0,"prerelease":["rc",1],"build":[]}`\n- `solve("01.2.3")` returns `null`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.parse as any)(...a); }",
    cases: [
      {
        args: ["1.2.3"],
        returns: {
          version: "1.2.3",
          fullVersion: "1.2.3",
          major: 1,
          minor: 2,
          patch: 3,
          prerelease: [],
          build: [],
        },
      },
      {
        args: ["v1.0.0-alpha.1+build.007"],
        returns: {
          version: "1.0.0-alpha.1",
          fullVersion: "1.0.0-alpha.1+build.007",
          major: 1,
          minor: 0,
          patch: 0,
          prerelease: ["alpha", 1],
          build: ["build", "007"],
        },
      },
      {
        args: [" \t2.10.0-rc.1  "],
        returns: {
          version: "2.10.0-rc.1",
          fullVersion: "2.10.0-rc.1",
          major: 2,
          minor: 10,
          patch: 0,
          prerelease: ["rc", 1],
          build: [],
        },
      },
      {
        args: ["01.2.3"],
        returns: null,
      },
      {
        args: ["1.2"],
        returns: null,
      },
      {
        args: ["1.2.3-01"],
        returns: null,
      },
      {
        args: ["V1.2.3"],
        returns: null,
      },
      {
        args: ["1.2.3-"],
        returns: null,
      },
      {
        args: ["1.2.3-alpha..1"],
        returns: null,
      },
      {
        args: ["1.2.3.4"],
        returns: null,
      },
      {
        args: ["0.0.0-0"],
        returns: {
          version: "0.0.0-0",
          fullVersion: "0.0.0-0",
          major: 0,
          minor: 0,
          patch: 0,
          prerelease: [0],
          build: [],
        },
      },
      {
        args: ["1.2.3-0a.00b.x-y+exp.sha.5114f85"],
        returns: {
          version: "1.2.3-0a.00b.x-y",
          fullVersion: "1.2.3-0a.00b.x-y+exp.sha.5114f85",
          major: 1,
          minor: 2,
          patch: 3,
          prerelease: ["0a", "00b", "x-y"],
          build: ["exp", "sha", "5114f85"],
        },
      },
      {
        args: ["1.2.3+"],
        returns: null,
      },
      {
        args: ["1.2.3-alpha_beta"],
        returns: null,
      },
      {
        args: ["v 1.2.3"],
        returns: null,
      },
      {
        args: ["=1.2.3"],
        returns: null,
      },
    ],
  },
  {
    id: "extract-normalized-version-from-text",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "semver-ts@1.0.3/dist/index.cjs#coerce",
      name: "coerce",
    },
    spec: 'Write `export function solve(text: string): string | null` that pulls the first version number out of a piece of free text and normalizes it to the form `MAJOR.MINOR.PATCH`.\n\nScan the text from left to right and take the first run of decimal digits (letters or any other non-digit characters may sit right next to it). That run is the major part. If it is immediately followed by `.` and another run of digits, that run is the minor part; if that is in turn immediately followed by `.` and another run of digits, that run is the patch part. Any further `.`-separated numbers, and everything else after the parts taken (such as `-beta`, `+build`, `.x` or other text), are ignored. A missing minor or patch part becomes `0`. Return the three parts joined with `.`.\n\nReturn `null` if the text contains no digit at all. Also return `null` (without looking further in the text) if any of the parts taken has a leading zero, i.e. has more than one digit and starts with `0`; a part that is exactly `0` is fine.\n\nExamples:\n- `solve("v2")` returns `"2.0.0"`\n- `solve("release 1.2.3.4")` returns `"1.2.3"`\n- `solve("1.2.3-beta.1+build.5")` returns `"1.2.3"`\n- `solve("node-v18.07.1")` returns `null`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.coerce as any)(...a); }",
    cases: [
      {
        args: ["v2"],
        returns: "2.0.0",
      },
      {
        args: ["release 1.2.3.4"],
        returns: "1.2.3",
      },
      {
        args: ["1.2.3-beta.1+build.5"],
        returns: "1.2.3",
      },
      {
        args: ["node-v18.07.1"],
        returns: null,
      },
      {
        args: ["no version here"],
        returns: null,
      },
      {
        args: ["Chrome/120.0.6099.109 Safari"],
        returns: "120.0.6099",
      },
      {
        args: ["version 3.x"],
        returns: "3.0.0",
      },
      {
        args: ["build1234"],
        returns: "1234.0.0",
      },
      {
        args: ["42."],
        returns: "42.0.0",
      },
      {
        args: ["0"],
        returns: "0.0.0",
      },
      {
        args: ["1..5"],
        returns: "1.0.0",
      },
      {
        args: ["2.0"],
        returns: "2.0.0",
      },
      {
        args: ["app-10.4b"],
        returns: "10.4.0",
      },
      {
        args: ["007"],
        returns: null,
      },
      {
        args: ["1.2.03"],
        returns: null,
      },
      {
        args: ["x.9.8"],
        returns: "9.8.0",
      },
    ],
  },
  {
    id: "parse-text-patch-hunks",
    class: "fit",
    shape: "glue",
    size: "medium",
    hand: true,
    lib: {
      id: "diff-match-patch-es@2.0.1/dist/index.mjs#patchFromText",
      name: "patchFromText",
    },
    spec: 'Write `export function solve(text: string): { diffs: [number, string][]; start1: number; start2: number; length1: number; length2: number }[]` that parses a text patch made of hunks into a list of hunk objects, one per hunk, in order.\n\nThe text is split on "\\n" into lines. An empty string returns []. Each hunk starts with a header line that must match exactly `@@ -A,B +C,D @@` where A and C are decimal integers and the ",B" and ",D" parts are each optional (e.g. `@@ -7 +8,0 @@`); anything else where a header is expected (including any line that starts with "@" but is not a valid header, and a non-header first line) throws an error.\n\nFrom the header: if B is omitted, start1 = A - 1 and length1 = 1; if B is "0", start1 = A (not decremented) and length1 = 0; otherwise start1 = A - 1 and length1 = B. start2 and length2 come from C and D by the same rule.\n\nEach following line, up to the next line starting with "@" or the end of the text, adds one entry to `diffs` according to its first character: "-" gives [-1, rest], "+" gives [1, rest], " " (a space) gives [0, rest], where rest is the remainder of the line after its first character, %-decoded exactly as JavaScript\'s decodeURI does (so %0A becomes a newline and %C3%A9 becomes "é", but escapes of the reserved characters ; / ? : @ & = + $ , # such as %23 are left as written). An empty line (including the one after a trailing "\\n") is skipped. A line starting with any other character, or one whose escapes decodeURI rejects (e.g. "%E0%A4"), throws an error. Content is not checked against the header\'s lengths.\n\nExamples:\n- `solve("@@ -21,18 +22,17 @@\\n jump\\n-s\\n+ed\\n  over \\n-the\\n+a\\n %0Alaz\\n")` returns `[{"diffs":[[0,"jump"],[-1,"s"],[1,"ed"],[0," over "],[-1,"the"],[1,"a"],[0,"\\nlaz"]],"start1":20,"start2":21,"length1":18,"length2":17}]`\n- `solve("@@ -1 +1,2 @@\\n-a\\n+bc\\n@@ -5,0 +7 @@\\n+x\\n")` returns `[{"diffs":[[-1,"a"],[1,"bc"]],"start1":0,"start2":0,"length1":1,"length2":2},{"diffs":[[1,"x"]],"start1":5,"start2":6,"length1":0,"length2":1}]`\n- `solve("")` returns `[]`\n- `solve("@@ -1,2 +1,2\\n-a\\n+b\\n")` throws',
    referenceGlue:
      "export function solve(...a: any[]) { return JSON.parse(JSON.stringify((lib.patchFromText as any)(...a))); }",
    cases: [
      {
        args: ["@@ -21,18 +22,17 @@\n jump\n-s\n+ed\n  over \n-the\n+a\n %0Alaz\n"],
        returns: [
          {
            diffs: [
              [0, "jump"],
              [-1, "s"],
              [1, "ed"],
              [0, " over "],
              [-1, "the"],
              [1, "a"],
              [0, "\nlaz"],
            ],
            start1: 20,
            start2: 21,
            length1: 18,
            length2: 17,
          },
        ],
      },
      {
        args: ["@@ -1 +1,2 @@\n-a\n+bc\n@@ -5,0 +7 @@\n+x\n"],
        returns: [
          {
            diffs: [
              [-1, "a"],
              [1, "bc"],
            ],
            start1: 0,
            start2: 0,
            length1: 1,
            length2: 2,
          },
          {
            diffs: [[1, "x"]],
            start1: 5,
            start2: 6,
            length1: 0,
            length2: 1,
          },
        ],
      },
      {
        args: [""],
        returns: [],
      },
      {
        args: ["@@ -1,2 +1,2\n-a\n+b\n"],
        throws: true,
      },
      {
        args: ["@@ -3,4 +3,5 @@\n x\n-%25%5B%5D\n+%E2%82%AC caf%C3%A9\n y\n"],
        returns: [
          {
            diffs: [
              [0, "x"],
              [-1, "%[]"],
              [1, "€ café"],
              [0, "y"],
            ],
            start1: 2,
            start2: 2,
            length1: 4,
            length2: 5,
          },
        ],
      },
      {
        args: ["@@ -1,3 +1,3 @@\n a\n-b\n+B\n c"],
        returns: [
          {
            diffs: [
              [0, "a"],
              [-1, "b"],
              [1, "B"],
              [0, "c"],
            ],
            start1: 0,
            start2: 0,
            length1: 3,
            length2: 3,
          },
        ],
      },
      {
        args: ["@@ -10,3 +10,0 @@\n-abc\n"],
        returns: [
          {
            diffs: [[-1, "abc"]],
            start1: 9,
            start2: 10,
            length1: 3,
            length2: 0,
          },
        ],
      },
      {
        args: ["@@ -1,2 +1,3 @@\n a\n\n+b\n\n x"],
        returns: [
          {
            diffs: [
              [0, "a"],
              [1, "b"],
              [0, "x"],
            ],
            start1: 0,
            start2: 0,
            length1: 2,
            length2: 3,
          },
        ],
      },
      {
        args: ["@@ -1 +1 @@\n-a\n*b\n"],
        throws: true,
      },
      {
        args: ["@@ -1 +1 @@\n-%E0%A4\n"],
        throws: true,
      },
      {
        args: ["@@ -1 +1 @@\n-a\n@ oops\n"],
        throws: true,
      },
      {
        args: ["hello"],
        throws: true,
      },
      {
        args: ["@@ -100,7 +100,7 @@\n abc\n-?#&=\n+%3F%23%26\n def\n"],
        returns: [
          {
            diffs: [
              [0, "abc"],
              [-1, "?#&="],
              [1, "%3F%23%26"],
              [0, "def"],
            ],
            start1: 99,
            start2: 99,
            length1: 7,
            length2: 7,
          },
        ],
      },
      {
        args: ["@@ -0,0 +1,3 @@\n+new\n"],
        returns: [
          {
            diffs: [[1, "new"]],
            start1: 0,
            start2: 0,
            length1: 0,
            length2: 3,
          },
        ],
      },
      {
        args: ["@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n- \n+%09\n"],
        returns: [
          {
            diffs: [
              [-1, "a"],
              [1, "b"],
            ],
            start1: 0,
            start2: 0,
            length1: 1,
            length2: 1,
          },
          {
            diffs: [
              [-1, " "],
              [1, "\t"],
            ],
            start1: 8,
            start2: 8,
            length1: 1,
            length2: 1,
          },
        ],
      },
    ],
  },
  {
    id: "encode-lines-as-chars-for-diff",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "diff-match-patch-es@2.0.1/dist/index.mjs#diffLinesToChars",
      name: "diffLinesToChars",
    },
    spec: 'Write `export function solve(text1: string, text2: string): { chars1: string; chars2: string; lineArray: string[] }` that encodes two texts line by line so each distinct line becomes one character, as a preparation step for a line-level diff.\n\nSplit each text into lines: a line runs up to and including its "\\n"; text after the last "\\n" (if any) is a final line without one. Only "\\n" ends a line (a "\\r" stays part of the line), and a line\'s trailing "\\n" is part of it, so "b" and "b\\n" are different lines. An empty text has no lines.\n\nKeep one table `lineArray` shared by both texts. Its entry 0 is always the empty string "" and is never used for a line. Go through text1\'s lines in order and then text2\'s; the first time a distinct line is seen, append it to `lineArray`. Each line is encoded as the single character whose UTF-16 code is that line\'s index in `lineArray` (`String.fromCharCode(index)`), so the first new line is "\\u0001". `chars1` and `chars2` are the encodings of text1 and text2, one character per line, in order. Return `{ chars1, chars2, lineArray }`. Inputs have fewer than 40000 distinct lines.\n\nExamples:\n- `solve("alpha\\nbeta\\nalpha\\n", "beta\\nalpha\\nbeta\\n")` returns `{"chars1":"\\u0001\\u0002\\u0001","chars2":"\\u0002\\u0001\\u0002","lineArray":["","alpha\\n","beta\\n"]}`\n- `solve("a\\nb", "a\\nb\\n")` returns `{"chars1":"\\u0001\\u0002","chars2":"\\u0001\\u0003","lineArray":["","a\\n","b","b\\n"]}`\n- `solve("", "x\\n")` returns `{"chars1":"","chars2":"\\u0001","lineArray":["","x\\n"]}`\n- `solve("\\n\\nfoo\\n\\n", "foo\\n")` returns `{"chars1":"\\u0001\\u0001\\u0002\\u0001","chars2":"\\u0002","lineArray":["","\\n","foo\\n"]}`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.diffLinesToChars as any)(...a); }",
    cases: [
      {
        args: ["alpha\nbeta\nalpha\n", "beta\nalpha\nbeta\n"],
        returns: {
          chars1: "\u0001\u0002\u0001",
          chars2: "\u0002\u0001\u0002",
          lineArray: ["", "alpha\n", "beta\n"],
        },
      },
      {
        args: ["a\nb", "a\nb\n"],
        returns: {
          chars1: "\u0001\u0002",
          chars2: "\u0001\u0003",
          lineArray: ["", "a\n", "b", "b\n"],
        },
      },
      {
        args: ["", "x\n"],
        returns: {
          chars1: "",
          chars2: "\u0001",
          lineArray: ["", "x\n"],
        },
      },
      {
        args: ["\n\nfoo\n\n", "foo\n"],
        returns: {
          chars1: "\u0001\u0001\u0002\u0001",
          chars2: "\u0002",
          lineArray: ["", "\n", "foo\n"],
        },
      },
      {
        args: ["", ""],
        returns: {
          chars1: "",
          chars2: "",
          lineArray: [""],
        },
      },
      {
        args: ["one\ntwo\nthree\n", "one\ntwo\nthree\n"],
        returns: {
          chars1: "\u0001\u0002\u0003",
          chars2: "\u0001\u0002\u0003",
          lineArray: ["", "one\n", "two\n", "three\n"],
        },
      },
      {
        args: ["same", "same"],
        returns: {
          chars1: "\u0001",
          chars2: "\u0001",
          lineArray: ["", "same"],
        },
      },
      {
        args: ["x\ny\nz\n", "z\ny\nx\nw"],
        returns: {
          chars1: "\u0001\u0002\u0003",
          chars2: "\u0003\u0002\u0001\u0004",
          lineArray: ["", "x\n", "y\n", "z\n", "w"],
        },
      },
      {
        args: ["line1\r\nline2\n", "line1\nline2\r\n"],
        returns: {
          chars1: "\u0001\u0002",
          chars2: "\u0003\u0004",
          lineArray: ["", "line1\r\n", "line2\n", "line1\n", "line2\r\n"],
        },
      },
      {
        args: ["  indented\nindented\n", "indented\n  indented\n"],
        returns: {
          chars1: "\u0001\u0002",
          chars2: "\u0002\u0001",
          lineArray: ["", "  indented\n", "indented\n"],
        },
      },
      {
        args: ["a\n", ""],
        returns: {
          chars1: "\u0001",
          chars2: "",
          lineArray: ["", "a\n"],
        },
      },
      {
        args: ["\n", "\n\n\n"],
        returns: {
          chars1: "\u0001",
          chars2: "\u0001\u0001\u0001",
          lineArray: ["", "\n"],
        },
      },
      {
        args: ["p\nq\nr\ns\nt\n", "t\ns\nr\nq\np\nu\n"],
        returns: {
          chars1: "\u0001\u0002\u0003\u0004\u0005",
          chars2: "\u0005\u0004\u0003\u0002\u0001\u0006",
          lineArray: ["", "p\n", "q\n", "r\n", "s\n", "t\n", "u\n"],
        },
      },
    ],
  },
  {
    id: "deep-merge-config-objects",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "@hsworks/deep-merge@0.1.0/dist/index.cjs#deepMerge",
      name: "deepMerge",
    },
    spec: 'Write `export function solve(base: object, override: object, options?: { arrays?: "replace" | "concat" | "union" }): object` that deep-merges `override` into `base` and returns a new object (inputs are not mutated).\n\nRules:\n- Start from `base`\'s keys; then for each key of `override`: if its value is `undefined`, skip it (base\'s value stays); if both sides hold a plain object, merge them recursively by these same rules; if both sides hold an array, combine them by `options.arrays`; otherwise the override value replaces the base value (so `null`, a primitive, or an object replacing a non-object, or an array replacing a non-array, simply replaces).\n- Array strategies (default `"replace"` when `options` or `options.arrays` is omitted): `"replace"` uses the override array; `"concat"` appends the override array to the base array; `"union"` appends and then drops later duplicates, keeping first occurrences. Union compares items by SameValueZero, so objects and arrays compare by identity: two equal-looking object items from the inputs are both kept. Array items are never merged with each other.\n- The keys `"__proto__"`, `"constructor"` and `"prototype"` are dropped at every depth, from both inputs.\n- Throw a `TypeError` if `base` or `override` is not a plain object (e.g. an array or `null`), and a `RangeError` if `options.arrays` is any other string than the three above.\n\nExamples:\n- `solve({ a: { x: 1, y: { p: 1 } }, tags: ["a"] }, { a: { y: { q: 2 }, z: 3 }, tags: ["b", "c"] })` returns `{ a: { x: 1, y: { p: 1, q: 2 }, z: 3 }, tags: ["b", "c"] }`\n- `solve({ tags: ["a", "b"], n: { list: [1] } }, { tags: ["b", "c"], n: { list: [2] } }, { arrays: "concat" })` returns `{ tags: ["a", "b", "b", "c"], n: { list: [1, 2] } }`\n- `solve({ tags: ["a", "b", "a"], ids: [1, 2] }, { tags: ["b", "c"], ids: [2, 3, 1] }, { arrays: "union" })` returns `{ tags: ["a", "b", "c"], ids: [1, 2, 3] }`\n- `solve({ a: 1, b: 2, c: { d: 1 } }, { a: undefined, b: null, c: null, e: undefined })` returns `{ a: 1, b: null, c: null }`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.deepMerge as any)(...a); }",
    cases: [
      {
        args: [
          {
            a: {
              x: 1,
              y: {
                p: 1,
              },
            },
            tags: ["a"],
          },
          {
            a: {
              y: {
                q: 2,
              },
              z: 3,
            },
            tags: ["b", "c"],
          },
        ],
        returns: {
          a: {
            x: 1,
            y: {
              p: 1,
              q: 2,
            },
            z: 3,
          },
          tags: ["b", "c"],
        },
      },
      {
        args: [
          {
            tags: ["a", "b"],
            n: {
              list: [1],
            },
          },
          {
            tags: ["b", "c"],
            n: {
              list: [2],
            },
          },
          {
            arrays: "concat",
          },
        ],
        returns: {
          tags: ["a", "b", "b", "c"],
          n: {
            list: [1, 2],
          },
        },
      },
      {
        args: [
          {
            tags: ["a", "b", "a"],
            ids: [1, 2],
          },
          {
            tags: ["b", "c"],
            ids: [2, 3, 1],
          },
          {
            arrays: "union",
          },
        ],
        returns: {
          tags: ["a", "b", "c"],
          ids: [1, 2, 3],
        },
      },
      {
        args: [
          {
            a: 1,
            b: 2,
            c: {
              d: 1,
            },
          },
          {
            a: {
              $type: "undefined",
            },
            b: null,
            c: null,
            e: {
              $type: "undefined",
            },
          },
        ],
        returns: {
          a: 1,
          b: null,
          c: null,
        },
      },
      {
        args: [
          {
            a: [
              {
                k: 1,
              },
            ],
          },
          {
            a: [
              {
                k: 1,
              },
            ],
          },
          {
            arrays: "union",
          },
        ],
        returns: {
          a: [
            {
              k: 1,
            },
            {
              k: 1,
            },
          ],
        },
      },
      {
        args: [
          {
            a: {
              x: 1,
            },
          },
          {
            a: 5,
          },
        ],
        returns: {
          a: 5,
        },
      },
      {
        args: [
          {
            a: 5,
            b: [1, 2],
          },
          {
            a: {
              x: 1,
            },
            b: {
              0: 9,
            },
          },
        ],
        returns: {
          a: {
            x: 1,
          },
          b: {
            0: 9,
          },
        },
      },
      {
        args: [
          {
            a: {
              x: 1,
            },
            constructor: {
              bad: 1,
            },
            n: {
              prototype: 2,
              ok: 1,
            },
          },
          {
            constructor: {
              evil: true,
            },
            a: {
              prototype: {
                z: 1,
              },
              y: 2,
            },
          },
        ],
        returns: {
          a: {
            x: 1,
            y: 2,
          },
          n: {
            ok: 1,
          },
        },
      },
      {
        args: [
          {
            a: [1, 2],
          },
          {
            a: "str",
          },
          {
            arrays: "concat",
          },
        ],
        returns: {
          a: "str",
        },
      },
      {
        args: [
          {},
          {},
          {
            arrays: "replace",
          },
        ],
        returns: {},
      },
      {
        args: [
          {
            deep: {
              a: {
                b: {
                  c: [1],
                  d: 1,
                },
              },
            },
          },
          {
            deep: {
              a: {
                b: {
                  c: [1, 2],
                  e: 2,
                },
              },
            },
          },
          {
            arrays: "union",
          },
        ],
        returns: {
          deep: {
            a: {
              b: {
                c: [1, 2],
                d: 1,
                e: 2,
              },
            },
          },
        },
      },
      {
        args: [
          {
            a: 1,
          },
          {
            b: 2,
          },
          {
            arrays: "merge",
          },
        ],
        throws: true,
      },
      {
        args: [
          [1],
          {
            b: 2,
          },
        ],
        throws: true,
      },
      {
        args: [
          {
            a: 1,
          },
          null,
        ],
        throws: true,
      },
      {
        args: [
          {
            a: {
              x: 1,
              y: 2,
            },
          },
          {
            a: {
              x: {
                $type: "undefined",
              },
              y: 3,
            },
          },
        ],
        returns: {
          a: {
            x: 1,
            y: 3,
          },
        },
      },
      {
        args: [
          {
            a: [1, [2]],
          },
          {
            a: [[2], 3],
          },
          {
            arrays: "concat",
          },
        ],
        returns: {
          a: [1, [2], [2], 3],
        },
      },
    ],
  },
  {
    id: "describe-cron-schedule-in-english",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "posix-cron-parser@1.0.0/dist/index.js#describeCron",
      name: "describeCron",
    },
    spec: 'Write `export function solve(expression: string): string` that turns a 5-field cron expression into a short English description.\n\n**Validation.** Trim the expression. If it is (case-insensitively) one of the aliases `@yearly`/`@annually` (= `0 0 1 1 *`), `@monthly` (= `0 0 1 * *`), `@weekly` (= `0 0 * * 0`), `@daily`/`@midnight` (= `0 0 * * *`) or `@hourly` (= `0 * * * *`), replace it by that expansion. Split on runs of whitespace; there must be exactly 5 fields: minute (0-59), hour (0-23), day of month (1-31), month (1-12, or the names JAN-DEC in any letter case), day of week (0-7, 0 and 7 both Sunday, or the names SUN-SAT in any letter case). Each field is a comma-separated list of items; an item is `*`, a number `N` or a range `A-B` (A <= B), optionally followed by `/S` with a step S >= 1. Every number must lie within the field\'s bounds. If anything fails, return `"Invalid expression"`.\n\n**Description.** Below, every test compares the field text exactly as written (after alias expansion; not normalized, not case-folded unless said), and "a number" means the field consists of digits only. HH and MM are the hour and minute text left-padded with zeros to at least 2 characters. Apply the first rule that matches; where a field is not mentioned in a rule it must be `*`:\n1. all five fields `*` -> `"Every minute"`\n2. minute starts with `*/` -> `"Every X minutes"`, X = the text after the `/`\n3. minute `0` -> `"Every hour, at minute 0"`\n4. minute `0`, hour `0` -> `"Every day at midnight (00:00)"`\n5. minute `0`, hour `0`, day of month `1` -> `"At midnight on the 1st of every month"`\n6. minute `0`, hour `0`, day of week `0` -> `"At midnight every Sunday"`\n7. minute `0`, hour starts with `*/` -> `"Every X hours, at minute 0"`, X = the text after the `/`\n8. minute and hour numbers -> `"At HH:MM, every day"`\n9. minute and hour numbers, day of week `1-5` or (case-insensitively) `mon-fri` -> `"At HH:MM, Monday through Friday"`\n10. minute and hour numbers, day of week `0,6` or `6,0` -> `"At HH:MM, Saturday and Sunday"`\n11. minute starts with `*/`, hour a number -> `"Every X minutes during hour HH"`, X = the text after the `/`\n12. minute a number -> `"At minute M of every hour"`, M = the minute text as written\n13. minute, hour and day of month numbers -> `"At HH:MM on day D of every month"`, D = the day text as written\n14. otherwise -> `"Runs at minute <m>, hour <h>, day <dom>, month <mon>, weekday <dow>"` with each field\'s text as written.\n\nExamples:\n- `solve("*/15 9 * * *")` returns `"Every 15 minutes during hour 09"`\n- `solve("5 8 * * Mon-Fri")` returns `"At 08:05, Monday through Friday"`\n- `solve("0 0 * * 7")` returns `"Runs at minute 0, hour 0, day *, month *, weekday 7"`\n- `solve("0 24 * * *")` returns `"Invalid expression"`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.describeCron as any)(...a); }",
    cases: [
      {
        args: ["*/15 9 * * *"],
        returns: "Every 15 minutes during hour 09",
      },
      {
        args: ["5 8 * * Mon-Fri"],
        returns: "At 08:05, Monday through Friday",
      },
      {
        args: ["0 0 * * 7"],
        returns: "Runs at minute 0, hour 0, day *, month *, weekday 7",
      },
      {
        args: ["0 24 * * *"],
        returns: "Invalid expression",
      },
      {
        args: ["* * * * *"],
        returns: "Every minute",
      },
      {
        args: ["*/10 * * * *"],
        returns: "Every 10 minutes",
      },
      {
        args: ["0 * * * *"],
        returns: "Every hour, at minute 0",
      },
      {
        args: ["0 0 * * *"],
        returns: "Every day at midnight (00:00)",
      },
      {
        args: ["  @weekly "],
        returns: "At midnight every Sunday",
      },
      {
        args: ["0 */6 * * *"],
        returns: "Every 6 hours, at minute 0",
      },
      {
        args: ["45 7 * * *"],
        returns: "At 07:45, every day",
      },
      {
        args: ["30 22 * * 6,0"],
        returns: "At 22:30, Saturday and Sunday",
      },
      {
        args: ["20 * * * *"],
        returns: "At minute 20 of every hour",
      },
      {
        args: ["0 12 15 * *"],
        returns: "At 12:00 on day 15 of every month",
      },
      {
        args: ["0 0 1 * *"],
        returns: "At midnight on the 1st of every month",
      },
      {
        args: ["@yearly"],
        returns: "Runs at minute 0, hour 0, day 1, month 1, weekday *",
      },
    ],
  },
  {
    id: "domain-to-ascii-punycode",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@magikmaker/email-validator@0.1.0/dist/canonical-CV9twNO3.cjs#toAsciiDomain",
      name: "toAsciiDomain",
    },
    spec: 'Write `export function solve(domain: string): string | null` that turns a domain name as a user typed it (for example the part of an email address after the `@`) into its ASCII form for DNS lookups.\n\nSteps: trim surrounding whitespace, lowercase it, and remove one trailing dot if there is one. If what remains is empty, or contains any whitespace character or any of the characters `/ ? # @ : \\ [ ]`, return `null`. Otherwise return the host name a WHATWG URL parser gives for it (as `new URL("http://" + domain).hostname` does): labels with non-ASCII characters become punycode `xn--` labels, ASCII labels stay as they are (lowercased).\n\nExamples:\n- `solve("Bücher.Example")` returns `"xn--bcher-kva.example"`\n- `solve("Example.COM.")` returns `"example.com"`\n- `solve("  mail.Example.org  ")` returns `"mail.example.org"`\n- `solve("a@b.com")` returns `null`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.toAsciiDomain as any)(...a); }",
    cases: [
      {
        args: ["Bücher.Example"],
        returns: "xn--bcher-kva.example",
      },
      {
        args: ["Example.COM."],
        returns: "example.com",
      },
      {
        args: ["  mail.Example.org  "],
        returns: "mail.example.org",
      },
      {
        args: ["a@b.com"],
        returns: null,
      },
      {
        args: ["пример.рф"],
        returns: "xn--e1afmkfd.xn--p1ai",
      },
      {
        args: ["münchen.de"],
        returns: "xn--mnchen-3ya.de",
      },
      {
        args: ["日本.jp"],
        returns: "xn--wgv71a.jp",
      },
      {
        args: ["xn--bcher-kva.example"],
        returns: "xn--bcher-kva.example",
      },
      {
        args: ["sub.domain.co.uk"],
        returns: "sub.domain.co.uk",
      },
      {
        args: [""],
        returns: null,
      },
      {
        args: ["   "],
        returns: null,
      },
      {
        args: ["foo bar.com"],
        returns: null,
      },
      {
        args: ["example.com:8080"],
        returns: null,
      },
      {
        args: ["user/path.com"],
        returns: null,
      },
    ],
  },
  {
    id: "validate-email-address-with-ip-literals",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@ubuligan/email-validator@1.0.1/dist/index.js#isEmail",
      name: "isEmail",
    },
    spec: 'Write `export function solve(email: string): boolean` that says whether a string is an acceptable email address.\n\nFirst remove leading and trailing whitespace; then the whole remaining string must be `local@domain` with exactly these rules:\n- The local part is either (a) one or more dot-separated pieces, each piece one or more characters none of which is `<`, `>`, `(`, `)`, `[`, `]`, `\\`, `.`, `,`, `;`, `:`, whitespace, `@` or `"` (so no leading, trailing or doubled dots; characters like `+` and `\'` are fine), or (b) a double quote, at least one character of any kind (spaces and `@` included), and a double quote.\n- The domain is either (a) an IPv4 literal in square brackets: four dot-separated decimal numbers, each from 0 to 255, or (b) two or more dot-separated labels, where every label but the last is one or more ASCII letters, digits or hyphens (hyphens allowed anywhere in the label), and the last label is two or more ASCII letters only, with no trailing dot.\nReturn `true` if it matches, `false` otherwise.\n\nExamples:\n- `solve("  John.Doe@example.com ")` returns `true`\n- `solve("user@[123.45.67.89]")` returns `true`\n- `solve("\\"john smith\\"@mail.example.org")` returns `true`\n- `solve("user@[256.1.1.1]")` returns `false`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.isEmail as any)(...a); }",
    cases: [
      {
        args: ["  John.Doe@example.com "],
        returns: true,
      },
      {
        args: ["user@[123.45.67.89]"],
        returns: true,
      },
      {
        args: ['"john smith"@mail.example.org'],
        returns: true,
      },
      {
        args: ["user@[256.1.1.1]"],
        returns: false,
      },
      {
        args: ["a.b.c@sub.domain.co.uk"],
        returns: true,
      },
      {
        args: ["john..doe@example.com"],
        returns: false,
      },
      {
        args: [".john@example.com"],
        returns: false,
      },
      {
        args: ["user@example"],
        returns: false,
      },
      {
        args: ["user@example.c"],
        returns: false,
      },
      {
        args: ["user@-ex-.com"],
        returns: true,
      },
      {
        args: ["user@exa_mple.com"],
        returns: false,
      },
      {
        args: ["jo hn@example.com"],
        returns: false,
      },
      {
        args: ['"a@b"@example.com'],
        returns: true,
      },
      {
        args: ["user@[1.2.3]"],
        returns: false,
      },
      {
        args: ["user@ex.com."],
        returns: false,
      },
      {
        args: ["o'brien+tag@example.io"],
        returns: true,
      },
    ],
  },
  {
    id: "utf8-encode-string-strict",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "uuid@14.0.3/dist-node/v35.js#stringToBytes",
      name: "stringToBytes",
    },
    spec: 'Write `export function solve(str: string): Uint8Array` that returns the UTF-8 encoding of `str` as a new `Uint8Array`, one element per byte. Characters outside the Basic Multilingual Plane (written in JavaScript as a surrogate pair) encode as a single 4-byte sequence. If `str` contains a lone surrogate (a high surrogate U+D800-U+DBFF not followed by a low surrogate, or a low surrogate U+DC00-U+DFFF not preceded by a high one), throw an error instead of substituting a replacement character. The empty string gives an empty array.\n\nExamples:\n- `solve("hi")` returns `new Uint8Array([104, 105])`\n- `solve("\\u00e9")` returns `new Uint8Array([195, 169])`\n- `solve("\\ud83d\\ude00")` returns `new Uint8Array([240, 159, 152, 128])`\n- `solve("\\ud800")` throws',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.stringToBytes as any)(...a); }",
    cases: [
      {
        args: ["hi"],
        returns: {
          $bytes: [104, 105],
        },
      },
      {
        args: ["é"],
        returns: {
          $bytes: [195, 169],
        },
      },
      {
        args: ["😀"],
        returns: {
          $bytes: [240, 159, 152, 128],
        },
      },
      {
        args: ["\ud800"],
        throws: true,
      },
      {
        args: [""],
        returns: {
          $bytes: [],
        },
      },
      {
        args: ["Hello, World!"],
        returns: {
          $bytes: [72, 101, 108, 108, 111, 44, 32, 87, 111, 114, 108, 100, 33],
        },
      },
      {
        args: ["€"],
        returns: {
          $bytes: [226, 130, 172],
        },
      },
      {
        args: ["日本"],
        returns: {
          $bytes: [230, 151, 165, 230, 156, 172],
        },
      },
      {
        args: ["a\u0000b"],
        returns: {
          $bytes: [97, 0, 98],
        },
      },
      {
        args: [""],
        returns: {
          $bytes: [127, 194, 128],
        },
      },
      {
        args: ["￿"],
        returns: {
          $bytes: [239, 191, 191],
        },
      },
      {
        args: ["x😀y"],
        returns: {
          $bytes: [120, 240, 159, 152, 128, 121],
        },
      },
      {
        args: ["\udc00x"],
        throws: true,
      },
      {
        args: ["\ud83d"],
        throws: true,
      },
    ],
  },
  {
    id: "format-bytes-as-uuid-string",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "react-native-uuid@3.0.0/dist/cjs/stringify.js#unsafeStringify",
      name: "unsafeStringify",
    },
    spec: 'Write `export function solve(bytes: Uint8Array, offset?: number): string` that formats 16 bytes as a UUID string. Read the 16 bytes starting at index `offset` (default 0; bytes before it and after the 16th are ignored), write each byte as two lowercase hex digits, and put hyphens after the 4th, 6th, 8th and 10th byte, giving the 8-4-4-4-12 form. Do not check version or variant bits: any 16 bytes are formatted. You may assume `bytes` holds at least `offset + 16` bytes.\n\nExamples:\n- `solve({ "$bytes": [0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8])` returns `"6ba7b810-9dad-11d1-80b4-00c04fd430c8"`\n- `solve({ "$bytes": [0x01, 0x02, 0x03, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x0f, 0xed, 0xcb, 0xa9, 0x87, 0x65, 0x43, 0x21, 0x04], 3)` returns `"12345678-9abc-def0-0fed-cba987654321"`\n- `solve({ "$bytes": [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f])` returns `"00010203-0405-0607-0809-0a0b0c0d0e0f"`\n- `solve({ "$bytes": [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])` returns `"ffffffff-ffff-ffff-ffff-ffffffffffff"`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.unsafeStringify as any)(...a); }",
    cases: [
      {
        args: [
          {
            $bytes: [107, 167, 184, 16, 157, 173, 17, 209, 128, 180, 0, 192, 79, 212, 48, 200],
          },
        ],
        returns: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      },
      {
        args: [
          {
            $bytes: [
              1, 2, 3, 18, 52, 86, 120, 154, 188, 222, 240, 15, 237, 203, 169, 135, 101, 67, 33, 4,
            ],
          },
          3,
        ],
        returns: "12345678-9abc-def0-0fed-cba987654321",
      },
      {
        args: [
          {
            $bytes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
          },
        ],
        returns: "00010203-0405-0607-0809-0a0b0c0d0e0f",
      },
      {
        args: [
          {
            $bytes: [
              255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
            ],
          },
        ],
        returns: "ffffffff-ffff-ffff-ffff-ffffffffffff",
      },
      {
        args: [
          {
            $bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          },
        ],
        returns: "00000000-0000-0000-0000-000000000000",
      },
      {
        args: [
          {
            $bytes: [
              240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255, 0, 1,
              2, 3,
            ],
          },
          2,
        ],
        returns: "f2f3f4f5-f6f7-f8f9-fafb-fcfdfeff0001",
      },
      {
        args: [
          {
            $bytes: [
              16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
              37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
            ],
          },
          16,
        ],
        returns: "20212223-2425-2627-2829-2a2b2c2d2e2f",
      },
      {
        args: [
          {
            $bytes: [
              160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176,
            ],
          },
          1,
        ],
        returns: "a1a2a3a4-a5a6-a7a8-a9aa-abacadaeafb0",
      },
      {
        args: [
          {
            $bytes: [1, 143, 60, 42, 123, 16, 124, 222, 154, 0, 17, 34, 51, 68, 85, 102],
          },
          0,
        ],
        returns: "018f3c2a-7b10-7cde-9a00-112233445566",
      },
      {
        args: [
          {
            $bytes: [
              128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144,
              145, 146, 147, 148, 149, 150, 151,
            ],
          },
          8,
        ],
        returns: "88898a8b-8c8d-8e8f-9091-929394959697",
      },
    ],
  },
  {
    id: "parse-semver-with-optional-minor-patch",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "semver-ts@1.0.3/dist/index.cjs#parse",
        differs:
          'On "1.2" (and any version with the minor or patch left out, such as "  2-rc.0  ") the module returns null instead of the parsed version with the missing parts as 0, e.g. version "1.2.0".',
      },
    ],
    spec: 'Write `export function solve(text: string): { version: string; fullVersion: string; major: number; minor: number; patch: number; prerelease: (string | number)[]; build: string[] } | null` that parses a semantic version string in which the minor and patch numbers may be left out.\n\nIgnore whitespace around the string and allow one optional leading lowercase `v` (no other prefix, such as `=`). The rest has the form `MAJOR[.MINOR[.PATCH]][-PRERELEASE][+BUILD]`: one to three numbers separated by dots, a missing minor or patch counting as 0, and the prerelease and build parts may follow however many numbers are given. MAJOR, MINOR and PATCH are decimal numbers with no leading zeros (`0` itself is fine) and at most 9007199254740991. PRERELEASE is one or more dot-separated non-empty identifiers of letters, digits and `-`; an identifier made only of digits must not have a leading zero and is returned as a number, any other is returned as a string. BUILD is one or more dot-separated non-empty identifiers of letters, digits and `-`, always returned as strings (leading zeros allowed). Anything else (more than three numbers, empty parts, other characters) returns `null`.\n\nThe result has `major`, `minor`, `patch` (numbers), `prerelease` and `build` (arrays, empty when the part is absent), `version` = `"MAJOR.MINOR.PATCH"` with all three numbers, followed by `-` and the prerelease identifiers joined by `.` if there are any, and `fullVersion` = `version` followed by `+` and the build identifiers joined by `.` if there are any.\n\nExamples:\n- `solve("1.2")` returns `{"version":"1.2.0","fullVersion":"1.2.0","major":1,"minor":2,"patch":0,"prerelease":[],"build":[]}`\n- `solve("v1.2.3-beta.1+build.5")` returns `{"version":"1.2.3-beta.1","fullVersion":"1.2.3-beta.1+build.5","major":1,"minor":2,"patch":3,"prerelease":["beta",1],"build":["build","5"]}`\n- `solve("1.02.3")` returns `null`\n- `solve("  2-rc.0  ")` returns `{"version":"2.0.0-rc.0","fullVersion":"2.0.0-rc.0","major":2,"minor":0,"patch":0,"prerelease":["rc",0],"build":[]}`',
    cases: [
      {
        args: ["1.2"],
        returns: {
          version: "1.2.0",
          fullVersion: "1.2.0",
          major: 1,
          minor: 2,
          patch: 0,
          prerelease: [],
          build: [],
        },
      },
      {
        args: ["v1.2.3-beta.1+build.5"],
        returns: {
          version: "1.2.3-beta.1",
          fullVersion: "1.2.3-beta.1+build.5",
          major: 1,
          minor: 2,
          patch: 3,
          prerelease: ["beta", 1],
          build: ["build", "5"],
        },
      },
      {
        args: ["1.02.3"],
        returns: null,
      },
      {
        args: ["  2-rc.0  "],
        returns: {
          version: "2.0.0-rc.0",
          fullVersion: "2.0.0-rc.0",
          major: 2,
          minor: 0,
          patch: 0,
          prerelease: ["rc", 0],
          build: [],
        },
      },
      {
        args: ["1.2.3"],
        returns: {
          version: "1.2.3",
          fullVersion: "1.2.3",
          major: 1,
          minor: 2,
          patch: 3,
          prerelease: [],
          build: [],
        },
      },
      {
        args: ["3"],
        returns: {
          version: "3.0.0",
          fullVersion: "3.0.0",
          major: 3,
          minor: 0,
          patch: 0,
          prerelease: [],
          build: [],
        },
      },
      {
        args: ["v10.0"],
        returns: {
          version: "10.0.0",
          fullVersion: "10.0.0",
          major: 10,
          minor: 0,
          patch: 0,
          prerelease: [],
          build: [],
        },
      },
      {
        args: ["1.2+exp.sha.5114f85"],
        returns: {
          version: "1.2.0",
          fullVersion: "1.2.0+exp.sha.5114f85",
          major: 1,
          minor: 2,
          patch: 0,
          prerelease: [],
          build: ["exp", "sha", "5114f85"],
        },
      },
      {
        args: ["1.2.3-alpha.01"],
        returns: null,
      },
      {
        args: ["1.2.3.4"],
        returns: null,
      },
      {
        args: [""],
        returns: null,
      },
      {
        args: ["1.x"],
        returns: null,
      },
      {
        args: ["0.0.0-0a.x-y+001"],
        returns: {
          version: "0.0.0-0a.x-y",
          fullVersion: "0.0.0-0a.x-y+001",
          major: 0,
          minor: 0,
          patch: 0,
          prerelease: ["0a", "x-y"],
          build: ["001"],
        },
      },
      {
        args: ["=1.2.3"],
        returns: null,
      },
      {
        args: ["1..3"],
        returns: null,
      },
      {
        args: ["9007199254740992.0.0"],
        returns: null,
      },
    ],
    referenceScratch:
      'export function solve(text: string): { version: string; fullVersion: string; major: number; minor: number; patch: number; prerelease: (string | number)[]; build: string[] } | null {\n  if (typeof text !== "string") return null;\n  const m = text.trim().match(/^v?(0|[1-9]\\d*)(?:\\.(0|[1-9]\\d*))?(?:\\.(0|[1-9]\\d*))?(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][a-zA-Z0-9-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][a-zA-Z0-9-]*))*))?(?:\\+([a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*))?$/);\n  if (!m) return null;\n  if (m[3] !== undefined && m[2] === undefined) return null;\n  const major = Number(m[1]);\n  const minor = m[2] === undefined ? 0 : Number(m[2]);\n  const patch = m[3] === undefined ? 0 : Number(m[3]);\n  if (major > Number.MAX_SAFE_INTEGER || minor > Number.MAX_SAFE_INTEGER || patch > Number.MAX_SAFE_INTEGER) return null;\n  const prerelease: (string | number)[] = m[4] ? m[4].split(".").map((id) => (/^[0-9]+$/.test(id) ? Number(id) : id)) : [];\n  const build: string[] = m[5] ? m[5].split(".") : [];\n  let version = `${major}.${minor}.${patch}`;\n  if (prerelease.length) version += `-${prerelease.join(".")}`;\n  const fullVersion = build.length ? `${version}+${build.join(".")}` : version;\n  return { version, fullVersion, major, minor, patch, prerelease, build };\n}',
  },
  {
    id: "parse-literal-char-patch-hunks",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "diff-match-patch-es@2.0.1/dist/index.mjs#patchFromText",
        differs:
          'On `"@@ -1,9 +1,10 @@\\n price \\n-10%\\n+100%\\n"` it throws ("Illegal escape in patch_fromText") because it URI-decodes every line\'s text, instead of returning the literal "10%"/"100%" diffs; likewise it turns a literal `a%20b` into `a b`, and its hunk objects also carry a toString method.',
      },
    ],
    spec: 'Write `export function solve(text: string): { start1: number; length1: number; start2: number; length2: number; diffs: [number, string][] }[]` that parses a character-level patch made of hunks into an array of hunk objects, one per hunk, in order.\n\nEach hunk starts with a header line of exactly the form `@@ -A,B +C,D @@` (nothing before or after it), where A and C are 1-based start positions in the old and new text and B and D are lengths; either `,B` or `,D` may be left out. Convert each side to a 0-based start and a length as follows: if the length is left out, the length is 1 and the start is the number minus 1; if the length is 0, the start is the number as written and the length is 0; otherwise the start is the number minus 1 and the length is as written. (start1/length1 come from the `-` side, start2/length2 from the `+` side.)\n\nThe lines after a header, up to the next line starting with `@`, are the hunk\'s diffs: a line starting with a space is `[0, rest]` (unchanged), `-` is `[-1, rest]` (deleted), `+` is `[1, rest]` (inserted), where rest is everything after that first character, taken literally with no decoding or unescaping of any kind (a `%` or `%20` stays exactly as written). Empty lines are skipped. Lines are separated by `\\n`. An empty input returns `[]`. Throw an error if the input does not start with a valid header, if a line starting with `@` is not a valid header, or if a line starts with any other character.\n\nExamples:\n- `solve("@@ -3 +3 @@\\n-a\\n+b\\n@@ -10,0 +11,2 @@\\n+xy\\n")` returns `[{"start1":2,"length1":1,"start2":2,"length2":1,"diffs":[[-1,"a"],[1,"b"]]},{"start1":10,"length1":0,"start2":10,"length2":2,"diffs":[[1,"xy"]]}]`\n- `solve("@@ -1,9 +1,10 @@\\n price \\n-10%\\n+100%\\n")` returns `[{"start1":0,"length1":9,"start2":0,"length2":10,"diffs":[[0,"price "],[-1,"10%"],[1,"100%"]]}]`\n- `solve("@@ -5,4 +5,6 @@\\n a%20b\\n+ c\\n")` returns `[{"start1":4,"length1":4,"start2":4,"length2":6,"diffs":[[0,"a%20b"],[1," c"]]}]`\n- `solve("diff --git a/x b/x\\n@@ -1 +1 @@\\n-x\\n+y\\n")` throws',
    cases: [
      {
        args: ["@@ -3 +3 @@\n-a\n+b\n@@ -10,0 +11,2 @@\n+xy\n"],
        returns: [
          {
            start1: 2,
            length1: 1,
            start2: 2,
            length2: 1,
            diffs: [
              [-1, "a"],
              [1, "b"],
            ],
          },
          {
            start1: 10,
            length1: 0,
            start2: 10,
            length2: 2,
            diffs: [[1, "xy"]],
          },
        ],
      },
      {
        args: ["@@ -1,9 +1,10 @@\n price \n-10%\n+100%\n"],
        returns: [
          {
            start1: 0,
            length1: 9,
            start2: 0,
            length2: 10,
            diffs: [
              [0, "price "],
              [-1, "10%"],
              [1, "100%"],
            ],
          },
        ],
      },
      {
        args: ["@@ -5,4 +5,6 @@\n a%20b\n+ c\n"],
        returns: [
          {
            start1: 4,
            length1: 4,
            start2: 4,
            length2: 6,
            diffs: [
              [0, "a%20b"],
              [1, " c"],
            ],
          },
        ],
      },
      {
        args: ["diff --git a/x b/x\n@@ -1 +1 @@\n-x\n+y\n"],
        throws: true,
      },
      {
        args: [""],
        returns: [],
      },
      {
        args: ["@@ -1,11 +1,11 @@\n The \n-cat\n+dog\n sat\n"],
        returns: [
          {
            start1: 0,
            length1: 11,
            start2: 0,
            length2: 11,
            diffs: [
              [0, "The "],
              [-1, "cat"],
              [1, "dog"],
              [0, "sat"],
            ],
          },
        ],
      },
      {
        args: ["@@ -1,3 +1,0 @@\n-abc\n"],
        returns: [
          {
            start1: 0,
            length1: 3,
            start2: 1,
            length2: 0,
            diffs: [[-1, "abc"]],
          },
        ],
      },
      {
        args: ["@@ -0,0 +1,5 @@\n+hello"],
        returns: [
          {
            start1: 0,
            length1: 0,
            start2: 0,
            length2: 5,
            diffs: [[1, "hello"]],
          },
        ],
      },
      {
        args: ["@@ -1,2 +1,2 @@\n-%\n+%25\n"],
        returns: [
          {
            start1: 0,
            length1: 2,
            start2: 0,
            length2: 2,
            diffs: [
              [-1, "%"],
              [1, "%25"],
            ],
          },
        ],
      },
      {
        args: ["@@ -1,2 +1,3 @@\n a\n*b\n"],
        throws: true,
      },
      {
        args: ["@@ -1,2 +1,2 @@ context\n-a\n+b\n"],
        throws: true,
      },
      {
        args: ["@@ -20,6 +20,7 @@\n  x\n-\n+y\n\n z\n"],
        returns: [
          {
            start1: 19,
            length1: 6,
            start2: 19,
            length2: 7,
            diffs: [
              [0, " x"],
              [-1, ""],
              [1, "y"],
              [0, "z"],
            ],
          },
        ],
      },
      {
        args: ["@@ -1 +1 @@\n-a\n@ oops\n"],
        throws: true,
      },
      {
        args: ["@@ -7,4 +7,5 @@\n é%E9\n+ü\n"],
        returns: [
          {
            start1: 6,
            length1: 4,
            start2: 6,
            length2: 5,
            diffs: [
              [0, "é%E9"],
              [1, "ü"],
            ],
          },
        ],
      },
    ],
    referenceScratch:
      'export function solve(text: string): { start1: number; length1: number; start2: number; length2: number; diffs: [number, string][] }[] {\n  const hunks: { start1: number; length1: number; start2: number; length2: number; diffs: [number, string][] }[] = [];\n  if (text === "") return hunks;\n  const lines = text.split("\\n");\n  const header = /^@@ -(\\d+)(?:,(\\d+))? \\+(\\d+)(?:,(\\d+))? @@$/;\n  const coord = (start: string, count: string | undefined): [number, number] => {\n    const s = parseInt(start, 10);\n    if (count === undefined) return [s - 1, 1];\n    const n = parseInt(count, 10);\n    return n === 0 ? [s, 0] : [s - 1, n];\n  };\n  let i = 0;\n  while (i < lines.length) {\n    const m = lines[i].match(header);\n    if (!m) throw new Error("Invalid hunk header: " + lines[i]);\n    const [start1, length1] = coord(m[1], m[2]);\n    const [start2, length2] = coord(m[3], m[4]);\n    const hunk = { start1, length1, start2, length2, diffs: [] as [number, string][] };\n    hunks.push(hunk);\n    i++;\n    while (i < lines.length) {\n      const line = lines[i];\n      const sign = line.charAt(0);\n      const body = line.substring(1);\n      if (sign === "@") break;\n      if (sign === "-") hunk.diffs.push([-1, body]);\n      else if (sign === "+") hunk.diffs.push([1, body]);\n      else if (sign === " ") hunk.diffs.push([0, body]);\n      else if (sign !== "") throw new Error("Invalid line marker: " + line);\n      i++;\n    }\n  }\n  return hunks;\n}',
  },
  {
    id: "apply-json-merge-patch",
    class: "none",
    shape: "direct",
    size: "small",
    hand: true,
    near: [
      {
        id: "@hsworks/deep-merge@0.1.0/dist/index.cjs#deepMerge",
        differs:
          'for solve({ title: "Hello", author: { name: "Ann", email: "ann@x.io" } }, { author: { email: null } }) it keeps the key with a null value, returning { title: "Hello", author: { name: "Ann", email: null } } instead of removing email; it also keeps nulls inside a patch object placed over a non-object (returns { a: { b: 1, c: null } } for the fourth example)',
      },
    ],
    spec: 'Write `export function solve(doc: object, patch: object): object` that applies a JSON merge patch (as in RFC 7396) to a JSON object and returns the patched object. Both arguments are plain JSON objects; do not mutate them.\n\nFor each key of `patch`:\n- if its value is `null`, the key is removed from the result (nothing happens if `doc` lacks it);\n- if its value is a plain object, the result\'s value is that patch object applied recursively to the document\'s value at that key, or to an empty object `{}` when the document\'s value is missing or is not a plain object (so `null`s inside it are dropped too);\n- otherwise (a string, number, boolean or array) it replaces the document\'s value; arrays are taken whole, never merged, and their items are left as they are.\n\nKeys of `doc` that `patch` does not mention stay unchanged, including ones whose value is `null` in `doc`. Keep the document\'s keys in their order and append new keys in the patch\'s order.\n\nExamples:\n- `solve({ name: "app", server: { host: "localhost", port: 80 } }, { server: { port: 8080 } })` returns `{ name: "app", server: { host: "localhost", port: 8080 } }`\n- `solve({ title: "Hello", author: { name: "Ann", email: "ann@x.io" } }, { author: { email: null } })` returns `{ title: "Hello", author: { name: "Ann" } }`\n- `solve({ tags: ["a", "b"], n: 1 }, { tags: ["c"] })` returns `{ tags: ["c"], n: 1 }`\n- `solve({ a: 5 }, { a: { b: 1, c: null } })` returns `{ a: { b: 1 } }`',
    cases: [
      {
        args: [
          {
            name: "app",
            server: {
              host: "localhost",
              port: 80,
            },
          },
          {
            server: {
              port: 8080,
            },
          },
        ],
        returns: {
          name: "app",
          server: {
            host: "localhost",
            port: 8080,
          },
        },
      },
      {
        args: [
          {
            title: "Hello",
            author: {
              name: "Ann",
              email: "ann@x.io",
            },
          },
          {
            author: {
              email: null,
            },
          },
        ],
        returns: {
          title: "Hello",
          author: {
            name: "Ann",
          },
        },
      },
      {
        args: [
          {
            tags: ["a", "b"],
            n: 1,
          },
          {
            tags: ["c"],
          },
        ],
        returns: {
          tags: ["c"],
          n: 1,
        },
      },
      {
        args: [
          {
            a: 5,
          },
          {
            a: {
              b: 1,
              c: null,
            },
          },
        ],
        returns: {
          a: {
            b: 1,
          },
        },
      },
      {
        args: [
          {
            a: 1,
            b: 2,
          },
          {},
        ],
        returns: {
          a: 1,
          b: 2,
        },
      },
      {
        args: [
          {},
          {
            x: {
              y: {
                z: true,
              },
            },
          },
        ],
        returns: {
          x: {
            y: {
              z: true,
            },
          },
        },
      },
      {
        args: [
          {
            a: 1,
            b: 2,
            c: 3,
          },
          {
            b: null,
            d: null,
          },
        ],
        returns: {
          a: 1,
          c: 3,
        },
      },
      {
        args: [
          {
            a: {
              b: {
                c: 1,
                d: 2,
              },
            },
          },
          {
            a: {
              b: {
                c: null,
                e: [1, 2],
              },
            },
          },
        ],
        returns: {
          a: {
            b: {
              d: 2,
              e: [1, 2],
            },
          },
        },
      },
      {
        args: [
          {
            a: [1, 2],
            b: "s",
          },
          {
            a: {
              k: 1,
            },
            b: [null],
          },
        ],
        returns: {
          a: {
            k: 1,
          },
          b: [null],
        },
      },
      {
        args: [
          {
            a: {
              x: 1,
            },
          },
          {
            a: "flat",
          },
        ],
        returns: {
          a: "flat",
        },
      },
      {
        args: [
          {
            a: null,
            b: 1,
          },
          {
            c: false,
            d: 0,
            e: "",
          },
        ],
        returns: {
          a: null,
          b: 1,
          c: false,
          d: 0,
          e: "",
        },
      },
      {
        args: [
          {
            a: {
              b: 1,
            },
          },
          {
            a: {
              b: null,
            },
          },
        ],
        returns: {
          a: {},
        },
      },
    ],
    referenceScratch:
      'function isObj(v: unknown): v is Record<string, unknown> {\n  return typeof v === "object" && v !== null && !Array.isArray(v);\n}\nexport function solve(doc: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {\n  const out: Record<string, unknown> = {};\n  for (const k of Object.keys(doc)) out[k] = doc[k];\n  for (const k of Object.keys(patch)) {\n    const v = patch[k];\n    if (v === null) delete out[k];\n    else if (isObj(v)) out[k] = solve(isObj(out[k]) ? (out[k] as Record<string, unknown>) : {}, v);\n    else out[k] = v;\n  }\n  return out;\n}',
  },
  {
    id: "uniform-cron-sentence",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "posix-cron-parser@1.0.0/dist/index.js#describeCron",
        differs:
          'On "0 0 * * *" it returns "Every day at midnight (00:00)" instead of "At 00:00, every day"; on "0 * * * *" it returns "Every hour, at minute 0"; on "0 */2 * * *" it returns "Every 2 hours, at minute 0" instead of the fallback sentence; it also special-cases "0 0 1 * *", "0 0 * * 0", "*/10 9 * * *" and "0 10 * * 0,6".',
      },
    ],
    spec: 'Write `export function solve(expr: string): string` that describes a five-field cron expression (minute, hour, day of month, month, day of week) in English, using one fixed sentence per shape. The expression is always valid, its five fields are separated by single spaces, and each field uses only digits and the characters `*`, `/`, `-` and `,` (no names, no `@` aliases, no leading zeros). Below, "a number" means a field made only of digits, and HH and MM are the hour and minute fields padded with a leading zero to two digits. Apply the first rule that matches, with no special wording for midnight, minute 0, Sundays or any other particular value:\n\n1. All five fields are `*`: return `Every minute`.\n2. Minute is `*/N` (N digits) and the other four are `*`: return `Every N minutes`.\n3. Minute is a number M and the other four are `*`: return `At minute M of every hour`.\n4. Minute and hour are numbers and the other three are `*`: return `At HH:MM, every day`.\n5. Minute, hour and day of month are numbers (day of month D), month and day of week are `*`: return `At HH:MM on day D of every month`.\n6. Minute and hour are numbers, day of month and month are `*`, and day of week is exactly `1-5`: return `At HH:MM, Monday through Friday`.\n7. Anything else: return `Runs at minute <minute>, hour <hour>, day <day of month>, month <month>, weekday <day of week>` with each field copied exactly as written.\n\nExamples:\n- `solve("0 0 * * *")` returns `"At 00:00, every day"`\n- `solve("0 * * * *")` returns `"At minute 0 of every hour"`\n- `solve("*/15 * * * *")` returns `"Every 15 minutes"`\n- `solve("0 */2 * * *")` returns `"Runs at minute 0, hour */2, day *, month *, weekday *"`',
    cases: [
      {
        args: ["0 0 * * *"],
        returns: "At 00:00, every day",
      },
      {
        args: ["0 * * * *"],
        returns: "At minute 0 of every hour",
      },
      {
        args: ["*/15 * * * *"],
        returns: "Every 15 minutes",
      },
      {
        args: ["0 */2 * * *"],
        returns: "Runs at minute 0, hour */2, day *, month *, weekday *",
      },
      {
        args: ["* * * * *"],
        returns: "Every minute",
      },
      {
        args: ["5 9 * * *"],
        returns: "At 09:05, every day",
      },
      {
        args: ["45 * * * *"],
        returns: "At minute 45 of every hour",
      },
      {
        args: ["0 0 1 * *"],
        returns: "At 00:00 on day 1 of every month",
      },
      {
        args: ["30 18 15 * *"],
        returns: "At 18:30 on day 15 of every month",
      },
      {
        args: ["30 9 * * 1-5"],
        returns: "At 09:30, Monday through Friday",
      },
      {
        args: ["0 0 * * 0"],
        returns: "Runs at minute 0, hour 0, day *, month *, weekday 0",
      },
      {
        args: ["*/10 9 * * *"],
        returns: "Runs at minute */10, hour 9, day *, month *, weekday *",
      },
      {
        args: ["0 10 * * 0,6"],
        returns: "Runs at minute 0, hour 10, day *, month *, weekday 0,6",
      },
      {
        args: ["15 14 1 1 *"],
        returns: "Runs at minute 15, hour 14, day 1, month 1, weekday *",
      },
      {
        args: ["0 8 * * 1-5"],
        returns: "At 08:00, Monday through Friday",
      },
      {
        args: ["0,30 * * * *"],
        returns: "Runs at minute 0,30, hour *, day *, month *, weekday *",
      },
    ],
    referenceScratch:
      'export function solve(expr: string): string {\n  const [m, h, dom, mon, dow] = expr.split(" ");\n  const num = (s: string) => /^\\d+$/.test(s);\n  const pad = (s: string) => s.padStart(2, "0");\n  const rest = (a: string[]) => a.every((f) => f === "*");\n  if (rest([m, h, dom, mon, dow])) return "Every minute";\n  if (/^\\*\\/\\d+$/.test(m) && rest([h, dom, mon, dow])) return `Every ${m.slice(2)} minutes`;\n  if (num(m) && rest([h, dom, mon, dow])) return `At minute ${m} of every hour`;\n  if (num(m) && num(h) && mon === "*") {\n    const t = `At ${pad(h)}:${pad(m)}`;\n    if (dom === "*" && dow === "*") return `${t}, every day`;\n    if (num(dom) && dow === "*") return `${t} on day ${dom} of every month`;\n    if (dom === "*" && dow === "1-5") return `${t}, Monday through Friday`;\n  }\n  return `Runs at minute ${m}, hour ${h}, day ${dom}, month ${mon}, weekday ${dow}`;\n}',
  },
  {
    id: "email-domain-to-dns-ascii",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "@magikmaker/email-validator@0.1.0/dist/canonical-CV9twNO3.cjs#toAsciiDomain",
        differs:
          '"mail_server.example.com" and "192.168.0.1" are returned unchanged (the URL host parser accepts the underscore and IPv4 addresses), and it also passes "-bad.com", "a..b.com" and labels over 63 characters instead of returning null',
      },
    ],
    spec: 'Write `export function solve(domain: string): string | null` that turns a mail domain as a user typed it into its ASCII form for DNS, or returns null when the result is not a valid host name.\n\nSteps: trim surrounding whitespace, lowercase the whole string (JavaScript `toLowerCase`), and drop one trailing dot. Split on `.`. Every label that contains a non-ASCII character is replaced by `xn--` followed by the Punycode encoding (RFC 3492) of the label; other labels stay as they are. Then return null unless every label is 1 to 63 characters long, contains only `a`-`z`, `0`-`9` and `-`, and neither starts nor ends with `-`; the last label contains at least one letter (so an IPv4 address is rejected); and the joined result is at most 253 characters long. A single label such as `localhost` is allowed. Otherwise return the labels joined with `.`.\n\nExamples:\n- `solve("Bücher.Example")` returns `"xn--bcher-kva.example"`\n- `solve(" Example.COM. ")` returns `"example.com"`\n- `solve("mail_server.example.com")` returns `null`\n- `solve("192.168.0.1")` returns `null`',
    cases: [
      {
        args: ["Bücher.Example"],
        returns: "xn--bcher-kva.example",
      },
      {
        args: [" Example.COM. "],
        returns: "example.com",
      },
      {
        args: ["mail_server.example.com"],
        returns: null,
      },
      {
        args: ["192.168.0.1"],
        returns: null,
      },
      {
        args: ["пример.рф"],
        returns: "xn--e1afmkfd.xn--p1ai",
      },
      {
        args: ["-bad.com"],
        returns: null,
      },
      {
        args: ["bad-.com"],
        returns: null,
      },
      {
        args: ["a..b.com"],
        returns: null,
      },
      {
        args: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.com"],
        returns: null,
      },
      {
        args: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.com"],
        returns: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.com",
      },
      {
        args: ["例え.テスト"],
        returns: "xn--r8jz45g.xn--zckzah",
      },
      {
        args: ["xn--mnchen-3ya.de"],
        returns: "xn--mnchen-3ya.de",
      },
      {
        args: ["localhost"],
        returns: "localhost",
      },
      {
        args: [
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ],
        returns: null,
      },
      {
        args: [".com"],
        returns: null,
      },
      {
        args: ["ÄRZTE.de"],
        returns: "xn--rzte-koa.de",
      },
    ],
    referenceScratch:
      'export function solve(domain: string): string | null {\n  let s = domain.trim().toLowerCase();\n  if (s.endsWith(".")) s = s.slice(0, -1);\n  if (s === "") return null;\n  const punycode = (input: string): string => {\n    const cps = Array.from(input, (c) => c.codePointAt(0) as number);\n    const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;\n    const digit = (d: number): string => String.fromCharCode(d < 26 ? 97 + d : 22 + d);\n    const adapt = (delta: number, numPoints: number, first: boolean): number => {\n      delta = first ? Math.floor(delta / damp) : delta >> 1;\n      delta += Math.floor(delta / numPoints);\n      let k = 0;\n      while (delta > ((base - tMin) * tMax) >> 1) { delta = Math.floor(delta / (base - tMin)); k += base; }\n      return k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));\n    };\n    let out = cps.filter((c) => c < 0x80).map((c) => String.fromCharCode(c)).join("");\n    const b = out.length;\n    let h = b;\n    if (b > 0) out += "-";\n    let n = 128, delta = 0, bias = 72;\n    while (h < cps.length) {\n      let m = Infinity;\n      for (const c of cps) if (c >= n && c < m) m = c;\n      delta += (m - n) * (h + 1);\n      n = m;\n      for (const c of cps) {\n        if (c < n) delta++;\n        if (c === n) {\n          let q = delta;\n          for (let k = base; ; k += base) {\n            const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;\n            if (q < t) break;\n            out += digit(t + ((q - t) % (base - t)));\n            q = Math.floor((q - t) / (base - t));\n          }\n          out += digit(q);\n          bias = adapt(delta, h + 1, h === b);\n          delta = 0;\n          h++;\n        }\n      }\n      delta++;\n      n++;\n    }\n    return out;\n  };\n  const labels = s.split(".").map((l) => (/[^\\x00-\\x7f]/.test(l) ? "xn--" + punycode(l) : l));\n  for (const l of labels) {\n    if (l.length < 1 || l.length > 63) return null;\n    if (!/^[a-z0-9-]+$/.test(l) || l.startsWith("-") || l.endsWith("-")) return null;\n  }\n  if (!/[a-z]/.test(labels[labels.length - 1])) return null;\n  const result = labels.join(".");\n  return result.length > 253 ? null : result;\n}',
  },
  {
    id: "strict-hostname-email-check",
    class: "none",
    shape: "direct",
    size: "small",
    hand: true,
    near: [
      {
        id: "@ubuligan/email-validator@1.0.1/dist/index.js#isEmail",
        differs:
          '`"user@-example.com"` (a domain label starting with a hyphen) gives true instead of false; it also trims surrounding whitespace, so `" user@example.com"` gives true, and it accepts quoted local parts and `[a.b.c.d]` IP literals',
      },
    ],
    spec: 'Write `export function solve(s: string): boolean` that returns true exactly when the whole string `s` is an email address of the form `local@domain`, under these rules, and false otherwise:\n\n- The string is checked as given: nothing is trimmed, so any leading or trailing whitespace makes it invalid.\n- There is exactly one `@`.\n- The local part is one or more parts separated by single dots; each part is one or more characters from ASCII letters, digits, `_`, `%`, `+` and `-`. So it cannot start or end with a dot or contain two dots in a row, and quoted local parts are not allowed.\n- The domain is two or more labels separated by single dots. Each label is ASCII letters, digits and hyphens, at least one character, and does not begin or end with a hyphen. The last label is ASCII letters only, at least two of them. IP-address literals such as `[1.2.3.4]` are not allowed.\n\nExamples:\n- `solve("john.doe@example.com")` returns `true`\n- `solve("user@-example.com")` returns `false`\n- `solve(" user@example.com")` returns `false`\n- `solve("a..b@example.com")` returns `false`',
    cases: [
      {
        args: ["john.doe@example.com"],
        returns: true,
      },
      {
        args: ["user@-example.com"],
        returns: false,
      },
      {
        args: [" user@example.com"],
        returns: false,
      },
      {
        args: ["a..b@example.com"],
        returns: false,
      },
      {
        args: ["first+tag@mail.example.co.uk"],
        returns: true,
      },
      {
        args: ["user@ex-ample.com"],
        returns: true,
      },
      {
        args: ["user@example-.com"],
        returns: false,
      },
      {
        args: ["user@[123.45.67.89]"],
        returns: false,
      },
      {
        args: ['"john"@example.com'],
        returns: false,
      },
      {
        args: [".john@example.com"],
        returns: false,
      },
      {
        args: ["john.@example.com"],
        returns: false,
      },
      {
        args: ["user@example.c"],
        returns: false,
      },
      {
        args: ["user@exa_mple.com"],
        returns: false,
      },
      {
        args: ["a@b@example.com"],
        returns: false,
      },
      {
        args: ["user@example.com\n"],
        returns: false,
      },
      {
        args: ["x_y%z@a1.io"],
        returns: true,
      },
    ],
    referenceScratch:
      "export function solve(s: string): boolean {\n  return /^[A-Za-z0-9_%+-]+(\\.[A-Za-z0-9_%+-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\\.)+[A-Za-z]{2,}$/.test(s);\n}",
  },
];
