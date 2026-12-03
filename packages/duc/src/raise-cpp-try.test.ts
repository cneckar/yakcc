// SPDX-License-Identifier: Apache-2.0
// C++'s try (#1364): a throw ends the program (no handler is raised), so a try whose every handler
// ends by rethrowing (libstdc++'s `__catch(...) { cleanup; __throw_exception_again; }`, in
// std::_Temporary_buffer, which std::stable_sort uses) is its block; one whose handler handles the
// exception is refused. Equal to the same C++ compiled natively.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-try-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++'s try, raised", () => {
  it("a try whose handlers rethrow is its block; one that handles is refused", () => {
    const file = join(work, "try.cpp");
    writeFileSync(
      file,
      `#include <algorithm>
static int yk_cleanups;
extern "C" int yk_guarded(int a, int b) {
  int r = 0;
  try { r = a * 3 + b; if (r > 100) r -= 7; }
  catch (int) { ++yk_cleanups; throw; }
  catch (...) { ++yk_cleanups; throw; }
  return r + yk_cleanups;
}
extern "C" int yk_handled(int a) { try { return a + 1; } catch (...) { return 0; } }
// std::stable_sort's temporary buffer (its constructor's try rethrows). (Of ints it constructs
// nothing: its elements are written before they are read.)
extern "C" int yk_stable(int a, int b, int c) {
  int v[4] = {a, b, c, a ^ b};
  std::_Temporary_buffer<int *, int> buf(v, 4);
  int n = (int)buf.size(), s = 0;
  for (int i = 0; i < n; i++) buf.begin()[i] = v[i] * (i + 1);
  for (int i = 0; i < n; i++) s = s * 7 + buf.begin()[i];
  return n == 0 ? -1 : s;
}
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++17"] });
    expect(r.refused.map((x) => `${x.name}: ${x.reason}`)).toEqual([
      "yk_handled: a try whose handler handles the exception (it does not rethrow)",
    ]);
    const only = ["yk_guarded", "yk_stable"];
    const { vectors, skipped } = differentialVectors(
      { kind: "c", files: [file], args: ["-std=c++17"] },
      r,
      { only },
    );
    expect(skipped.filter((s) => only.includes(s.name) && !/C library/.test(s.reason))).toEqual([]);
    expect(vectors.map((v) => v.name).sort()).toEqual(only);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.vectors.length, fv.name).toBeGreaterThan(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    expect(linked.call("yk_guarded", 40, 5)).toBe(118);
  }, 900_000);
});
