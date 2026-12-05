// SPDX-License-Identifier: Apache-2.0
// A C++ unit's startup and its members' types (#1364, #1652's evidence):
// - a member whose type the record layout spells by a qualified typedef (libstdc++'s
//   `__cmp_cat::type _M_value` in std::strong_ordering) is that typedef's type, though the unit
//   lays out a record of the typedef's last name (`type`);
// - an initializer that cannot run (it calls a refused function) leaves its global unconstructed
//   and the rest linked, not every function's evidence lost;
// - a global initialized with another's address as an integer (`reinterpret_cast<uint64_t>`) holds
//   that address (#1564).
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

const work = mkdtempSync(join(tmpdir(), "yakcc-initializers-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("a C++ unit's startup, raised", () => {
  it("a member of a qualified typedef's type, its last name a record's, equal to native", () => {
    const file = join(work, "member.cpp");
    writeFileSync(
      file,
      `struct type { int a, b; };
namespace yk::cat { using type = signed char; }
struct ord {
  yk::cat::type v;
  constexpr explicit ord(int x) : v(yk::cat::type(x)) {}
};
static ord yk_less(-1), yk_more(1);
extern "C" int yk_sum(int x) { ord o(x); return o.v + yk_less.v * 10 + yk_more.v * 100; }
`,
    );
    const r = raise({ kind: "c", files: [file] });
    expect(r.refused).toEqual([]);
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file] }, r, {
      only: ["yk_sum"],
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    expect(linked.uninitialized).toEqual([]);
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    // (A signed char: 300 wraps.)
    expect(linked.call("yk_sum", 300)).toBe(44 - 10 + 100);
  }, 900_000);

  it("an initializer calling a refused function leaves the rest linked", () => {
    const file = join(work, "refused.cpp");
    writeFileSync(
      file,
      `static int yk_start() { try { return 7; } catch (...) { return 8; } }
static int yk_g = yk_start();
extern "C" int yk_read() { return yk_g; }
extern "C" int yk_twice(int x) { return x * 2; }
`,
    );
    const r = raise({ kind: "c", files: [file] });
    expect(r.refused.map((x) => x.reason)).toContain(
      "a try whose handler handles the exception (it does not rethrow)",
    );
    expect(r.initializers?.length).toBeGreaterThan(0);
    const linked = linkRaised(r);
    expect(linked.uninitialized).toHaveLength(r.initializers?.length ?? 0);
    expect(linked.uninitialized[0]?.reason).toMatch(/no atom or leaf for/);
    expect(linked.call("yk_twice", 21)).toBe(42);
  }, 900_000);

  it("a global initialized with another's address as an integer holds that address", () => {
    const file = join(work, "address.cpp");
    writeFileSync(
      file,
      `#include <stdint.h>
static uint64_t limit = 5;
extern "C" uint64_t addr = reinterpret_cast<uint64_t>(&limit);
extern "C" uint64_t yk_bump(uint64_t x) { *reinterpret_cast<uint64_t *>(addr) += x; return limit; }
`,
    );
    const r = raise({ kind: "c", files: [file] });
    expect(r.refused).toEqual([]);
    const linked = linkRaised(r);
    expect(linked.uninitialized).toEqual([]);
    expect(linked.call("yk_bump", 3n)).toBe(8n);
  }, 900_000);
});
