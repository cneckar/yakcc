// SPDX-License-Identifier: Apache-2.0
// `static-data` extended (DEC-SHAVE-STATIC-DATA-001, its 12-27 addition; the steward, #1667 12-26 13:40:
// the unread bindings, largest first, each rule with its refused counterexamples): `Array.from` of a
// length or an array made here, mapped by a static callback; `charAt`; bit operators on numbers;
// `concat` of strings and numbers; `Object.freeze` of an object made here.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // fnv1a-64's dist/index.mjs, as it writes it.
  "made.js": [
    'const hexDigits = "0123456789abcdef";',
    "export const hexPairs = Array.from({ length: 256 }, (_, i) => hexDigits.charAt(i >> 4) + hexDigits.charAt(i & 15));",
    "export const doubled = Array.from([1, 2, 3], (x) => x * 2);",
    "export const copied = Array.from([1, 2, 3]);",
    "export const MASK = (1 << 16) - 1;",
    "export const BITS = (0xf0 | 0x0f) ^ (0xff >>> 4);",
    // iso8601-duration's lib/index.js: `concat` of strings and numbers, `Object.freeze` of a literal.
    'export const JOINED = "P(?:".concat(hexDigits, "-", 1, ")");',
    "export const FROZEN = Object.freeze({ years: 0, months: 0 });",
    "",
  ].join("\n"),
  "refused.js": [
    // An allocation past the bound may fail.
    "export const HUGE = Array.from({ length: 1e9 }, () => 0);",
    // A callback that calls the program's function runs its code.
    "export function f() { globalThis.seen = true; return 1; }",
    "export const CALLS = Array.from({ length: 2 }, () => f());",
    // A getter of the program's runs code: an object with one is not data.
    "const lengthy = { get length() { globalThis.seen = true; return 2; } };",
    "export const GETTER = Array.from(lengthy);",
    // A bit operator on an object runs its valueOf.
    "const o = { valueOf() { globalThis.seen = true; return 1; } };",
    "export const VALUE_OF = o | 0;",
    // `concat` converts an object by its toString; `Object.freeze` of an object made elsewhere
    // changes what others hold.
    'export const CONCAT_OBJECT = "".concat(o);',
    "export const FREEZE_OTHER = Object.freeze(globalThis.process);",
    "",
  ].join("\n"),
  // The file rebinds Array somewhere: no call through it is the language's.
  "rebound.js": [
    "export const SHADOWED = Array.from({ length: 2 }, (_, i) => i);",
    "export function g() { Array = { from() { globalThis.seen = true; } }; }",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-static-data-from-"));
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

describe("static-data: Array.from, charAt and bit operators (DEC-SHAVE-STATIC-DATA-001)", () => {
  it("takes a table of a length mapped by a static callback, an array mapped or copied, bit operators on numbers, concat of strings and Object.freeze of a literal", () => {
    for (const n of ["hexPairs", "doubled", "copied", "MASK", "BITS", "JOINED", "FROZEN"])
      expect(effectOf("made.js", n), n).toBe("none");
  });

  it("refuses a length past the bound, a callback that calls the program, a getter, a bit operator or concat on an object, and freezing an object made elsewhere", () => {
    for (const n of ["HUGE", "CALLS", "GETTER", "VALUE_OF", "CONCAT_OBJECT", "FREEZE_OTHER"])
      expect(effectOf("refused.js", n), n).toBe("some");
  });

  it("refuses an Array the file rebinds", () => {
    expect(effectOf("rebound.js", "SHADOWED")).toBe("some");
  });

  it("turned off by name, the table is an effect again", () => {
    expect(effectOf("made.js", "hexPairs", "static-data")).toBe("some");
  });
});
