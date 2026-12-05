// SPDX-License-Identifier: Apache-2.0
/**
 * A root that no function of the unit has, by name or by symbol, is refused with that reason
 * (#1652, #1564). Before, the unit was shaved and the root was neither an atom nor a refusal: a
 * shave rooted at a base object's constructor (`C2`, the symbol code generation emits, where
 * clang's tree names the complete object's `C1`) reported nothing about it.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { shaveCFiles } from "./c-files.js";
import { shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-unknown-root-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const CXX = `struct It { int* p; int n; It(int* q); int next(); };
It::It(int* q) : p(q), n(0) {}
int It::next() { return p[n++]; }
`;
const C = "int twice(int x) { return 2 * x; }\n";

describe.skipIf(!hasClang)("a root the unit does not have", () => {
  it("is refused, and a base object's constructor names the complete object's", () => {
    const file = join(work, "it.cc");
    writeFileSync(file, CXX);
    const r = shaveCFiles([file], ["_ZN2ItC2EPi", "_ZN2It4nextEv"], ["-std=c++20"], "clang++");
    expect([...r.atoms.keys()]).toEqual(["_ZN2It4nextEv"]);
    expect(r.refusals.map((x) => [x.name, x.reason])).toEqual([
      [
        "_ZN2ItC2EPi",
        "no function of the unit is _ZN2ItC2EPi: its constructor or destructor is raised as the complete object's, _ZN2ItC1EPi",
      ],
    ]);
    // The complete object's is raised.
    const c1 = shaveCFiles([file], ["_ZN2ItC1EPi"], ["-std=c++20"], "clang++");
    expect([...c1.atoms.keys()]).toEqual(["_ZN2ItC1EPi"]);
    expect(c1.refusals).toEqual([]);
  }, 120_000);

  it("is refused by name in a C unit; one it has is raised", () => {
    const file = join(work, "twice.c");
    writeFileSync(file, C);
    const u = shaveCUnit(file, ["twice", "thrice"], [], "clang");
    expect([...u.atoms.keys()]).toEqual(["twice"]);
    expect([...u.refused]).toEqual([["thrice", "no function of the unit is thrice"]]);
  }, 120_000);
});
