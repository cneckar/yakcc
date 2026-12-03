// SPDX-License-Identifier: Apache-2.0
// `__builtin_LINE()` and `__builtin_FILE()` (clang's SourceLocExpr), which glibc's C++ `assert`
// expands to (#1364): raised to where they are, as clang computes it (in a macro, the line its
// invocation ends on), and equal to the same C++ compiled natively. One in a default argument,
// whose value is the caller's location, is refused.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-source-loc-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("__builtin_LINE and __builtin_FILE, raised (glibc's C++ assert)", () => {
  it("each is where it is, natively and as an atom; assert's file and line", () => {
    const file = join(work, "where.cpp");
    writeFileSync(
      file,
      `#include <assert.h>
extern "C" unsigned yk_line(int x) { return __builtin_LINE() + (unsigned)x; }
extern "C" unsigned yk_file(int x) { return (unsigned)(unsigned char)__builtin_FILE()[x & 15]; }
#define WHERE() __builtin_LINE()
extern "C" unsigned yk_macro(int x) { return WHERE(
  ) * 10 + (unsigned)x; }
extern "C" int yk_check(int x) {
  assert(x != 7 &&
         x != 9);
  return x * 2;
}
`,
    );
    const args = ["-std=c++20"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only: ["yk_line", "yk_file", "yk_macro"],
    });
    expect(skipped).toEqual([]);
    expect(vectors).toHaveLength(3);
    const linked = linkRaised(r);
    for (const fv of vectors) {
      expect(fv.unreturned, fv.name).toBe(0);
      expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    }
    expect(linked.call("yk_line", 0)).toBe(2);
    // (In a macro: the line its invocation's `)` is on.)
    expect(linked.call("yk_macro", 0)).toBe(60);
    // assert: the failing condition's file and line (where `assert(...)` ends), to __assert_fail.
    const failed = {
      ...r,
      functions: [
        ...r.functions,
        {
          name: "__assert_fail",
          typescript:
            "export function f(e: number, file: number, line: number, fn: number): void { throw new Error(`${file} ${line}`); }",
          links: [],
        },
      ],
    };
    const checked = linkRaised(failed);
    expect(checked.call("yk_check", 3)).toBe(6);
    let thrown = "";
    try {
      checked.call("yk_check", 9);
    } catch (e) {
      thrown = (e as Error).message;
    }
    const [at, line] = thrown.split(" ").map(Number);
    expect(line).toBe(9);
    const bytes = checked.memory.get(at as number, file.length + 1);
    expect(new TextDecoder().decode(bytes)).toBe(`${file}\0`);
  }, 900_000);

  it("one in a default argument (the caller's location) is refused", () => {
    const file = join(work, "default.cpp");
    writeFileSync(
      file,
      `static unsigned at(unsigned line = __builtin_LINE()) { return line; }
extern "C" unsigned yk_here(void) { return at(); }
`,
    );
    const r = raise({ kind: "c", files: [file], args: ["-std=c++20"] });
    expect(r.refused.map((x) => x.reason)).toContain(
      "a default argument's SourceLocExpr (the caller's location)",
    );
  }, 900_000);
});
