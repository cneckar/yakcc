// SPDX-License-Identifier: Apache-2.0
// The C++ front end on a class's own operator new and operator delete (#1897): an object deleted
// through its base's virtual destructor is freed by the class's operator delete (a base's, as
// ICU's UMemory), with its size when that operator takes one, as its operator new made it. The
// fixture's entry point runs shaved over the memory leaves and compiled natively; each result must
// be the same.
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

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/class-delete.cpp", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "yakcc-raise-cpp-class-delete-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++ class operator delete, shaved", () => {
  const unit = shaveCUnit(
    FIXTURE,
    ["yk_class_delete"],
    ["-std=c++17"],
    "clang++",
    "class-delete.cpp",
  );

  it("shaves with no refusal", () => {
    expect([...unit.refused]).toEqual([]);
    expect(unit.atoms.has("yk_class_delete")).toBe(true);
  });

  for (const lowered of [false, true]) {
    it(`equals the C++ compiled natively (${lowered ? "lifted to a graph and lowered" : "as raised"})`, () => {
      const all = fc.sample(
        fc.tuple(fc.integer({ min: -60, max: 60 }), fc.integer({ min: -60, max: 60 })),
        { numRuns: 40, seed: lowered ? 1897 : 18971 },
      );
      const driver = join(work, "driver.c");
      writeFileSync(
        driver,
        `#include <stdio.h>
int yk_class_delete(int, int);
int main(void) {
  int a, b;
  while (scanf("%d %d", &a, &b) == 2) printf("%d\\n", yk_class_delete(a, b));
  return 0;
}
`,
      );
      const obj = join(work, "class-delete.o");
      const exe = join(work, "class-delete");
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
          return String((env.yk_class_delete as Fn)(a, b));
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
