// SPDX-License-Identifier: MIT
// B22 stage 1 (#2008): one hand-written tight need-spec per task, as B19's specs.mjs: written from
// the task text as a careful engineer states the need, in the task's natural signature. Examples use
// values that are not the held-out cases. For a narrow task the spec states only the narrow need:
// it does not ask for what the broad task adds. Fixed before stage 1 runs.
const U = { $type: "undefined" };

export const specs = {
  "max-satisfying": {
    need: "Return the highest version string in a list that satisfies an npm semver range (caret, tilde, x-ranges, hyphen ranges, ||), or null when none does.",
    inputs: [
      { name: "versions", type: "string[]" },
      { name: "range", type: "string" },
    ],
    output: "string | null",
    effects: [],
    examples: [
      { args: [["3.0.1", "3.4.0", "4.0.0"], "^3.0.0"], returns: "3.4.0" },
      { args: [["0.4.1", "0.5.0"], "~0.4.0"], returns: "0.4.1" },
      { args: [["1.0.0"], ">=2"], returns: null },
    ],
  },
  "compare-versions": {
    need: "Compare two plain major.minor.patch version strings numerically, returning -1, 0 or 1.",
    inputs: [
      { name: "a", type: "string" },
      { name: "b", type: "string" },
    ],
    output: "number",
    effects: [],
    examples: [
      { args: ["3.4.5", "3.4.5"], returns: 0 },
      { args: ["3.4.5", "3.4.12"], returns: -1 },
      { args: ["4.0.0", "3.99.0"], returns: 1 },
    ],
  },
  "deep-clone": {
    need: "Deep-clone a value: nested objects and arrays, Maps, Sets and Dates are copied, never shared with the input.",
    inputs: [{ name: "value", type: "T" }],
    output: "T",
    effects: [],
    examples: [
      { args: [{ x: [3, { y: 4 }] }], returns: { x: [3, { y: 4 }] } },
      { args: [{ s: { $set: ["a"] } }], returns: { s: { $set: ["a"] } } },
    ],
    postconditions: ["(out, v) => out !== v && (!v.x || out.x !== v.x)"],
  },
  "copy-flat-record": {
    need: "Copy a flat record of string, number and boolean values into a new object.",
    inputs: [{ name: "record", type: "Record<string, string | number | boolean>" }],
    output: "Record<string, string | number | boolean>",
    effects: [],
    examples: [
      { args: [{ k: 2, v: "y" }], returns: { k: 2, v: "y" } },
      { args: [{ on: false }], returns: { on: false } },
    ],
    postconditions: ["(out, v) => out !== v"],
  },
  "is-url": {
    need: "Check whether a string is a valid http, https or ftp URL with a host.",
    inputs: [{ name: "text", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["https://b.org/q"], returns: true },
      { args: ["ftp://h.net"], returns: true },
      { args: ["no spaces allowed.com x"], returns: false },
    ],
  },
  "is-https-url": {
    need: "Check whether a string is an https URL with a host; any other scheme, or none, is not.",
    inputs: [{ name: "text", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["https://b.org/q"], returns: true },
      { args: ["http://b.org"], returns: false },
      { args: ["b.org"], returns: false },
    ],
  },
  "parse-csv": {
    need: "Parse CSV text into rows of string fields, with quoted fields holding commas, newlines and doubled quotes.",
    inputs: [{ name: "text", type: "string" }],
    output: "string[][]",
    effects: [],
    examples: [
      {
        args: ["p,q\n3,4"],
        returns: [
          ["p", "q"],
          ["3", "4"],
        ],
      },
      { args: ['"m, n",o'], returns: [["m, n", "o"]] },
    ],
  },
  "split-csv-row": {
    need: "Split one unquoted CSV row into its fields on commas, keeping empty fields and spaces.",
    inputs: [{ name: "line", type: "string" }],
    output: "string[]",
    effects: [],
    examples: [
      { args: ["x,y"], returns: ["x", "y"] },
      { args: ["x,,z"], returns: ["x", "", "z"] },
    ],
  },
  "parse-duration": {
    need: "Parse a human duration string ('3 hours', '2.5d', '-1 week', a bare number as ms) into milliseconds; undefined when it is not a duration.",
    inputs: [{ name: "text", type: "string" }],
    output: "number | undefined",
    effects: [],
    examples: [
      { args: ["3 hours"], returns: 10800000 },
      { args: ["2.5d"], returns: 216000000 },
      { args: ["xyz"], returns: U },
    ],
  },
  "short-duration-ms": {
    need: "Turn a short duration like '30s', '15m' or '4h' into milliseconds.",
    inputs: [{ name: "text", type: "string" }],
    output: "number",
    effects: [],
    examples: [
      { args: ["30s"], returns: 30000 },
      { args: ["15m"], returns: 900000 },
      { args: ["4h"], returns: 14400000 },
    ],
  },
  "parse-iso8601": {
    need: "Parse an ISO 8601 date or date-time string (calendar, week and ordinal dates, optional time with fraction, Z or offset) into a Date.",
    inputs: [{ name: "text", type: "string" }],
    output: "Date",
    effects: ["time"],
    examples: [
      { args: ["2021-W10-3"], returns: { $date: "2021-03-10T00:00:00.000Z" } },
      { args: ["2021-100"], returns: { $date: "2021-04-10T00:00:00.000Z" } },
      { args: ["2021-01-02T03:04:05-01:00"], returns: { $date: "2021-01-02T04:04:05.000Z" } },
    ],
  },
  "parse-ymd": {
    need: "Parse a 'YYYY-MM-DD' date string into a Date at midnight UTC.",
    inputs: [{ name: "text", type: "string" }],
    output: "Date",
    effects: ["time"],
    examples: [
      { args: ["2021-03-04"], returns: { $date: "2021-03-04T00:00:00.000Z" } },
      { args: ["2010-10-10"], returns: { $date: "2010-10-10T00:00:00.000Z" } },
    ],
  },
  "format-date-pattern": {
    need: "Format a Date with a pattern string such as 'yyyy-MM-dd HH:mm' or 'EEE, d MMM yyyy'.",
    inputs: [
      { name: "date", type: "Date" },
      { name: "pattern", type: "string" },
    ],
    output: "string",
    effects: ["time"],
    examples: [
      {
        args: [{ $date: "2021-03-04T05:06:07.000Z" }, "yyyy-MM-dd HH:mm"],
        returns: "2021-03-04 05:06",
      },
      { args: [{ $date: "2021-03-04T05:06:07.000Z" }, "d MMM"], returns: "4 Mar" },
    ],
  },
  "format-ymd": {
    need: "Format a Date as 'YYYY-MM-DD'.",
    inputs: [{ name: "date", type: "Date" }],
    output: "string",
    effects: ["time"],
    examples: [
      { args: [{ $date: "2021-03-04T05:06:07.000Z" }], returns: "2021-03-04" },
      { args: [{ $date: "2010-10-10T00:00:00.000Z" }], returns: "2010-10-10" },
    ],
  },
  "edit-distance": {
    need: "Return the Levenshtein edit distance between two strings.",
    inputs: [
      { name: "a", type: "string" },
      { name: "b", type: "string" },
    ],
    output: "number",
    effects: [],
    examples: [
      { args: ["book", "back"], returns: 2 },
      { args: ["abc", ""], returns: 3 },
    ],
  },
  "within-one-edit": {
    need: "Decide whether two strings are at most one insertion, deletion or substitution apart.",
    inputs: [
      { name: "a", type: "string" },
      { name: "b", type: "string" },
    ],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["dog", "dot"], returns: true },
      { args: ["dog", "dogs"], returns: true },
      { args: ["dog", "cat"], returns: false },
    ],
  },
  "validate-uuid": {
    need: "Check whether a string is a UUID of any version in canonical 8-4-4-4-12 hex form.",
    inputs: [{ name: "text", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["123e4567-e89b-12d3-a456-426614174000"], returns: true },
      { args: ["123e4567e89b12d3a456426614174000"], returns: false },
    ],
  },
  "is-uuid-v4": {
    need: "Check whether a string is a version 4 UUID.",
    inputs: [{ name: "text", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["9b2f1c3e-7a4d-4e8b-9c1a-2b3c4d5e6f70"], returns: true },
      { args: ["123e4567-e89b-12d3-a456-426614174000"], returns: false },
    ],
  },
  "base64-decode": {
    need: "Decode a padded base64 string in the standard or URL-safe alphabet into bytes.",
    inputs: [{ name: "text", type: "string" }],
    output: "Uint8Array",
    effects: [],
    examples: [
      { args: ["aGk="], returns: { $bytes: [104, 105] } },
      { args: ["_-8="], returns: { $bytes: [255, 239] } },
    ],
  },
  "base64-decode-standard": {
    need: "Decode a padded standard-alphabet base64 string into bytes.",
    inputs: [{ name: "text", type: "string" }],
    output: "Uint8Array",
    effects: [],
    examples: [
      { args: ["aGk="], returns: { $bytes: [104, 105] } },
      { args: ["AQID"], returns: { $bytes: [1, 2, 3] } },
    ],
  },
  "json-pointer-get": {
    need: "Get the value at an RFC 6901 JSON pointer in an object ('~1' is '/', '~0' is '~'); undefined when absent.",
    inputs: [
      { name: "doc", type: "object" },
      { name: "pointer", type: "string" },
    ],
    output: "unknown",
    effects: [],
    examples: [
      { args: [{ "p/q": 7 }, "/p~1q"], returns: 7 },
      { args: [{ z: [0, 9] }, "/z/1"], returns: 9 },
      { args: [{ z: 1 }, "/y"], returns: U },
    ],
  },
  "plain-pointer-get": {
    need: "Get the value at a path like '/a/b/0' in an object whose keys hold no '/' or '~'.",
    inputs: [
      { name: "doc", type: "object" },
      { name: "path", type: "string" },
    ],
    output: "unknown",
    effects: [],
    examples: [
      { args: [{ p: { q: 7 } }, "/p/q"], returns: 7 },
      { args: [{ z: [0, 9] }, "/z/1"], returns: 9 },
    ],
  },
  "get-path": {
    need: "Get a nested value by a path string with dots, brackets and quoted keys, returning a default when it resolves to undefined.",
    inputs: [
      { name: "obj", type: "object" },
      { name: "path", type: "string" },
      { name: "fallback", type: "unknown" },
    ],
    output: "unknown",
    effects: [],
    examples: [
      { args: [{ p: [{ q: 7 }] }, "p[0].q"], returns: 7 },
      { args: [{ p: {} }, "p.q", "none"], returns: "none" },
    ],
  },
  "get-two-level": {
    need: "Get obj.a.b for a two-key dotted path like 'a.b'.",
    inputs: [
      { name: "obj", type: "object" },
      { name: "path", type: "string" },
    ],
    output: "unknown",
    effects: [],
    examples: [
      { args: [{ p: { q: 7 } }, "p.q"], returns: 7 },
      { args: [{ p: {} }, "p.q"], returns: U },
    ],
  },
  toposort: {
    need: "Topologically sort the nodes of a directed graph given as [from, to] edges; throw on a cycle.",
    inputs: [{ name: "edges", type: "[string, string][]" }],
    output: "string[]",
    effects: [],
    examples: [
      {
        args: [
          [
            ["p", "q"],
            ["q", "r"],
          ],
        ],
        returns: ["p", "q", "r"],
      },
      {
        args: [
          [
            ["p", "q"],
            ["q", "p"],
          ],
        ],
        throws: true,
      },
    ],
  },
  "has-cycle": {
    need: "Decide whether a directed graph given as [from, to] edges contains a cycle.",
    inputs: [{ name: "edges", type: "[string, string][]" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: [[["p", "q"]]], returns: false },
      {
        args: [
          [
            ["p", "q"],
            ["q", "p"],
          ],
        ],
        returns: true,
      },
    ],
  },
  "to-camel-case": {
    need: "Convert any string to camelCase, splitting words on spaces, hyphens, underscores and case changes.",
    inputs: [{ name: "text", type: "string" }],
    output: "string",
    effects: [],
    examples: [
      { args: ["Hello World"], returns: "helloWorld" },
      { args: ["__HELLO_WORLD__"], returns: "helloWorld" },
    ],
  },
  "kebab-to-camel": {
    need: "Convert a lower-case kebab-case string like 'one-two-three' to camelCase.",
    inputs: [{ name: "text", type: "string" }],
    output: "string",
    effects: [],
    examples: [
      { args: ["one-two-three"], returns: "oneTwoThree" },
      { args: ["one"], returns: "one" },
    ],
  },
  "is-number-string": {
    need: "Check whether a string is a decimal number with an optional sign and fraction.",
    inputs: [{ name: "text", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["-7.25"], returns: true },
      { args: ["7"], returns: true },
      { args: ["7x"], returns: false },
    ],
  },
  "is-digits": {
    need: "Check whether a string is made only of the digits 0-9, at least one.",
    inputs: [{ name: "text", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["9081"], returns: true },
      { args: ["+9"], returns: false },
      { args: ["9.0"], returns: false },
    ],
  },
};
