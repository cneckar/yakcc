// SPDX-License-Identifier: Apache-2.0
// A lambda that reads its enclosing function's static local (#1652; ada's idna::is_label_valid,
// whose `is_l_or_d` searches its `constexpr static uint32_t L[]`): the lambda is a function of its
// own, so the static is the enclosing function's, keyed as that function keys it. Equal to the
// same C++ compiled natively; a written one too, each vector from the statics as the program
// starts, as each native call is a process of its own.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-lambda-static-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("a lambda reading its enclosing function's static local, raised", () => {
  it("a constant table and a counter, equal to native", () => {
    const file = join(work, "lambda.cpp");
    writeFileSync(
      file,
      `#include <cstdint>
extern "C" int yk_in(uint32_t c) {
  constexpr static uint32_t L[] = {1, 5, 9, 0xa872};
  auto is_l = [](uint32_t code) {
    for (uint32_t x : L) if (x == code) return true;
    return false;
  };
  return is_l(c) ? 1 : is_l(c + 1) ? 2 : 0;
}
extern "C" int yk_count(int n) {
  static int calls = 0;
  auto bump = [](int k) { calls += k; return calls; };
  bump(n);
  return bump(1);
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    expect(linked.call("yk_in", 5)).toBe(1);
    expect(linked.call("yk_in", 4)).toBe(2);
    expect(linked.call("yk_in", 0xa872)).toBe(1);
    expect(linked.call("yk_in", 7)).toBe(0);
    // (A written static is one object across calls, the enclosing function's and the lambda's.)
    expect(linked.call("yk_count", 2)).toBe(3);
    expect(linked.call("yk_count", 0)).toBe(4);
    // (Vectors for both: each call from the statics as the program starts, as each native call
    // starts its process afresh.)
    const only = ["yk_in", "yk_count"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    for (const fv of vectors) {
      expect(fv.vectors.length, fv.name).toBeGreaterThan(8);
      expect(checkVectors(linkRaised(r), fv).failures, fv.name).toEqual([]);
    }
  }, 900_000);
});
