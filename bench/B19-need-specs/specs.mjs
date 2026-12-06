// SPDX-License-Identifier: MIT
// B19 oracle need-specs (#1854): one hand-written need-spec per B14 task, for the part of the task
// a module would do. Written from the task text, as a careful engineer would state the need: the
// natural signature, example calls with values not taken from the held-out cases, postconditions
// where a result's value cannot say what matters (identity, mutation). They are not tuned to the
// target module's API: where the natural statement differs from it (md5 over bytes, base64 to a
// Uint8Array, isURL's options), the spec says what the task says, and a miss is reported.
const DNS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const URL_NS = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";

export const specs = {
  "best-compatible-version": {
    need: "Return the highest version string in a list that satisfies an npm semver range (caret, tilde, x-ranges, hyphen ranges, ||), or null when none does.",
    inputs: [
      { name: "versions", type: "string[]" },
      { name: "range", type: "string" },
    ],
    output: "string | null",
    effects: [],
    examples: [
      { args: [["2.0.1", "2.3.0", "3.0.0"], "^2.0.0"], returns: "2.3.0" },
      { args: [["0.4.1", "0.5.0"], "~0.4.0"], returns: "0.4.1" },
      { args: [["1.0.0"], ">=2"], returns: null },
    ],
  },
  "range-within-range": {
    need: "Decide whether every version matched by one npm semver range is also matched by another range: is range A a subset of range B.",
    inputs: [
      { name: "sub", type: "string" },
      { name: "sup", type: "string" },
    ],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["~2.3.0", "^2.0.0"], returns: true },
      { args: ["^2.0.0", "~2.3.0"], returns: false },
      { args: [">=3.0.0", "^3.0.0"], returns: false },
    ],
  },
  "sort-iso-timestamps": {
    need: "Parse an ISO 8601 date or date-time string (calendar, week and ordinal dates, optional time with fraction, optional Z or offset) into a Date.",
    inputs: [{ name: "text", type: "string" }],
    output: "Date",
    effects: ["time"],
    examples: [
      { args: ["2023-W01-1"], returns: { $date: "2023-01-02T00:00:00.000Z" } },
      { args: ["2023-032"], returns: { $date: "2023-02-01T00:00:00.000Z" } },
      { args: ["2023-05-06T07:08:09.5+02:00"], returns: { $date: "2023-05-06T05:08:09.500Z" } },
    ],
  },
  "deep-copy": {
    need: "Deep-copy a value: nested objects and arrays, Maps, Sets, Dates and typed arrays are copied, never shared with the input.",
    inputs: [{ name: "value", type: "T" }],
    output: "T",
    effects: [],
    examples: [
      { args: [{ a: [1, { b: 2 }], c: "x" }] },
      { args: [{ m: { $map: [["k", { v: 1 }]] }, s: { $set: [1, 2] } }] },
      { args: [{ d: { $date: "2020-01-01T00:00:00.000Z" }, t: { $bytes: [1, 2] } }] },
    ],
    postconditions: [
      "(out, v) => out !== v && Object.keys(out).length === Object.keys(v).length",
      "(out, v) => Object.keys(v).every((k) => typeof v[k] !== 'object' || v[k] === null || (out[k] !== v[k] && out[k] && out[k].constructor === v[k].constructor))",
      "(out, v) => !Array.isArray(v.a) || (out.a[1] !== v.a[1] && out.a[1].b === v.a[1].b)",
      "(out, v) => !(v.m instanceof Map) || (out.m.get('k') !== v.m.get('k') && out.m.get('k').v === 1 && out.s.size === 2)",
      "(out, v) => !(v.d instanceof Date) || (out.d.getTime() === v.d.getTime() && out.t[1] === 2)",
    ],
  },
  "apply-path-updates": {
    need: "Set a value at a deep property path (a string like a.b[0].c or an array of keys) in an object, creating missing objects and arrays along the way; mutates and returns the object.",
    inputs: [
      { name: "object", type: "object" },
      { name: "path", type: "string | (string | number)[]" },
      { name: "value", type: "unknown" },
    ],
    output: "object",
    effects: [],
    examples: [
      { args: [{}, "x.y[0]", 1], returns: { x: { y: [1] } } },
      { args: [{ a: { x: 1 } }, ["a", "y"], 2], returns: { a: { x: 1, y: 2 } } },
      { args: [{}, "p.q", "v"], returns: { p: { q: "v" } } },
    ],
    postconditions: ["(out, o) => out === o"],
  },
  "canonical-emails": {
    need: "Normalize an email address for deduplication: lowercase it, and for gmail remove dots and +suffix from the local part (googlemail.com becomes gmail.com); for outlook and hotmail remove the +suffix.",
    inputs: [{ name: "email", type: "string" }],
    output: "string",
    effects: [],
    examples: [
      { args: ["John.Doe+x@GoogleMail.com"], returns: "johndoe@gmail.com" },
      { args: ["a+b@Hotmail.com"], returns: "a@hotmail.com" },
      { args: ["Bob@Example.ORG"], returns: "bob@example.org" },
    ],
  },
  "keep-valid-urls": {
    need: "Check whether a string is a valid absolute http or https URL whose host is a fully qualified domain name; ports, paths and queries allowed.",
    inputs: [{ name: "url", type: "string" }],
    output: "boolean",
    effects: [],
    examples: [
      { args: ["https://shop.example.net/cart?id=2"], returns: true },
      { args: ["ftp://example.net"], returns: false },
      { args: ["example.net/x"], returns: false },
      { args: ["http://localhost:8080"], returns: false },
    ],
  },
  "name-based-uuid": {
    need: "Compute the RFC 4122 version-5 (SHA-1, name-based) UUID of a name in a namespace UUID, as a lowercase string.",
    inputs: [
      { name: "name", type: "string" },
      { name: "namespace", type: "string" },
    ],
    output: "string",
    effects: [],
    examples: [
      { args: ["hello", DNS], returns: "9342d47a-1bab-5709-9869-c840b2eac501" },
      { args: ["yakcc.dev", URL_NS], returns: "02bd8871-1b7a-5179-b16f-9febf2f0345c" },
    ],
  },
  "md5-hex": {
    need: "Compute the MD5 digest of a string's UTF-8 bytes as 32 lowercase hex characters, without a host crypto API.",
    inputs: [{ name: "text", type: "string" }],
    output: "string",
    effects: [],
    examples: [
      { args: ["hello"], returns: "5d41402abc4b2a76b9719d911017c592" },
      { args: ["message digest"], returns: "f96b697d7cb7938d525a2f31aaf161d0" },
    ],
  },
  "spell-suggest": {
    need: "Return the word in a list with the smallest Levenshtein edit distance to a given word, the first one on a tie.",
    inputs: [
      { name: "word", type: "string" },
      { name: "words", type: "string[]" },
    ],
    output: "string",
    effects: [],
    examples: [
      { args: ["cat", ["dog", "cart", "bat"]], returns: "cart" },
      { args: ["flaw", ["lawn", "flown", "claw"]], returns: "claw" },
    ],
  },
  "build-order": {
    need: "Topologically sort nodes given dependency edges [a, b] meaning a comes before b; throw on a cycle or an edge to an unknown node.",
    inputs: [
      { name: "nodes", type: "string[]" },
      { name: "edges", type: "[string, string][]" },
    ],
    output: "string[]",
    effects: [],
    examples: [
      { args: [["b", "a"], [["a", "b"]]], returns: ["a", "b"] },
      {
        args: [
          ["p", "q", "r"],
          [
            ["q", "r"],
            ["r", "p"],
          ],
        ],
        returns: ["q", "r", "p"],
      },
      {
        args: [
          ["x", "y"],
          [
            ["x", "y"],
            ["y", "x"],
          ],
        ],
        throws: true,
      },
    ],
  },
  "base64-decode": {
    need: "Decode a standard base64 string (A-Z a-z 0-9 + /, = padding) into its byte values, without Buffer or atob; throw when the length is not a multiple of 4.",
    inputs: [{ name: "text", type: "string" }],
    output: "number[]",
    effects: [],
    examples: [
      { args: ["aGk="], returns: [104, 105] },
      { args: ["AAEC"], returns: [0, 1, 2] },
      { args: ["aGk"], throws: true },
    ],
  },
  "iso-utc-string": {
    need: "Format an instant (epoch milliseconds) as an ISO 8601 date-time string in UTC without fractional seconds, like 2024-02-29T10:00:00Z.",
    inputs: [{ name: "epochMs", type: "number" }],
    output: "string",
    effects: ["time"],
    examples: [
      { args: [86400000], returns: "1970-01-02T00:00:00Z" },
      { args: [1700000000999], returns: "2023-11-14T22:13:20Z" },
    ],
  },
};
