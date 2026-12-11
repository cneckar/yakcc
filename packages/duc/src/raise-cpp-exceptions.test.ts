// SPDX-License-Identifier: Apache-2.0
// The C++ front end on exceptions (#1364): throw, try and catch by class, scalar and `...`, rethrow,
// and the destructors an exception leaving a block runs. The fixture's entry points run shaved
// over the memory leaves and compiled natively; each result must be the same.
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

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/exceptions.cpp", import.meta.url));
/** Each entry point and its arity. */
const ENTRIES: readonly [string, number][] = [
  ["yk_catch", 2],
  ["yk_rethrow", 2],
  ["yk_loop", 2],
  ["yk_nested", 2],
];

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-cpp-exceptions-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++ exceptions, shaved", () => {
  const unit = shaveCUnit(
    FIXTURE,
    ENTRIES.map(([n]) => n),
    ["-std=c++17"],
    "clang++",
    "exceptions.cpp",
  );

  it("every entry, and every member function and constructor it uses, shaves with no refusal", () => {
    expect([...unit.refused]).toEqual([]);
    for (const [n] of ENTRIES) expect(unit.atoms.has(n), n).toBe(true);
  });

  const cases = (seed: number): [string, number, number][] =>
    ENTRIES.flatMap(([n]) =>
      fc
        .sample(fc.tuple(fc.integer({ min: -60, max: 60 }), fc.integer({ min: -60, max: 60 })), {
          numRuns: 40,
          seed,
        })
        .map(([a, b]): [string, number, number] => [n, a, b]),
    );

  let exe = "";
  const native = (all: readonly [string, number, number][]): string[] => {
    if (exe === "") {
      const driver = join(work, "driver.c");
      writeFileSync(
        driver,
        `#include <stdio.h>
#include <string.h>
${ENTRIES.map(([n, k]) => `int ${n}(${Array.from({ length: k }, () => "int").join(", ")});`).join("\n")}
int main(void) {
  char f[64]; int a, b;
  while (scanf("%63s %d %d", f, &a, &b) == 3) {
${ENTRIES.map(([n, k]) => `    if (!strcmp(f, "${n}")) printf("%d\\n", ${n}(${k === 1 ? "a" : "a, b"}));`).join("\n")}
  }
  return 0;
}
`,
      );
      const obj = join(work, "exceptions.o");
      execFileSync("clang++", ["-std=c++17", "-O0", "-fwrapv", "-c", FIXTURE, "-o", obj]);
      exe = join(work, "exceptions");
      execFileSync("clang++", ["-O0", "-x", "c", driver, "-x", "none", obj, "-o", exe]);
    }
    return execFileSync(exe, {
      input: `${all.map((c) => c.join(" ")).join("\n")}\n`,
      encoding: "utf8",
    })
      .trim()
      .split("\n");
  };

  for (const lowered of [false, true]) {
    it(`each entry equals the C++ compiled natively (${lowered ? "lifted to a graph and lowered" : "as raised"})`, () => {
      const all = cases(lowered ? 1364 : 13641);
      const want = native(all);
      const env = link(unit.atoms, lowered, createCMemory(), [unit]);
      const arity = new Map(ENTRIES);
      const got = all.map(([n, a, b]) =>
        String((env[n] as Fn)(...(arity.get(n) === 1 ? [a] : [a, b]))),
      );
      const bad = got.flatMap((g, i) =>
        g === want[i] ? [] : [`${all[i]?.join(" ")}: shaved ${g}, C++ ${want[i]}`],
      );
      expect(bad.slice(0, 8)).toEqual([]);
    }, 900_000);
  }

  it("refuses what it does not raise exactly, each with its reason", () => {
    const cases: [string, string][] = [
      [
        'struct E { int v; explicit E(int x) : v(x) {} virtual ~E() {} }; extern "C" int f(int a) { try { if (a) throw E(a); } catch (E e) { return e.v; } return 0; }',
        "a handler catching struct E by value",
      ],
      [
        'struct E { int v; explicit E(int x) : v(x) {} virtual ~E() {} }; extern "C" int f(int a) { static E e(1); try { if (a) throw &e; } catch (E* p) { return p->v; } return 0; }',
        "a handler catching a pointer to a class",
      ],
      [
        'static int n; struct E { int v; ~E() { n++; } }; extern "C" int f(int a) { try { if (a) throw E{a}; } catch (E& e) { return e.v; } return n; }',
        "a thrown struct E, whose destructor is neither trivial nor virtual",
      ],
      [
        'extern "C" int f(int a) { try { return a > 0 ? a : throw 1; } catch (int x) { return x; } }',
        // (A conditional's operand is raised as a place: refused there, by its kind.)
        "CXXThrowExpr",
      ],
    ];
    cases.forEach(([source, reason], i) => {
      const file = join(work, `refused${i}.cpp`);
      writeFileSync(file, `${source}\n`);
      const u = shaveCUnit(file, ["f"], ["-std=c++17"], "clang++", `refused${i}.cpp`);
      expect([...u.refused].map(([, r]) => r).join("; ")).toContain(reason);
    });
  }, 120_000);
});
