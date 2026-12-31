// SPDX-License-Identifier: Apache-2.0
// A local named like a member function its body calls (#2895). `X.msd()` is written as the
// function `msd(X)`, so a local `msd` would hide it, and `let msd = msd(X);` throws where it runs:
// the lift refuses that. The local is renamed, as one named like a plain function already was.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { liftAtom } from "./lift.js";
import { shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-cpp-member-shadow-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++: a local named like a member function it calls", () => {
  it("is renamed, so the raised text lifts (V8's BasePowerOfTwo and PutAt)", () => {
    const file = join(work, "shadow.cpp");
    writeFileSync(
      file,
      `struct Digits {
  int n;
  int len() const { return n; }
  int msd() const { return n * 2; }
};
extern "C" int yk_shadow(int a, int b) {
  Digits X{a};
  int len = X.len();
  int msd = X.msd() + b;
  return len * 10 + msd;
}
`,
    );
    const unit = shaveCUnit(file, ["yk_shadow"], ["-std=c++17"], "clang++", "shadow.cpp");
    expect([...unit.refused]).toEqual([]);
    const source = unit.atoms.get("yk_shadow")?.source ?? "";
    expect(source).toMatch(/let len_v = len\(/);
    expect(source).toMatch(/let msd_v = \(\(msd\(/);
    expect(() => liftAtom(source)).not.toThrow();
  });
});
