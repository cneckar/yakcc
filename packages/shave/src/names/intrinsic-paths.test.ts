// SPDX-License-Identifier: Apache-2.0
// `intrinsic-paths` (DEC-SHAVE-INTRINSIC-PATHS-001; the steward, #1667 12-26 13:40: the unread bindings,
// largest first, each rule with its refused counterexamples). An expression that reaches a language
// intrinsic, a well-known symbol or a property descriptor through `C.prototype`,
// `Object.getPrototypeOf` and `Object.getOwnPropertyDescriptor(…, Symbol.x)` of intrinsics runs no
// code of the program's and cannot throw.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // pure-xxhash's statement, as its build writes it, and its neighbours.
  "made.js": [
    "export const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;",
    "export const TypedArray = Object.getPrototypeOf(Uint8Array);",
    "export const TypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);",
    "export const mapIterator = Object.getOwnPropertyDescriptor(Map.prototype, Symbol.iterator).value;",
    "export const speciesDescriptor = Object.getOwnPropertyDescriptor(Array, Symbol.species);",
    "export const iteratorKey = Symbol.iterator;",
    "",
  ].join("\n"),
  "refused.js": [
    // An object of the program's: a proxy's getPrototypeOf trap runs code.
    "export const o = new Proxy({}, { getPrototypeOf() { globalThis.seen = true; return null; } });",
    "export const OF_PROGRAM = Object.getPrototypeOf(o);",
    // Uint8Array.prototype inherits Symbol.toStringTag: the descriptor is undefined and `.get` throws.
    "export const INHERITED = Object.getOwnPropertyDescriptor(Uint8Array.prototype, Symbol.toStringTag).get;",
    // Object.prototype's prototype is null: a read off it throws.
    "export const PAST_NULL = Object.getPrototypeOf(Object.getPrototypeOf(Object.prototype));",
    // Not a well-known symbol: undefined, so the key is the string \"undefined\".
    "export const NOT_WELL_KNOWN = Object.getOwnPropertyDescriptor(Array, Symbol.notOne);",
    // A host's constructor, not the language's: a host without it throws a ReferenceError.
    "export const HOST = Object.getPrototypeOf(TextEncoder.prototype);",
    // A computed key and an optional chain are not the forms the rule reads.
    'export const COMPUTED = Uint8Array["prototype"];',
    "export const OPTIONAL = Object.getPrototypeOf(Uint8Array?.prototype);",
    // A descriptor's field that is not an object.
    "export const FLAG = Object.getOwnPropertyDescriptor(Array, Symbol.species).configurable;",
    "",
  ].join("\n"),
  // The file rebinds `Object` somewhere: no call through it is the language's.
  "rebound.js": [
    "export const SHADOWED = Object.getPrototypeOf(Uint8Array);",
    "export function f() { Object = { getPrototypeOf() { globalThis.seen = true; } }; }",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-intrinsic-paths-"));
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

describe("intrinsic-paths: a path through the language's intrinsics runs nothing (DEC-SHAVE-INTRINSIC-PATHS-001)", () => {
  it("takes C.prototype, getPrototypeOf, an own descriptor by a well-known symbol, its object field, and Symbol.x", () => {
    for (const n of [
      "typedArrayName",
      "TypedArray",
      "TypedArrayPrototype",
      "mapIterator",
      "speciesDescriptor",
      "iteratorKey",
    ])
      expect(effectOf("made.js", n), n).toBe("none");
  });

  it("refuses an object of the program's, an inherited property, a null prototype, another symbol, a host constructor, a computed key, ?. and a field that is not an object", () => {
    for (const n of [
      "OF_PROGRAM",
      "INHERITED",
      "PAST_NULL",
      "NOT_WELL_KNOWN",
      "HOST",
      "COMPUTED",
      "OPTIONAL",
      "FLAG",
    ])
      expect(effectOf("refused.js", n), n).toBe("some");
  });

  it("refuses a path through an intrinsic the file rebinds", () => {
    expect(effectOf("rebound.js", "SHADOWED")).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("made.js", "typedArrayName", "intrinsic-paths")).toBe("some");
    expect(effectOf("made.js", "TypedArray", "intrinsic-paths")).toBe("some");
  });
});
