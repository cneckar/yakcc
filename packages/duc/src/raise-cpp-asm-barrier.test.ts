// SPDX-License-Identifier: Apache-2.0
// The C++ front end on an empty asm statement (a compiler barrier, no instruction) written in a
// header's macro, in a constructor and a destructor (#1897: ICU's Char16Ptr, U_ALIASING_BARRIER):
// clang's IR defines only the base-object constructor and destructor, so the barrier is known
// empty by that symbol. The fixture's entry point runs shaved over the memory leaves and compiled
// natively; each result must be the same.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { createCMemory, shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/asm-barrier.cpp", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "yakcc-raise-cpp-asm-barrier-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++ empty asm barrier in a header macro, shaved", () => {
  const unit = shaveCUnit(
    FIXTURE,
    ["yk_asm_barrier"],
    ["-std=c++17"],
    "clang++",
    "asm-barrier.cpp",
  );

  it("shaves with no refusal", () => {
    expect([...unit.refused]).toEqual([]);
    expect(unit.atoms.has("yk_asm_barrier")).toBe(true);
  });

  for (const lowered of [false, true]) {
    it(`equals the C++ compiled natively (${lowered ? "lifted to a graph and lowered" : "as raised"})`, () => {
      const all = fc.sample(
        fc.tuple(fc.integer({ min: -60, max: 60 }), fc.integer({ min: -60, max: 60 })),
        { numRuns: 40, seed: lowered ? 18972 : 18973 },
      );
      const driver = join(work, "driver.c");
      writeFileSync(
        driver,
        `#include <stdio.h>
int yk_asm_barrier(int, int);
int main(void) {
  int a, b;
  while (scanf("%d %d", &a, &b) == 2) printf("%d\\n", yk_asm_barrier(a, b));
  return 0;
}
`,
      );
      const obj = join(work, "asm-barrier.o");
      const exe = join(work, "asm-barrier");
      execFileSync("clang++", ["-std=c++17", "-O0", "-fwrapv", "-c", FIXTURE, "-o", obj]);
      execFileSync("clang++", ["-O0", "-x", "c", driver, "-x", "none", obj, "-o", exe]);
      const want = execFileSync(exe, {
        input: `${all.map((c) => c.join(" ")).join("\n")}\n`,
        encoding: "utf8",
      })
        .trim()
        .split("\n");
      const env = link(unit.atoms, lowered, createCMemory(), [unit]);
      const got = all.map(([a, b]) => {
        try {
          return String((env.yk_asm_barrier as Fn)(a, b));
        } catch (e) {
          return `trap: ${(e as Error).message}`;
        }
      });
      const bad = got.flatMap((g, i) =>
        g === want[i] ? [] : [`${all[i]?.join(" ")}: shaved ${g}, C++ ${want[i]}`],
      );
      expect(bad.slice(0, 8)).toEqual([]);
    }, 300_000);
  }
});
