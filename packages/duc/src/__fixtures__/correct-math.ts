// SPDX-License-Identifier: Apache-2.0
// What an implementation-approximated Math operation must give (DEC-DUC-MATH-APPROXIMATED-001,
// #1332): the correctly rounded value, from the exact oracle, at finite arguments in the domain;
// ECMA-262's special value elsewhere (NaN, the infinities, the zeros, outside the domain), which
// every engine gives, Node included. A test compares the Math atoms with this, not with Node's
// Math, which is V8's and not correctly rounded everywhere.
import { exact } from "./exact-math.js";

/**
 * The value, or undefined where the oracle cannot decide the rounding. `pow`'s atom is still V8's
 * fdlibm (it computes ECMAScript's special cases, which CORE-MATH's C `pow` does not; #1332), so
 * `pow` is V8's, Node's.
 */
export function correct(fn: string, args: readonly number[]): number | undefined {
  if (fn === "pow") return Math.pow(args[0] as number, args[1] as number);
  if (args.every(Number.isFinite)) {
    const e = exact(fn, args[0] as number, args[1]);
    if (typeof e === "number") return e;
    if (e === "undecided") return undefined;
  }
  return (Math as unknown as Record<string, (...a: number[]) => number>)[fn]?.(...args);
}

const of =
  (fn: string) =>
  (...xs: unknown[]): number => {
    // ToNumber of each argument, as Math's functions and `**` apply it (a BigInt throws).
    const args = xs.map((x) => +(x as number));
    const r = correct(fn, args);
    // An argument the oracle cannot decide (a value closer to a rounding midpoint than its 400
    // bits) has no reference: the reference throws, and a test leaves that input out.
    if (r === undefined) throw new RangeError(`${fn}(${args.join(", ")}): undecided`);
    return r;
  };

/**
 * A `Math` whose approximated functions are correctly rounded (`pow` is `**`'s too): for a
 * reference program run in Node in place of the engine's. A call the oracle cannot decide throws.
 */
export const CORRECT_MATH: Readonly<Record<string, (...xs: unknown[]) => number>> =
  Object.fromEntries(
    [
      "exp",
      "expm1",
      "log",
      "log1p",
      "log2",
      "log10",
      "sin",
      "cos",
      "tan",
      "asin",
      "acos",
      "atan",
      "atan2",
      "sinh",
      "cosh",
      "tanh",
      "asinh",
      "acosh",
      "atanh",
      "cbrt",
      "pow",
    ].map((fn) => [fn, of(fn)]),
  );
