// SPDX-License-Identifier: Apache-2.0
/**
 * Lookups in the readable passes keyed by a name from processed source (#1667): a name that is an
 * `Object.prototype` member (`toString`, `constructor`) is not found on the prototype, and a field
 * `__proto__` is an own field, not the record's prototype.
 */
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { ECMASCRIPT, platformModule } from "./base-set.js";
import { type DucType, assignable, inferTypes, parseType, typeToText } from "./infer-types.js";
import { liftAtom } from "./lift.js";
import { valueName } from "./value-names.js";

describe("base-set: a module specifier that is an Object.prototype member (#1667)", () => {
  it("`toString` and `constructor` are not platform modules", () => {
    const base = { ...ECMASCRIPT, modules: { fs: {} } };
    expect(platformModule(base, "toString")).toBeUndefined();
    expect(platformModule(base, "node:constructor")).toBeUndefined();
    expect(platformModule(base, "fs")).toEqual({});
  });
});

describe("infer-types: a field named as an Object.prototype member (#1667)", () => {
  it("an object type without `toString` is assignable to one where it is optional", () => {
    expect(assignable(parseType("{ a: number }"), parseType("{ toString?: number }"))).toBe(true);
  });
  it("a member `toString` of an object type without it is undefined", () => {
    const report = inferTypes(liftAtom("export function f(o) { return o.toString; }"), {
      inputs: [parseType("{ a: number }")],
    });
    expect(typeToText(report.results[0] as DucType)).toBe("undefined");
  });
  it("a type literal's `__proto__` member is a field", () => {
    const t = parseType("{ __proto__: number }");
    expect(t.k === "object" && Object.hasOwn(t.fields, "__proto__")).toBe(true);
  });
});

describe("value-names: a callee named as an Object.prototype member (#1667)", () => {
  it("names `toString(x)`'s value `toStringResult`", () => {
    const e = (
      ts.createSourceFile("x.ts", "toString(x);", ts.ScriptTarget.Latest)
        .statements[0] as ts.ExpressionStatement
    ).expression;
    expect(valueName(e)).toBe("toStringResult");
  });
});
