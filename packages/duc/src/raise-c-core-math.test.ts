// SPDX-License-Identifier: Apache-2.0
// Correctly rounded Math atoms (#1332, DEC-DUC-MATH-APPROXIMATED-001): CORE-MATH's binary64
// functions (vendor/core-math) for the 21 operations ECMA-262 21.3.2 leaves
// implementation-approximated, raised by the C front end with what they call from the C library
// shaved from musl. Each raises with no refusal; its atom equals CORE-MATH compiled natively on
// generated arguments and each kind's edges (NaN, infinities, signed zeros, subnormals); and on
// the finite arguments in its domain it equals an exact oracle (big-integer evaluation, rounded
// to nearest even), not an engine.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  CORE_MATH_FUNCTIONS,
  coreMathArgs,
  coreMathFile,
  raiseCoreMath,
} from "./__fixtures__/core-math.js";
import { exact } from "./__fixtures__/exact-math.js";
import { checkVectors, differentialVectors, linkRaised } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const f64 = (hex: string): number => {
  const v = new DataView(new ArrayBuffer(8));
  v.setBigUint64(0, BigInt(hex));
  return v.getFloat64(0);
};
const bits = (d: number): string => {
  const v = new DataView(new ArrayBuffer(8));
  v.setFloat64(0, d);
  return `0x${v.getBigUint64(0).toString(16).padStart(16, "0")}`;
};

describe.skipIf(!hasClang)("CORE-MATH's correctly rounded functions, raised", () => {
  it("the exact oracle agrees with values known exactly", () => {
    expect(exact("exp", 1)).toBe(Math.E);
    expect(exact("log", Math.E)).toBe(1);
    expect(exact("log", 2)).toBe(Math.LN2);
    expect(exact("log10", 1000)).toBe(3);
    expect(exact("log2", 1024)).toBe(10);
    expect(exact("atan", 1)).toBe(Math.PI / 4);
    expect(exact("acos", -1)).toBe(Math.PI);
    expect(exact("asin", 1)).toBe(Math.PI / 2);
    expect(exact("sin", Math.PI)).toBe(1.2246467991473532e-16);
    expect(exact("cbrt", 27)).toBe(3);
    expect(exact("pow", 2, 0.5)).toBe(Math.SQRT2);
    expect(exact("pow", 10, 22)).toBe(1e22);
    expect(exact("atan2", 1, -1)).toBe((3 * Math.PI) / 4);
    expect(exact("sinh", 5e-324)).toBe(5e-324);
  });

  for (const fn of CORE_MATH_FUNCTIONS)
    it(`cr_${fn}: raised with no refusal, equal to CORE-MATH natively and to the exact value`, () => {
      const { result, muslRefused } = raiseCoreMath(fn);
      expect(result.refused).toEqual([]);
      expect(muslRefused).toEqual([]);
      const name = `cr_${fn}`;
      const { vectors, skipped } = differentialVectors(
        { kind: "c", files: [coreMathFile(fn)], args: coreMathArgs(fn) },
        result,
        { only: [name], count: 120, seed: 1332 },
      );
      expect(skipped).toEqual([]);
      const fv = vectors[0];
      expect(fv?.name).toBe(name);
      if (fv === undefined) return;
      expect(fv.unreturned).toBe(0);
      const linked = linkRaised(result);
      const c = checkVectors(linked, fv);
      expect(c.failures).toEqual([]);
      expect(c.passed).toBeGreaterThan(120);
      // The exact value, where the arguments are finite and in the domain.
      let decided = 0;
      const wrong: string[] = [];
      for (const v of fv.vectors) {
        const args = v.args.map(f64);
        if (!args.every(Number.isFinite)) continue;
        const want = exact(fn, args[0] as number, args[1]);
        if (typeof want !== "number") continue;
        decided++;
        const got = linked.call(name, ...args) as number;
        if (!Object.is(got, want) && bits(got) !== bits(want))
          wrong.push(`${name}(${args.join(", ")}) = ${got}, exactly ${want}`);
      }
      expect(wrong).toEqual([]);
      // (acosh, defined from 1 up, has the fewest of the generated arguments in its domain.)
      expect(decided).toBeGreaterThan(20);
    }, 900_000);
});
