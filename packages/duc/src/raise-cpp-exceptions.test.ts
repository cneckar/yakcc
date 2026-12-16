// SPDX-License-Identifier: Apache-2.0
// The C++ front end on exceptions (#1364): throw, try and catch by class (by reference or by value),
// a pointer to a class (adjusted to a base), scalar and `...`, rethrow, a throw in an expression, noexcept,
// and the destructors an exception leaving a block runs. The fixture's entry points run shaved
// over the memory leaves and compiled natively; each result must be the same.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { shaveCFiles } from "./c-files.js";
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
  ["yk_byvalue", 2],
  ["yk_pointer", 2],
  ["yk_throwexpr", 2],
  ["yk_dropped", 2],
];

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-cpp-exceptions-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("C++ exceptions, shaved", () => {
  const unit = shaveCUnit(
    FIXTURE,
    [...ENTRIES.map(([n]) => n), "yk_noexcept"],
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

  it("frees what each call allocates, the frames an exception leaves and its objects", () => {
    for (const lowered of [false, true]) {
      const memory = createCMemory();
      const leaves = memory.leaves as unknown as Record<string, Fn>;
      let live = 0;
      const env = link(unit.atoms, lowered, memory, [unit], {
        __ykAlloc: (n, a) => {
          live++;
          return (leaves.__ykAlloc as Fn)(n, a);
        },
        __ykFree: (p) => {
          if (p !== 0) live--;
          return (leaves.__ykFree as Fn)(p);
        },
      });
      const arity = new Map(ENTRIES);
      const leaks = cases(7).flatMap(([n, a, b]) => {
        const before = live;
        (env[n] as Fn)(...(arity.get(n) === 1 ? [a] : [a, b]));
        return live === before ? [] : [`${n} ${a} ${b}: ${live - before}`];
      });
      expect(leaks.slice(0, 8)).toEqual([]);
    }
  }, 900_000);

  it("ends the program when an exception leaves a function that throws nothing, as C++ does", () => {
    const driver = join(work, "noexcept.c");
    writeFileSync(
      driver,
      '#include <stdio.h>\n#include <stdlib.h>\nint yk_noexcept(int);\nint main(int c, char **v) { printf("%d\\n", yk_noexcept(atoi(v[1]))); return 0; }\n',
    );
    const obj = join(work, "noexcept.o");
    const bin = join(work, "noexcept");
    execFileSync("clang++", ["-std=c++17", "-O0", "-fwrapv", "-c", FIXTURE, "-o", obj]);
    execFileSync("clang++", ["-O0", "-x", "c", driver, "-x", "none", obj, "-o", bin]);
    // Caught inside, returned, an exception leaving the noexcept function, and one leaving a
    // destructor (noexcept of its own).
    const inputs = [4, 3, -4, -3, 250, 150, 120];
    const want = inputs.map((a) => {
      const r = spawnSync(bin, [String(a)], { encoding: "utf8" });
      return r.signal === "SIGABRT" ? "abort" : r.stdout.trim();
    });
    expect(want.filter((w) => w === "abort").length).toBe(3);
    for (const lowered of [false, true]) {
      const env = link(unit.atoms, lowered, createCMemory(), [unit], {
        abort: () => {
          throw new Error("abort");
        },
      });
      const got = inputs.map((a) => {
        try {
          return String((env.yk_noexcept as Fn)(a));
        } catch (e) {
          if ((e as Error).message === "abort") return "abort";
          throw e;
        }
      });
      expect(got).toEqual(want);
    }
  }, 300_000);

  it("refuses what it does not raise exactly, each with its reason", () => {
    const cases: [string, string][] = [
      [
        'static int g(int* p) { return *p + 1; } extern "C" int f(int a) { try { if (a) throw a; } catch (int x) { return g(&x); } return 0; }',
        "a handler's variable whose address is taken",
      ],
    ];
    cases.forEach(([source, reason], i) => {
      const file = join(work, `refused${i}.cpp`);
      writeFileSync(file, `${source}\n`);
      const u = shaveCUnit(file, ["f"], ["-std=c++17"], "clang++", `refused${i}.cpp`);
      expect([...u.refused].map(([, r]) => r).join("; ")).toContain(reason);
    });
  }, 120_000);

  it("does not unwind a C unit, nor a unit whose `catch (` is only in a comment or a literal (#2153)", () => {
    const body =
      "int f(int a) { int b[4] = {a, 1, 2, 3}; return g(&b[a & 3]) + (m[0] == 'h') + ('(' == a); }";
    const head =
      '/* } catch (t) { */\nstatic const char* m = "handled with catch (x)"; // catch (e)\n';
    const units: [string, string, string][] = [
      ["plain.c", "clang", `${head}int g(int*);\n${body}\n`],
      ["plain.cpp", "clang++", `${head}extern "C" int g(int*);\nextern "C" ${body}\n`],
    ];
    for (const [name, clang, source] of units) {
      const file = join(work, name);
      writeFileSync(file, source);
      const u = shaveCUnit(file, ["f"], [], clang, name);
      expect([...u.refused], name).toEqual([]);
      expect(u.atoms.get("f")?.source, name).not.toContain("try {");
    }
  }, 120_000);
});

// Across units (shaveCFiles): one unit throws through blocks that destroy their objects, and
// catches nothing; another catches. A program with a handler anywhere unwinds in every unit.
describe.skipIf(!hasClang)("C++ exceptions across units", () => {
  const thrower = join(work, "thrower.cpp");
  const catcher = join(work, "catcher.cpp");
  writeFileSync(
    thrower,
    `struct Oops {
  int code;
  explicit Oops(int c) : code(c) {}
  virtual ~Oops() {}
};
int trail2;
struct Mark {
  int v;
  explicit Mark(int x) : v(x) {}
  ~Mark() { trail2 = (trail2 * 3 + v) % 100003; }
};
int deep(int a) {
  Mark m(a & 7);
  if (a < -20) throw Oops(a);
  if (a % 4 == 0) throw a;
  return a * 2;
}
int middle(int a) {
  Mark m(a & 3);
  { Mark n(5); return deep(a) + deep(a + 1); }
}
`,
  );
  writeFileSync(
    catcher,
    `struct Oops {
  int code;
  explicit Oops(int c) : code(c) {}
  virtual ~Oops() {}
};
extern int trail2;
int middle(int a);
extern "C" int yk_across(int a) {
  trail2 = 0;
  int r;
  try {
    r = middle(a);
  } catch (const Oops& e) {
    r = 1000 + e.code;
  } catch (int x) {
    r = 2000 + x;
  }
  return r * 31 + trail2;
}
`,
  );

  it("each unit's blocks destroy their objects as the exception leaves them, as native C++", () => {
    const shaved = shaveCFiles([thrower, catcher], ["yk_across"], ["-std=c++17"], "clang++");
    expect(shaved.refused).toEqual([]);
    const objs = [thrower, catcher].map((f) => {
      const o = `${f}.o`;
      execFileSync("clang++", ["-std=c++17", "-O0", "-fwrapv", "-c", f, "-o", o]);
      return o;
    });
    const driver = join(work, "across.c");
    writeFileSync(
      driver,
      '#include <stdio.h>\n#include <stdlib.h>\nint yk_across(int);\nint main(int c, char **v) { for (int i = 1; i < c; i++) printf("%d\\n", yk_across(atoi(v[i]))); return 0; }\n',
    );
    const bin = join(work, "across");
    execFileSync("clang++", ["-O0", "-x", "c", driver, "-x", "none", ...objs, "-o", bin]);
    const inputs = Array.from({ length: 41 }, (_, i) => i - 30);
    const want = execFileSync(bin, inputs.map(String), { encoding: "utf8" }).trim().split("\n");
    for (const lowered of [false, true]) {
      const env = link(shaved.atoms, lowered, createCMemory(), shaved.units);
      expect(inputs.map((a) => String((env.yk_across as Fn)(a)))).toEqual(want);
    }
  }, 300_000);
});
