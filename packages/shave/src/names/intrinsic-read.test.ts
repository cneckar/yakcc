// SPDX-License-Identifier: Apache-2.0
// `intrinsic-read` (DEC-SHAVE-INTRINSIC-READ-001, the steward, #1667 12-25 20:40): a read of a named
// data property on one of the language's own intrinsics, `I.name` or `I.prototype.name`, runs
// nothing, where the module binds and assigns `I` nowhere. Each condition has a refused
// counterexample: an accessor, a computed key, a shadowed or assigned intrinsic, a longer chain.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INTRINSIC_DATA_PROPERTIES, moduleImplementations } from "./root-graphs.js";

const FILES: Record<string, string> = {
  // rfc6902's util.js header, as TypeScript compiles it, and the reads the rule takes and refuses.
  "util.js": [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    "exports.hasOwnProperty = void 0;",
    "exports.hasOwnProperty = Object.prototype.hasOwnProperty;",
    "const slice = Array.prototype.slice;",
    "const keys = Object.keys;",
    "const pi = Math.PI;",
    // An accessor: `RegExp`'s legacy statics run code, and `RegExp` is not listed at all.
    "const lastMatch = RegExp.lastMatch;",
    // An accessor on a listed intrinsic's prototype: not in the list.
    "const proto = Object.prototype.__proto__;",
    // A computed key, even a literal one.
    'const computed = Object.prototype["hasOwnProperty"];',
    // A longer chain: `call` read off the method.
    "const deeper = Object.prototype.hasOwnProperty.call;",
    // An optional chain.
    "const optional = Object?.keys;",
    // A name the intrinsic does not have as a data property.
    "const unknown = Object.nope;",
    "exports.slice = slice;",
    "",
  ].join("\n"),
  // A module that binds `Object` itself: a read off it is a read of the module's binding.
  "shadowed.js": [
    '"use strict";',
    "const Object = globalThis.Custom;",
    "exports.own = Object.prototype.hasOwnProperty;",
    "",
  ].join("\n"),
  // A module that assigns `Array` somewhere, in any scope.
  "assigned.js": [
    '"use strict";',
    "exports.slice = Array.prototype.slice;",
    "function later() { Array = globalThis.Other; }",
    "exports.later = later;",
    "",
  ].join("\n"),
  // A module that names `Math` as a parameter in an inner scope: counted too, conservatively.
  "inner.js": [
    '"use strict";',
    "exports.max = Math.max;",
    "exports.f = function (Math) { return Math; };",
    "",
  ].join("\n"),
};

const dir = mkdtempSync(join(tmpdir(), "yakcc-intrinsic-read-"));
for (const [f, s] of Object.entries(FILES)) writeFileSync(join(dir, f), s);
const sources = Object.entries(FILES).map(([file, source]) => ({
  file,
  path: join(dir, file),
  source,
}));

/** The effect recorded for the statement of `file` that declares `at`, or is at position `at`. */
function effectOf(file: string, at: string | number, off = ""): string | undefined {
  const before = process.env.YAKCC_PURITY_OFF;
  process.env.YAKCC_PURITY_OFF = off;
  try {
    const m = moduleImplementations("pkg@1.0.0", sources, dir, { split: true }).find(
      (x) => x.file === file,
    );
    const r = JSON.parse(m?.record.record ?? "{}") as {
      statements: { declares: string[]; effect: string }[];
    };
    return (
      typeof at === "number" ? r.statements[at] : r.statements.find((s) => s.declares.includes(at))
    )?.effect;
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_PURITY_OFF");
    else process.env.YAKCC_PURITY_OFF = before;
  }
}

describe("intrinsic-read: a named data property of an intrinsic runs nothing (DEC-SHAVE-INTRINSIC-READ-001)", () => {
  it("takes `I.prototype.name` and `I.name` from the list, as a value or an export", () => {
    expect(effectOf("util.js", 3)).toBe("none");
    expect(effectOf("util.js", "slice")).toBe("none");
    expect(effectOf("util.js", "keys")).toBe("none");
    expect(effectOf("util.js", "pi")).toBe("none");
  });

  it("refuses an accessor: not listed, on a listed intrinsic or not", () => {
    expect(effectOf("util.js", "lastMatch")).toBe("some");
    expect(effectOf("util.js", "proto")).toBe("some");
  });

  it("refuses a computed key, an optional chain and a name not listed", () => {
    expect(effectOf("util.js", "computed")).toBe("some");
    expect(effectOf("util.js", "optional")).toBe("some");
    expect(effectOf("util.js", "unknown")).toBe("some");
  });

  it("refuses a longer chain", () => {
    expect(effectOf("util.js", "deeper")).toBe("some");
  });

  it("refuses an intrinsic the module binds, assigns, or names in an inner scope", () => {
    expect(effectOf("shadowed.js", 2)).toBe("some");
    expect(effectOf("assigned.js", 1)).toBe("some");
    expect(effectOf("inner.js", 1)).toBe("some");
  });

  it("YAKCC_PURITY_OFF turns it off by name", () => {
    expect(effectOf("util.js", 3, "intrinsic-read")).toBe("some");
    expect(effectOf("util.js", "slice", "intrinsic-read")).toBe("some");
  });

  it("lists only data properties, in the realm the shave runs in", () => {
    const g = globalThis as unknown as Record<string, Record<string, unknown> | undefined>;
    for (const [intrinsic, { own, prototype }] of Object.entries(INTRINSIC_DATA_PROPERTIES)) {
      const obj = g[intrinsic] as Record<string, unknown> | undefined;
      expect(obj, intrinsic).toBeDefined();
      for (const name of own) {
        const d = Object.getOwnPropertyDescriptor(obj, name);
        expect(d !== undefined && "value" in d, `${intrinsic}.${name}`).toBe(true);
      }
      if (prototype.length === 0) continue;
      const pd = Object.getOwnPropertyDescriptor(obj, "prototype");
      expect(pd !== undefined && "value" in pd, `${intrinsic}.prototype`).toBe(true);
      const proto = (pd as PropertyDescriptor).value as object;
      for (const name of prototype) {
        const d = Object.getOwnPropertyDescriptor(proto, name);
        expect(d !== undefined && "value" in d, `${intrinsic}.prototype.${name}`).toBe(true);
      }
    }
  });
});
