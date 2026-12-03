// SPDX-License-Identifier: Apache-2.0
// QuickJS's js_pow (vendor/quickjs, #1332's ask on #1709): ECMAScript's `**` over C's `pow`. C99's
// pow gives 1 for `1 ** NaN` and `(±1) ** ±Infinity`, where ECMAScript gives NaN; js_pow makes
// those NaN and calls pow for the rest. Raised, and linked over a C99 pow, it is ECMAScript's `**`
// on every pair of edge values.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { link } from "./__fixtures__/c-link.js";
import { shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const QJS = fileURLToPath(new URL("../vendor/quickjs/", import.meta.url));

/** C99's pow on the cases where it differs from ECMAScript's (F.10.4.4), else ECMAScript's. */
const c99pow = (a: number, b: number): number =>
  a === 1 || (a === -1 && (b === Number.POSITIVE_INFINITY || b === Number.NEGATIVE_INFINITY))
    ? 1
    : b === 0
      ? 1
      : a ** b;

const EDGES = [
  0,
  -0,
  1,
  -1,
  0.5,
  -0.5,
  2,
  -2,
  3,
  -3,
  1e308,
  -1e308,
  5e-324,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.NaN,
];

describe.skipIf(!hasClang)("QuickJS's js_pow, raised", () => {
  it("is ECMAScript's ** over C's pow", () => {
    const unit = shaveCUnit(
      `${QJS}quickjs.c`,
      ["js_pow"],
      [`-I${QJS}`, "-D_GNU_SOURCE", '-DCONFIG_VERSION="2025-04-26"'],
      "clang",
      "quickjs",
    );
    expect([...unit.refused]).toEqual([]);
    expect([...unit.atoms.keys()]).toEqual(["js_pow"]);
    expect(unit.atoms.get("js_pow")?.externals).toEqual(["pow"]);
    // (The C99 pow differs from ECMAScript's: the cases js_pow is for.)
    expect(c99pow(1, Number.NaN)).toBe(1);
    const env = link(unit.atoms, false, undefined, [unit], { pow: c99pow as never });
    const jsPow = env.js_pow as (a: number, b: number) => number;
    for (const a of EDGES)
      for (const b of EDGES) expect(Object.is(jsPow(a, b), a ** b), `${a} ** ${b}`).toBe(true);
  }, 900_000);
});
