// SPDX-License-Identifier: Apache-2.0
// `typed-arrays` (DEC-SHAVE-TYPED-ARRAYS-001; the steward, #1667 12-26 13:40: the unread bindings, built-ins
// constructed at load, each rule with its refused counterexamples). A typed array made of a literal
// length, of number literals or of such an array's buffer, a DataView of that buffer, an element
// read off one by a literal, and `===` of such parts run no code of the program's and cannot throw.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // pure-xxhash's and uuid's statements, as their sources write them.
  "made.js": [
    "export const rnds8 = new Uint8Array(16);",
    "export const lanes64 = new Int32Array(8);",
    "export const NOTHING = new Uint8Array(0);",
    "export const resultWords = new Uint32Array(4);",
    "export const resultBigs = new BigUint64Array(resultWords.buffer);",
    "export const scratch = new Uint8Array(8);",
    "export const scratchView = new DataView(scratch.buffer);",
    "export const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;",
    "export const bigs = new BigInt64Array([1n, -2n]);",
    "",
  ].join("\n"),
  "refused.js": [
    // A length that is a name: its value may be an object whose `valueOf` runs.
    "export const n = { valueOf() { globalThis.seen = true; return 4; } };",
    "export const NAMED = new Uint8Array(n);",
    // A negative length throws a RangeError; a fraction too.
    "export const NEGATIVE = new Uint8Array(-1);",
    "export const FRACTION = new Uint8Array(1.5);",
    // A length past the bound: an allocation that may fail.
    "export const HUGE = new Uint8Array(1e9);",
    // 4 bytes are not a whole number of 8-byte elements: a RangeError.
    "export const four = new Uint8Array(4);",
    "export const UNEVEN = new BigUint64Array(four.buffer);",
    // A Number into a BigInt64Array throws a TypeError.
    "export const MIXED = new BigInt64Array([1]);",
    // A host's constructor, not the language's: a host without it throws a ReferenceError.
    "export const encoder = new TextEncoder();",
    // The buffer of a name that is not a typed array this rule made.
    "export const other = { buffer: new ArrayBuffer(8) };",
    "export const VIEW = new DataView(other.buffer);",
    // An element read by a name.
    "export const k = 0;",
    "export const BY_NAME = four[k];",
    "",
  ].join("\n"),
  // A statement that runs code may detach a buffer before it is read.
  "detached.js": [
    "export const words = new Uint32Array(2);",
    "globalThis.run = words.buffer.transfer();",
    "export const AFTER = new DataView(words.buffer);",
    "",
  ].join("\n"),
  // The file rebinds a constructor somewhere: no `new` of it is the language's.
  "rebound.js": [
    "export const SHADOWED = new Uint8Array(4);",
    "export function f() { Uint8Array = class {}; }",
    "",
  ].join("\n"),
  // A name assigned again is not a typed array the rule knows.
  "assigned.js": [
    "export let bytes = new Uint8Array(8);",
    "export const ASSIGNED = new DataView(bytes.buffer);",
    "export function g() { bytes = null; }",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-typed-arrays-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "pkg", type: "module" }));
const sources = Object.entries(FILES).map(([file, source]) => ({
  file,
  path: join(dir, file),
  source,
}));

/** The effect recorded for the statement of `file` that declares `name`. */
function effectOf(file: string, name: string, off = ""): string | undefined {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as {
      statements: { declares: string[]; effect: string }[];
    };
    return r.statements?.find((s) => s.declares.includes(name))?.effect;
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

describe("typed-arrays: a typed array or DataView made at load of literals runs nothing (DEC-SHAVE-TYPED-ARRAYS-001)", () => {
  it("takes a literal length, number literals, a whole buffer, a DataView of it, a literal element read and ===", () => {
    for (const n of [
      "rnds8",
      "lanes64",
      "NOTHING",
      "resultWords",
      "resultBigs",
      "scratch",
      "scratchView",
      "littleEndian",
      "bigs",
    ])
      expect(effectOf("made.js", n), n).toBe("none");
  });

  it("refuses a named length, a negative, fractional or huge one, an uneven buffer, a Number for a BigInt, a host constructor, another buffer and a named element", () => {
    for (const n of [
      "NAMED",
      "NEGATIVE",
      "FRACTION",
      "HUGE",
      "UNEVEN",
      "MIXED",
      "encoder",
      "VIEW",
      "BY_NAME",
    ])
      expect(effectOf("refused.js", n), n).toBe("some");
  });

  it("refuses a buffer read after a statement that may run code, a rebound constructor and a name assigned again", () => {
    expect(effectOf("detached.js", "words")).toBe("none");
    expect(effectOf("detached.js", "AFTER")).toBe("some");
    expect(effectOf("rebound.js", "SHADOWED")).toBe("some");
    expect(effectOf("assigned.js", "ASSIGNED")).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("made.js", "rnds8", "typed-arrays")).toBe("some");
    expect(effectOf("made.js", "scratchView", "typed-arrays")).toBe("some");
  });
});
