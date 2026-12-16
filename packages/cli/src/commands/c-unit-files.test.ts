// SPDX-License-Identifier: Apache-2.0
// A raised C unit's emitted closure as a stored CommonJS module file (#2130 ask 5).
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { commonJs, isCSource } from "./c-unit-files.js";

describe("commonJs (#2130)", () => {
  it("makes an emitted closure a CommonJS module of its exports, picked as the package route stores them", () => {
    const js = commonJs(
      [
        "const top: number = 1;",
        "export const ykBytes = (b: readonly number[]): number => top + b.length;",
        "export function twice(x: number): number { return 2 * x; }",
        "function inner(x: number): number { return x; }",
        "export { inner };",
      ].join("\n"),
    );
    expect(js).not.toBeNull();
    const module: { exports: Record<string, unknown>; __picked?: Record<string, unknown> } = {
      exports: {},
    };
    vm.runInNewContext(`(function (exports, require, module) {\n${js}\n})`)(
      module.exports,
      () => undefined,
      module,
    );
    expect(Object.keys(module.exports).sort()).toEqual(["inner", "twice", "ykBytes"]);
    expect((module.__picked?.twice as (x: number) => number)(4)).toBe(8);
    expect((module.__picked?.ykBytes as (b: number[]) => number)([1, 2])).toBe(3);
  });

  it("refuses a closure that imports: a stored file has none to resolve", () => {
    expect(commonJs('import fs from "node:fs";\nexport const a = fs;')).toBeNull();
  });

  it("knows a C or C++ source by its extension", () => {
    expect(["a.c", "b.h", "c.cc", "d.cpp"].every(isCSource)).toBe(true);
    expect(["a.js", "b.ts", "c.rs", "d.py"].some(isCSource)).toBe(false);
  });
});
