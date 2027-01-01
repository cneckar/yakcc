// SPDX-License-Identifier: Apache-2.0
// `fresh-iife` (DEC-SHAVE-FRESH-IIFE-001; the steward, #1667 12-26 13:40: the unread bindings, largest
// first, each rule with its refused counterexamples). An IIFE that only makes functions and sets their
// `prototype` to `Object.create(null)` or `{}` runs nothing of the program's and writes nothing
// outside the call. With it, `Object.getPrototypeOf({})` (`intrinsic-paths`).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // cookie-es's and path-to-regexp's dist, as they write them.
  "made.js": [
    "export const NullObject = /* @__PURE__ */ (() => {",
    "  const C = function () {};",
    "  C.prototype = Object.create(null);",
    "  return C;",
    "})();",
    "export const Plain = (function () { const K = () => {}; K.prototype = {}; return K; })();",
    "export const Nothing = (() => { return; })();",
    "export const _nullProto = /* @__PURE__ */ Object.getPrototypeOf({});",
    "",
  ].join("\n"),
  "refused.js": [
    // A call of the program's function inside runs its code.
    "export function f() { globalThis.seen = true; }",
    "export const CALLS = (() => { f(); return 1; })();",
    // A write to a module name is seen outside the call.
    "export let counter = 0;",
    "export const WRITES = (() => { const C = function () {}; counter = 1; return C; })();",
    // A prototype that is not fresh: the program's object.
    "export const shared = { a: 1 };",
    "export const SHARED = (() => { const C = function () {}; C.prototype = shared; return C; })();",
    // Arguments, parameters, and an async function are not the forms the rule reads.
    "export const ARGS = ((x) => { return; })(1);",
    "export const ASYNC = (async () => { return; })();",
    // An object literal with a key: the program's getter could run on read.
    "export const KEYED = Object.getPrototypeOf({ a: 1 });",
    "",
  ].join("\n"),
  // A name read before its `const` throws, and the lift refuses the file (cneckar/yakcc#2904), so
  // it is a file of its own.
  "before.js":
    "export const BEFORE = (() => { C.prototype = {}; const C = function () {}; return C; })();\n",
  // The file rebinds Object somewhere: no `Object.create` is the language's.
  "rebound.js": [
    "export const SHADOWED = (() => { const C = function () {}; C.prototype = Object.create(null); return C; })();",
    "export function g() { Object = { create() { globalThis.seen = true; } }; }",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-fresh-iife-"));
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

describe("fresh-iife: an IIFE that makes a function with a fresh prototype runs nothing (DEC-SHAVE-FRESH-IIFE-001)", () => {
  it("takes Object.create(null) and {} as a fresh function's prototype, a bare return, and getPrototypeOf({})", () => {
    for (const n of ["NullObject", "Plain", "Nothing", "_nullProto"])
      expect(effectOf("made.js", n), n).toBe("none");
  });

  it("refuses a call, a write to a module name, a shared prototype, arguments, async, and a keyed literal", () => {
    for (const n of ["CALLS", "WRITES", "SHARED", "ARGS", "ASYNC", "KEYED"])
      expect(effectOf("refused.js", n), n).toBe("some");
  });

  it("refuses the whole file where a name is read before its binding (the lift's dead-zone refusal, cneckar/yakcc#2904)", () => {
    const files = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).map(
      (x) => x.file,
    );
    expect(files).not.toContain("before.js");
    expect(files).toContain("refused.js");
  });

  it("refuses an Object the file rebinds", () => {
    expect(effectOf("rebound.js", "SHADOWED")).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns each off by name", () => {
    expect(effectOf("made.js", "NullObject", "fresh-iife")).toBe("some");
    expect(effectOf("made.js", "_nullProto", "intrinsic-paths")).toBe("some");
  });
});
