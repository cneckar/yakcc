// SPDX-License-Identifier: Apache-2.0
// C++20's three-way comparison (#1364; ada and libstdc++'s optional, pair and string use it):
// `a <=> b` of scalars is the library's own comparison category constant (std::strong_ordering::
// less, ...), chosen by comparing them; `c < 0` takes `0` as clang's constant expression
// (`__cmp_cat::__unspec`); operands with effects are read once; and the globals the library constructs at startup (the constants) are
// constructed before any call (RaiseResult.initializers). Equal to the same C++ compiled natively,
// a NaN unordered.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-three-way-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++20's <=>, raised", () => {
  it("integers, floats (a NaN unordered) and a category returned, equal to native", () => {
    const file = join(work, "cmp.cpp");
    writeFileSync(
      file,
      `#include <compare>
#include <optional>
extern "C" int yk_cmp(int a, int b) { return (a <=> b) < 0 ? -1 : (a <=> b) > 0 ? 1 : 0; }
extern "C" int yk_fcmp(double a, double b) { auto c = a <=> b; return c < 0 ? -1 : c > 0 ? 1 : c == 0 ? 0 : 2; }
extern "C" int yk_wide(unsigned a, int b) { return ((long)a <=> (long)b) >= 0; }
static std::strong_ordering yk_cat(int a) { return a < 0 ? std::strong_ordering::less : a > 0 ? std::strong_ordering::greater : std::strong_ordering::equal; }
extern "C" int yk_sign(int a) { auto c = yk_cat(a); return c < 0 ? -1 : c > 0 ? 1 : 0; }
extern "C" int yk_twice(int a) { int n = 0; int r = ((n++, a) <=> 0) < 0; return r * 10 + n; }
extern "C" int yk_opt(int a, int b, int has) {
  std::optional<int> o; if (has & 1) o = a;
  auto c = o <=> b; return c < 0 ? -1 : c > 0 ? 1 : 0;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    // (An operand with an effect, `n++`, std::optional's `*__x`: read once.)
    expect(r.refused).toEqual([]);
    expect(r.initializers?.length).toBeGreaterThan(0);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_cmp", "yk_fcmp", "yk_wide", "yk_sign", "yk_twice"],
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(5);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    expect(linked.call("yk_fcmp", Number.NaN, 1)).toBe(2);
    expect(linked.call("yk_cmp", 3, 9)).toBe(-1);
    expect(linked.call("yk_sign", 5)).toBe(1);
    expect(linked.call("yk_twice", -4)).toBe(11);
    // (std::optional's <=>, which calls abort where it cannot be reached: an empty one is less.)
    for (const [a, b, has, want] of [
      [3, 9, 1, -1],
      [9, 3, 1, 1],
      [4, 4, 1, 0],
      [9, 3, 0, -1],
    ] as const)
      expect(linked.call("yk_opt", a, b, has), `${a} ${b} ${has}`).toBe(want);
  }, 900_000);
});
