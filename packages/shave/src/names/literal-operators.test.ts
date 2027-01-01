// SPDX-License-Identifier: Apache-2.0
// `literal-arithmetic` and `conditional` (DEC-SHAVE-LITERAL-OPERATORS-001, the steward, #1667 12-26
// 13:40: the unread bindings, each rule with its refused counterexamples). A Number made by
// operators from number literals alone runs nothing and cannot throw; `a ? b : c` of parts that run
// nothing runs nothing, since testing a value calls no code. Each condition has a refused
// counterexample: a BigInt, a name, a string, a call, a name read before it is bound.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // pure-xxhash's constants, as its sources write them, and what the rule refuses.
  "arith.js": [
    "export const PRIME32_1 = 0x9e3779b1 | 0;",
    "export const ALL = -1 >>> 0;",
    "export const BIG = 2 ** 32;",
    "export const MASK = ~(1 << 3) & 0xff;",
    "export const HALF = (7 - 1) / 2 % 4;",
    // A BigInt: `1n | 0` throws a TypeError.
    "export const MIXED = 1n | 0;",
    // A name: its value may be an object whose `valueOf` runs.
    "export const box = { valueOf() { return 1; } };",
    "export const NAMED = box | 0;",
    // A string operand: not taken, though its conversion runs nothing.
    'export const TEXT = "2" * 3;',
    'export const JOINED = 1 + "a";',
    "",
  ].join("\n"),
  // pure-xxhash's uint64.ts: words chosen by a flag bound before.
  "cond.js": [
    "export const flag = true;",
    "export const LOW_WORD = flag ? 0 : 1;",
    "export const NESTED = flag ? (flag ? 0x10 | 0 : 2) : null;",
    // A choice of the module's functions: no data to compute, so only this rule takes it.
    "export function lo() { return 0; }",
    "export function hi() { return 1; }",
    "export const PICK = flag ? lo : hi;",
    // A part that runs code with an effect.
    "export function f() { globalThis.seen = true; return 1; }",
    "export const CALLED = flag ? f() : 0;",
    // A member read of a value that may have an accessor.
    "export const holder = { get x() { return 1; } };",
    "export const READ = holder.x ? 1 : 0;",
    "",
  ].join("\n"),
  // A name read before the statement that binds it: a `const` read there throws, and the lift
  // refuses the file (cneckar/yakcc#2904), so it is a file of its own.
  "early.js": ["export const EARLY = late ? 0 : 1;", "export const late = true;", ""].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-literal-operators-"));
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

describe("literal-arithmetic: a Number made from number literals runs nothing (DEC-SHAVE-LITERAL-OPERATORS-001)", () => {
  it("takes bitwise, shift, arithmetic and unary operators over number literals", () => {
    for (const n of ["PRIME32_1", "ALL", "BIG", "MASK", "HALF"])
      expect(effectOf("arith.js", n), n).toBe("none");
  });

  it("refuses a BigInt, a name and a string", () => {
    for (const n of ["MIXED", "NAMED", "TEXT", "JOINED"])
      expect(effectOf("arith.js", n), n).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    // `static-data` computes bit operators on numbers too (DEC-SHAVE-STATIC-DATA-001, 12-27): with
    // it on, `literal-arithmetic` is not alone in discharging the statement, so both are off to see
    // this rule's part.
    expect(effectOf("arith.js", "PRIME32_1", "literal-arithmetic")).toBe("none");
    expect(effectOf("arith.js", "PRIME32_1", "literal-arithmetic,static-data")).toBe("some");
  });
});

describe("conditional: `a ? b : c` of parts that run nothing runs nothing (DEC-SHAVE-LITERAL-OPERATORS-001)", () => {
  it("takes a test of a name bound before, with parts that run nothing", () => {
    expect(effectOf("cond.js", "LOW_WORD")).toBe("none");
    expect(effectOf("cond.js", "NESTED")).toBe("none");
    expect(effectOf("cond.js", "PICK")).toBe("none");
  });

  it("refuses a call, and a member read that may run code", () => {
    for (const n of ["CALLED", "READ"]) expect(effectOf("cond.js", n), n).toBe("some");
  });

  it("refuses the whole file where a name is read before its binding (the lift's dead-zone refusal, cneckar/yakcc#2904)", () => {
    const files = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).map(
      (x) => x.file,
    );
    expect(files).not.toContain("early.js");
    expect(files).toContain("cond.js");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("cond.js", "PICK", "conditional")).toBe("some");
    // A conditional of numbers is static data too (DEC-SHAVE-STATIC-DATA-001, its overlap): only
    // both rules off make it an effect.
    expect(effectOf("cond.js", "LOW_WORD", "conditional")).toBe("none");
    expect(effectOf("cond.js", "LOW_WORD", "static-data")).toBe("none");
    expect(effectOf("cond.js", "LOW_WORD", "conditional,static-data")).toBe("some");
  });
});
