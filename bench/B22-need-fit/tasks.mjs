// SPDX-License-Identifier: Apache-2.0
// B22 need-fit (#2008): narrow needs, each the strict subset of a broad need the corpus has a
// well-known module for (`ceiling`). Written from what people ask for, before looking at which
// roots the registry holds; a task whose narrow root turns out not to exist stays (stage 0 says so).
//   spec      the oracle need-spec an engineer would write for the narrow need (DEC-NEED-SPEC-001)
//   heldOut   cases the spec's examples do not use; a root must pass these too to count
//   ceiling   the broad module of the same family: what "the general thing" costs
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.c2lnbmF0dXJl`;

export const tasks = [
  {
    id: "compare-plain-versions",
    ceiling: { pkg: "semver", name: "satisfies" },
    spec: {
      need: "Compare two plain MAJOR.MINOR.PATCH version strings numerically and return -1, 0 or 1.",
      inputs: [
        { name: "a", type: "string" },
        { name: "b", type: "string" },
      ],
      output: "number",
      effects: [],
      examples: [
        { args: ["1.2.3", "1.10.0"], returns: -1 },
        { args: ["2.0.0", "2.0.0"], returns: 0 },
        { args: ["3.1.0", "3.0.9"], returns: 1 },
      ],
    },
    heldOut: [
      { args: ["0.9.9", "0.10.0"], returns: -1 },
      { args: ["10.0.0", "9.9.9"], returns: 1 },
      { args: ["4.5.6", "4.5.6"], returns: 0 },
      { args: ["1.0.1", "1.0.0"], returns: 1 },
    ],
  },
  {
    id: "is-plain-version",
    ceiling: { pkg: "semver", name: "coerce" },
    spec: {
      need: "Whether a string is exactly a MAJOR.MINOR.PATCH version of non-negative integers without leading zeros.",
      inputs: [{ name: "text", type: "string" }],
      output: "boolean",
      effects: [],
      examples: [
        { args: ["1.2.3"], returns: true },
        { args: ["1.2"], returns: false },
        { args: ["01.2.3"], returns: false },
      ],
    },
    heldOut: [
      { args: ["0.0.0"], returns: true },
      { args: ["1.2.3.4"], returns: false },
      { args: ["a.b.c"], returns: false },
      { args: ["10.20.30"], returns: true },
    ],
  },
  {
    id: "copy-flat-record",
    ceiling: { pkg: "lodash", name: "cloneDeep" },
    spec: {
      need: "Copy a flat record, one level of string keys with primitive values, into a new object.",
      inputs: [{ name: "record", type: "Record<string, string | number | boolean>" }],
      output: "Record<string, string | number | boolean>",
      effects: [],
      examples: [
        { args: [{ a: 1, b: "x" }], returns: { a: 1, b: "x" } },
        { args: [{}], returns: {} },
        { args: [{ k: true }], returns: { k: true } },
      ],
      postconditions: ["(out, v) => out !== v"],
    },
    heldOut: [
      { args: [{ n: 0, s: "" }], returns: { n: 0, s: "" } },
      { args: [{ z: false, y: 2, x: "q" }], returns: { z: false, y: 2, x: "q" } },
    ],
    heldOutPost: ["(out, v) => out !== v"],
  },
  {
    id: "follow-key-path",
    ceiling: { pkg: "lodash", name: "get" },
    spec: {
      need: "Follow an array of keys into nested objects and arrays and return the value found there.",
      inputs: [
        { name: "object", type: "unknown" },
        { name: "keys", type: "string[]" },
      ],
      output: "unknown",
      effects: [],
      examples: [
        { args: [{ a: { b: { c: 5 } } }, ["a", "b", "c"]], returns: 5 },
        { args: [{ x: [10, 20] }, ["x", "1"]], returns: 20 },
        { args: [{ a: { b: 2 } }, ["a"]], returns: { b: 2 } },
      ],
    },
    heldOut: [
      { args: [{ p: { q: "r" } }, ["p", "q"]], returns: "r" },
      { args: [{ l: [{ m: 1 }] }, ["l", "0", "m"]], returns: 1 },
      { args: [{ k: 7 }, ["k"]], returns: 7 },
    ],
  },
  {
    id: "add-days",
    ceiling: { pkg: "date-fns", name: "add" },
    spec: {
      need: "Return a new Date that is a given number of calendar days after a date.",
      inputs: [
        { name: "date", type: "Date" },
        { name: "days", type: "number" },
      ],
      output: "Date",
      effects: ["time"],
      examples: [
        {
          args: [{ $date: "2024-01-31T12:00:00.000Z" }, 1],
          returns: { $date: "2024-02-01T12:00:00.000Z" },
        },
        {
          args: [{ $date: "2023-03-10T12:00:00.000Z" }, 0],
          returns: { $date: "2023-03-10T12:00:00.000Z" },
        },
        {
          args: [{ $date: "2022-06-05T12:00:00.000Z" }, 30],
          returns: { $date: "2022-07-05T12:00:00.000Z" },
        },
      ],
    },
    heldOut: [
      {
        args: [{ $date: "2024-02-28T12:00:00.000Z" }, 2],
        returns: { $date: "2024-03-01T12:00:00.000Z" },
      },
      {
        args: [{ $date: "2021-12-31T12:00:00.000Z" }, 1],
        returns: { $date: "2022-01-01T12:00:00.000Z" },
      },
      {
        args: [{ $date: "2023-07-15T12:00:00.000Z" }, -15],
        returns: { $date: "2023-06-30T12:00:00.000Z" },
      },
    ],
  },
  {
    id: "is-https-url",
    ceiling: { pkg: "validator", name: "isURL" },
    spec: {
      need: "Whether a string is an https URL with a host name.",
      inputs: [{ name: "text", type: "string" }],
      output: "boolean",
      effects: [],
      examples: [
        { args: ["https://example.com/a"], returns: true },
        { args: ["http://example.com"], returns: false },
        { args: ["example.com"], returns: false },
        { args: ["https://"], returns: false },
      ],
    },
    heldOut: [
      { args: ["https://a.b.co/x?y=1"], returns: true },
      { args: ["ftp://example.com"], returns: false },
      { args: ["not a url"], returns: false },
      { args: ["https://sub.example.org"], returns: true },
    ],
  },
  {
    id: "is-digits",
    ceiling: { pkg: "validator", name: "isNumeric" },
    spec: {
      need: "Whether a string is one or more ASCII digits and nothing else.",
      inputs: [{ name: "text", type: "string" }],
      output: "boolean",
      effects: [],
      examples: [
        { args: ["12345"], returns: true },
        { args: ["12a"], returns: false },
        { args: [""], returns: false },
        { args: ["-12"], returns: false },
      ],
    },
    heldOut: [
      { args: ["0"], returns: true },
      { args: ["1.5"], returns: false },
      { args: [" 1"], returns: false },
      { args: ["007"], returns: true },
      // Added after the first run (2026-12-12): without an 8 or a 9 the cases above could not tell
      // decimal digits from octal ones, and validator's isOctal passed them.
      { args: ["8910"], returns: true },
    ],
  },
  {
    id: "is-uuid",
    ceiling: { pkg: "uuid", name: "parse" },
    spec: {
      need: "Whether a string is a UUID in canonical 8-4-4-4-12 hexadecimal form.",
      inputs: [{ name: "text", type: "string" }],
      output: "boolean",
      effects: [],
      examples: [
        { args: ["6ba7b810-9dad-11d1-80b4-00c04fd430c8"], returns: true },
        { args: ["not-a-uuid"], returns: false },
        { args: ["6ba7b810-9dad-11d1-80b4"], returns: false },
      ],
    },
    heldOut: [
      { args: ["f47ac10b-58cc-4372-a567-0e02b2c3d479"], returns: true },
      { args: ["f47ac10b58cc4372a5670e02b2c3d479"], returns: false },
      { args: ["g47ac10b-58cc-4372-a567-0e02b2c3d479"], returns: false },
    ],
  },
  {
    id: "split-plain-row",
    ceiling: { pkg: "csv-parse", name: "parse" },
    spec: {
      need: "Split one comma-separated line that has no quoting into its fields.",
      inputs: [{ name: "line", type: "string" }],
      output: "string[]",
      effects: [],
      examples: [
        { args: ["a,b,c"], returns: ["a", "b", "c"] },
        { args: ["x"], returns: ["x"] },
        { args: ["1,,3"], returns: ["1", "", "3"] },
      ],
    },
    heldOut: [
      { args: ["p,q"], returns: ["p", "q"] },
      { args: [",end"], returns: ["", "end"] },
      { args: ["one two,three"], returns: ["one two", "three"] },
    ],
  },
  {
    id: "decode-jwt-payload",
    ceiling: { pkg: "jsonwebtoken", name: "verify" },
    spec: {
      need: "Decode the payload claims of a JSON Web Token without verifying its signature.",
      inputs: [{ name: "token", type: "string" }],
      output: "Record<string, unknown>",
      effects: [],
      examples: [
        { args: [jwt({ sub: "u1", admin: true })], returns: { sub: "u1", admin: true } },
        { args: [jwt({ n: 5 })], returns: { n: 5 } },
        { args: [jwt({ scope: ["a", "b"] })], returns: { scope: ["a", "b"] } },
      ],
    },
    heldOut: [
      { args: [jwt({ iss: "me", exp: 1700000000 })], returns: { iss: "me", exp: 1700000000 } },
      { args: [jwt({ role: "viewer" })], returns: { role: "viewer" } },
    ],
  },
  {
    id: "base64-byte-length",
    ceiling: { pkg: "base64-js", name: "toByteArray" },
    spec: {
      need: "The number of bytes a base64 string decodes to.",
      inputs: [{ name: "text", type: "string" }],
      output: "number",
      effects: [],
      examples: [
        { args: ["TWFu"], returns: 3 },
        { args: ["TWE="], returns: 2 },
        { args: ["TQ=="], returns: 1 },
      ],
    },
    heldOut: [
      { args: ["aGVsbG8="], returns: 5 },
      { args: ["QUJDREVGRw=="], returns: 7 },
      { args: ["AAAAAAAA"], returns: 6 },
    ],
  },
  {
    id: "format-duration-short",
    ceiling: { pkg: "ms", name: "ms" },
    spec: {
      need: "Format a number of milliseconds as a short duration string such as '2h', '5m' or '1s'.",
      inputs: [{ name: "milliseconds", type: "number" }],
      output: "string",
      effects: [],
      examples: [
        { args: [7200000], returns: "2h" },
        { args: [300000], returns: "5m" },
        { args: [1000], returns: "1s" },
      ],
    },
    heldOut: [
      { args: [86400000], returns: "1d" },
      { args: [500], returns: "500ms" },
      { args: [60000], returns: "1m" },
    ],
  },
  {
    id: "edit-distance",
    ceiling: { pkg: "fastest-levenshtein", name: "closest" },
    spec: {
      need: "The Levenshtein edit distance between two strings.",
      inputs: [
        { name: "a", type: "string" },
        { name: "b", type: "string" },
      ],
      output: "number",
      effects: [],
      examples: [
        { args: ["kitten", "sitting"], returns: 3 },
        { args: ["", "abc"], returns: 3 },
        { args: ["same", "same"], returns: 0 },
      ],
    },
    heldOut: [
      { args: ["flaw", "lawn"], returns: 2 },
      { args: ["a", "b"], returns: 1 },
      { args: ["abc", ""], returns: 3 },
    ],
  },
];
