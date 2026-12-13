// SPDX-License-Identifier: MIT
// B22 need-fit (#2008): task pairs, fixed before any run. Each pair is one family: a broad need and
// a narrow one whose behaviour is a strict subset of it. Tasks are written from what people ask for,
// in the natural signature, and their held-out cases are written by hand from the stated behaviour,
// not taken from any library's output. A pair whose narrow root turns out not to exist stays in the
// corpus: that is a stage 0 result. Nothing is shaved or written to make a task hit.
//
// Values use the B12 tags: { $date }, { $bytes }, { $type: "undefined" }. A case with
// `throws: true` passes when the call throws. `check` (optional) is a function body run with the
// candidate as `fn`; it throws to fail (identity checks a returned value cannot express).
const U = { $type: "undefined" };

export const pairs = [
  {
    family: "semver",
    broad: {
      id: "max-satisfying",
      text: "Given a list of version strings and an npm semver range (caret, tilde, x-ranges, hyphen ranges, ||), return the highest version that satisfies the range, or null. Prereleases only match a range that names a prerelease on the same major.minor.patch.",
      cases: [
        { args: [["1.2.3", "1.2.4", "1.3.0", "2.0.0"], "^1.2.0"], returns: "1.3.0" },
        { args: [["1.2.3", "1.2.4", "1.3.0"], "~1.2.0"], returns: "1.2.4" },
        { args: [["0.1.0", "0.1.5", "0.2.0"], "^0.1.0"], returns: "0.1.5" },
        { args: [["1.0.0", "2.0.0"], ">=3"], returns: null },
        { args: [["1.0.0", "1.5.0", "2.0.0"], "1.0.0 - 1.9.9"], returns: "1.5.0" },
        { args: [["1.0.0", "2.1.0", "3.0.0"], "1.x || 2.x"], returns: "2.1.0" },
        { args: [["1.2.3-beta.1", "1.2.2"], "^1.2.0"], returns: "1.2.2" },
        { args: [["1.2.3-beta.1", "1.2.3-beta.2"], "^1.2.3-beta.1"], returns: "1.2.3-beta.2" },
      ],
    },
    narrow: {
      id: "compare-versions",
      text: "Compare two plain x.y.z version strings numerically: return -1 if the first is lower, 0 if equal, 1 if higher.",
      cases: [
        { args: ["1.2.3", "1.2.3"], returns: 0 },
        { args: ["1.2.3", "1.2.10"], returns: -1 },
        { args: ["2.0.0", "1.9.9"], returns: 1 },
        { args: ["0.0.1", "0.0.0"], returns: 1 },
        { args: ["1.10.0", "1.9.0"], returns: 1 },
        { args: ["10.0.0", "9.0.0"], returns: 1 },
        { args: ["1.0.0", "1.0.1"], returns: -1 },
      ],
    },
  },
  {
    family: "clone",
    broad: {
      id: "deep-clone",
      text: "Deep-clone a value: nested objects and arrays, Maps, Sets and Dates are copied, never shared with the input.",
      cases: [
        { args: [{ a: [1, { b: 2 }], c: "x" }], returns: { a: [1, { b: 2 }], c: "x" } },
        { args: [{ m: { $map: [["k", 1]] } }], returns: { m: { $map: [["k", 1]] } } },
        { args: [{ s: { $set: [1, 2] } }], returns: { s: { $set: [1, 2] } } },
        {
          args: [{ d: { $date: "2020-01-01T00:00:00.000Z" } }],
          returns: { d: { $date: "2020-01-01T00:00:00.000Z" } },
        },
        { args: [[1, [2, [3]]]], returns: [1, [2, [3]]] },
      ],
      check:
        "var o = { a: { b: [1] }, m: new Map([['k', { v: 1 }]]) }; var c = fn(o); if (c === o || c.a === o.a || c.a.b === o.a.b || c.m === o.m || c.m.get('k') === o.m.get('k')) throw new Error('shared');",
    },
    narrow: {
      id: "copy-flat-record",
      text: "Copy a flat record whose values are strings, numbers and booleans into a new object, so changing the copy does not change the original.",
      cases: [
        { args: [{ a: 1, b: "x", c: true }], returns: { a: 1, b: "x", c: true } },
        { args: [{}], returns: {} },
        { args: [{ n: 0, s: "" }], returns: { n: 0, s: "" } },
      ],
      check:
        "var o = { a: 1 }; var c = fn(o); if (c === o) throw new Error('same object'); c.a = 2; if (o.a !== 1) throw new Error('shared');",
    },
  },
  {
    family: "url",
    broad: {
      id: "is-url",
      text: "Is this string a valid http, https or ftp URL with a host (port, path, query and fragment allowed)?",
      cases: [
        { args: ["http://a.com"], returns: true },
        { args: ["https://example.com:8080/x?y=1#z"], returns: true },
        { args: ["ftp://files.example.org/a"], returns: true },
        { args: ["http://"], returns: false },
        { args: ["not a url"], returns: false },
        { args: ["https://exa mple.com"], returns: false },
        { args: ["//example.com"], returns: false },
      ],
    },
    narrow: {
      id: "is-https-url",
      text: "Is this string an https URL with a host? Any other scheme, or none, is not.",
      cases: [
        { args: ["https://a.com"], returns: true },
        { args: ["https://sub.example.org/p"], returns: true },
        { args: ["http://a.com"], returns: false },
        { args: ["ftp://a.com"], returns: false },
        { args: ["https://"], returns: false },
        { args: ["a.com"], returns: false },
      ],
    },
  },
  {
    family: "csv",
    broad: {
      id: "parse-csv",
      text: "Parse CSV text into rows of string fields: quoted fields may hold commas, newlines and doubled quotes; rows end with LF or CRLF; a final newline does not add a row.",
      cases: [
        {
          args: ["a,b\n1,2"],
          returns: [
            ["a", "b"],
            ["1", "2"],
          ],
        },
        { args: ['"x, y",z'], returns: [["x, y", "z"]] },
        { args: ['"he said ""hi""",1'], returns: [['he said "hi"', "1"]] },
        {
          args: ['"a\nb",c\r\nd,e'],
          returns: [
            ["a\nb", "c"],
            ["d", "e"],
          ],
        },
        { args: ["a,b\n"], returns: [["a", "b"]] },
        { args: ["a,,b"], returns: [["a", "", "b"]] },
      ],
    },
    narrow: {
      id: "split-csv-row",
      text: "Split one CSV row with no quoting into its fields on commas, keeping empty fields and spaces as they are.",
      cases: [
        { args: ["a,b,c"], returns: ["a", "b", "c"] },
        { args: ["a,,c"], returns: ["a", "", "c"] },
        { args: ["single"], returns: ["single"] },
        { args: [" a, b"], returns: [" a", " b"] },
      ],
    },
  },
  {
    family: "duration",
    broad: {
      id: "parse-duration",
      text: "Parse a human duration string into milliseconds: units from ms to years, short and long names ('2 days', '1.5h', '10 minutes'), negatives, and a bare number as ms. Return undefined for text that is not a duration.",
      cases: [
        { args: ["2 days"], returns: 172800000 },
        { args: ["1.5h"], returns: 5400000 },
        { args: ["100"], returns: 100 },
        { args: ["-3 weeks"], returns: -1814400000 },
        { args: ["1y"], returns: 31557600000 },
        { args: ["10 minutes"], returns: 600000 },
        { args: ["abc"], returns: U },
      ],
    },
    narrow: {
      id: "short-duration-ms",
      text: "Turn a short duration like '10s', '5m' or '2h' (whole number, one unit letter s, m or h) into milliseconds.",
      cases: [
        { args: ["10s"], returns: 10000 },
        { args: ["5m"], returns: 300000 },
        { args: ["2h"], returns: 7200000 },
        { args: ["0s"], returns: 0 },
      ],
    },
  },
  {
    family: "iso-date",
    broad: {
      id: "parse-iso8601",
      text: "Parse an ISO 8601 string into a Date: calendar, week and ordinal dates, an optional time with fraction, and Z or an offset; an invalid string gives an Invalid Date. Times without an offset are UTC.",
      cases: [
        { args: ["2023-05-06T07:08:09Z"], returns: { $date: "2023-05-06T07:08:09.000Z" } },
        { args: ["2023-05-06T07:08:09.5+02:00"], returns: { $date: "2023-05-06T05:08:09.500Z" } },
        { args: ["2023-W01-1"], returns: { $date: "2023-01-02T00:00:00.000Z" } },
        { args: ["2023-032"], returns: { $date: "2023-02-01T00:00:00.000Z" } },
        { args: ["2023-05-06"], returns: { $date: "2023-05-06T00:00:00.000Z" } },
        { args: ["nope"], returns: { $date: "Invalid" } },
      ],
    },
    narrow: {
      id: "parse-ymd",
      text: "Parse a 'YYYY-MM-DD' date string into a Date at midnight UTC.",
      cases: [
        { args: ["2023-05-06"], returns: { $date: "2023-05-06T00:00:00.000Z" } },
        { args: ["2000-02-29"], returns: { $date: "2000-02-29T00:00:00.000Z" } },
        { args: ["1999-12-31"], returns: { $date: "1999-12-31T00:00:00.000Z" } },
      ],
    },
  },
  {
    family: "date-format",
    broad: {
      id: "format-date-pattern",
      text: "Format a Date with a pattern string (yyyy, MM, dd, d, do, HH, h, mm, ss, a, EEE, MMM, MMMM, quoted literal text), in UTC.",
      cases: [
        {
          args: [{ $date: "2023-05-06T07:08:09.000Z" }, "yyyy-MM-dd HH:mm:ss"],
          returns: "2023-05-06 07:08:09",
        },
        {
          args: [{ $date: "2023-05-06T07:08:09.000Z" }, "EEE, d MMM yyyy"],
          returns: "Sat, 6 May 2023",
        },
        { args: [{ $date: "2023-05-06T07:08:09.000Z" }, "do 'of' MMMM"], returns: "6th of May" },
        { args: [{ $date: "2023-05-06T07:08:09.000Z" }, "h:mm a"], returns: "7:08 AM" },
      ],
    },
    narrow: {
      id: "format-ymd",
      text: "Format a Date as 'YYYY-MM-DD' in UTC.",
      cases: [
        { args: [{ $date: "2023-05-06T07:08:09.000Z" }], returns: "2023-05-06" },
        { args: [{ $date: "1999-12-31T23:59:59.000Z" }], returns: "1999-12-31" },
        { args: [{ $date: "2000-02-29T00:00:00.000Z" }], returns: "2000-02-29" },
      ],
    },
  },
  {
    family: "edit-distance",
    broad: {
      id: "edit-distance",
      text: "Return the Levenshtein edit distance between two strings.",
      cases: [
        { args: ["kitten", "sitting"], returns: 3 },
        { args: ["", "abc"], returns: 3 },
        { args: ["flaw", "lawn"], returns: 2 },
        { args: ["same", "same"], returns: 0 },
      ],
    },
    narrow: {
      id: "within-one-edit",
      text: "Are two strings at most one insertion, deletion or substitution apart?",
      cases: [
        { args: ["cat", "cut"], returns: true },
        { args: ["cat", "cats"], returns: true },
        { args: ["cat", "cat"], returns: true },
        { args: ["cat", "dog"], returns: false },
        { args: ["ab", "ba"], returns: false },
        { args: ["", "a"], returns: true },
      ],
    },
  },
  {
    family: "uuid",
    broad: {
      id: "validate-uuid",
      text: "Is this string a UUID of any version, in the canonical 8-4-4-4-12 hex form (the nil UUID included)?",
      cases: [
        { args: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"], returns: true },
        { args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479"], returns: true },
        { args: ["00000000-0000-0000-0000-000000000000"], returns: true },
        { args: ["not-a-uuid"], returns: false },
        { args: ["f47ac10b58cc4372a5670e02b2c3d479"], returns: false },
      ],
    },
    narrow: {
      id: "is-uuid-v4",
      text: "Is this string a version 4 UUID?",
      cases: [
        { args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479"], returns: true },
        { args: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"], returns: false },
        { args: ["00000000-0000-0000-0000-000000000000"], returns: false },
        { args: ["not-a-uuid"], returns: false },
      ],
    },
  },
  {
    family: "base64",
    broad: {
      id: "base64-decode",
      text: "Decode a padded base64 string, in the standard or the URL-safe alphabet, into bytes.",
      cases: [
        { args: ["aGVsbG8="], returns: { $bytes: [104, 101, 108, 108, 111] } },
        { args: ["+/8="], returns: { $bytes: [251, 255] } },
        { args: ["-_8="], returns: { $bytes: [251, 255] } },
        { args: ["AA=="], returns: { $bytes: [0] } },
      ],
    },
    narrow: {
      id: "base64-decode-standard",
      text: "Decode a padded base64 string in the standard alphabet into bytes.",
      cases: [
        { args: ["aGVsbG8="], returns: { $bytes: [104, 101, 108, 108, 111] } },
        { args: ["AA=="], returns: { $bytes: [0] } },
        { args: [""], returns: { $bytes: [] } },
      ],
    },
  },
  {
    family: "json-pointer",
    broad: {
      id: "json-pointer-get",
      text: "Get the value at an RFC 6901 JSON pointer in an object: '~1' is '/', '~0' is '~', array indices, '' is the whole document; undefined when absent.",
      cases: [
        { args: [{ "a/b": [1, 2] }, "/a~1b/1"], returns: 2 },
        { args: [{ "m~n": 3 }, "/m~0n"], returns: 3 },
        { args: [{ a: 1 }, ""], returns: { a: 1 } },
        { args: [{ a: { b: null } }, "/a/b"], returns: null },
        { args: [{ a: 1 }, "/x"], returns: U },
      ],
    },
    narrow: {
      id: "plain-pointer-get",
      text: "Get the value at a path like '/a/b/0' in an object, where the keys hold no '/' or '~'.",
      cases: [
        { args: [{ a: { b: 2 } }, "/a/b"], returns: 2 },
        { args: [{ a: [5, 6] }, "/a/1"], returns: 6 },
        { args: [{ a: 1 }, "/a"], returns: 1 },
      ],
    },
  },
  {
    family: "object-path",
    broad: {
      id: "get-path",
      text: "Get a nested value by a path string with dots, brackets and quoted keys ('a[0].b.c', \"['x.y']\"), returning a default when the path resolves to undefined.",
      cases: [
        { args: [{ a: [{ b: { c: 3 } }] }, "a[0].b.c"], returns: 3 },
        { args: [{ a: {} }, "a.b.c", "d"], returns: "d" },
        { args: [{ "x.y": 1 }, "['x.y']"], returns: 1 },
        { args: [{ a: [1, 2] }, "a[1]"], returns: 2 },
        { args: [{ a: { b: 0 } }, "a.b", 5], returns: 0 },
      ],
    },
    narrow: {
      id: "get-two-level",
      text: "Get obj.a.b for a two-key dotted path like 'a.b'; undefined when either is missing.",
      cases: [
        { args: [{ a: { b: 1 } }, "a.b"], returns: 1 },
        { args: [{ a: { b: { c: 2 } } }, "a.b"], returns: { c: 2 } },
        { args: [{ a: {} }, "a.b"], returns: U },
      ],
    },
  },
  {
    family: "graph",
    broad: {
      id: "toposort",
      text: "Topologically sort the nodes of a directed graph given as [from, to] edges; throw when the graph has a cycle.",
      cases: [
        {
          args: [
            [
              ["a", "b"],
              ["b", "c"],
            ],
          ],
          returns: ["a", "b", "c"],
        },
        {
          args: [
            [
              ["x", "y"],
              ["y", "z"],
              ["x", "z"],
            ],
          ],
          returns: ["x", "y", "z"],
        },
        {
          args: [
            [
              ["a", "b"],
              ["b", "a"],
            ],
          ],
          throws: true,
        },
      ],
    },
    narrow: {
      id: "has-cycle",
      text: "Does a directed graph given as [from, to] edges contain a cycle?",
      cases: [
        {
          args: [
            [
              ["a", "b"],
              ["b", "c"],
            ],
          ],
          returns: false,
        },
        {
          args: [
            [
              ["a", "b"],
              ["b", "a"],
            ],
          ],
          returns: true,
        },
        {
          args: [
            [
              ["a", "b"],
              ["b", "c"],
              ["c", "a"],
            ],
          ],
          returns: true,
        },
        { args: [[]], returns: false },
      ],
    },
  },
  {
    family: "case",
    broad: {
      id: "to-camel-case",
      text: "Convert any string to camelCase: words split on spaces, hyphens, underscores and case changes, acronyms lower-cased.",
      cases: [
        { args: ["Foo Bar"], returns: "fooBar" },
        { args: ["--foo-bar--"], returns: "fooBar" },
        { args: ["__FOO_BAR__"], returns: "fooBar" },
        { args: ["fooBar baz"], returns: "fooBarBaz" },
        { args: ["XMLHttpRequest"], returns: "xmlHttpRequest" },
      ],
    },
    narrow: {
      id: "kebab-to-camel",
      text: "Convert a lower-case kebab-case string like 'foo-bar-baz' to camelCase.",
      cases: [
        { args: ["foo-bar-baz"], returns: "fooBarBaz" },
        { args: ["foo"], returns: "foo" },
        { args: ["a-b"], returns: "aB" },
      ],
    },
  },
  {
    family: "number-string",
    broad: {
      id: "is-number-string",
      text: "Is this string a decimal number: optional sign, digits with an optional fraction?",
      cases: [
        { args: ["3.14"], returns: true },
        { args: ["-2"], returns: true },
        { args: ["+1.5"], returns: true },
        { args: ["42"], returns: true },
        { args: ["abc"], returns: false },
        { args: [""], returns: false },
        { args: ["1.2.3"], returns: false },
      ],
    },
    narrow: {
      id: "is-digits",
      text: "Is this string made only of the digits 0-9 (at least one)?",
      cases: [
        { args: ["123"], returns: true },
        { args: ["007"], returns: true },
        // Added after stage 0's first run: without a digit 8 or 9, validator's isOctal passed.
        // A correction to the held-out cases (it admitted a wrong root), stated on #2008.
        { args: ["189"], returns: true },
        { args: [""], returns: false },
        { args: ["12a"], returns: false },
        { args: ["-1"], returns: false },
        { args: ["1.0"], returns: false },
      ],
    },
  },
];

/** Every task, flattened, with its pair and side. */
export const tasks = pairs.flatMap((p) => [
  { ...p.broad, family: p.family, side: "broad" },
  { ...p.narrow, family: p.family, side: "narrow" },
]);
