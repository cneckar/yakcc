// SPDX-License-Identifier: Apache-2.0
// C++ that V8's context setup needed of the shaver (DEC-DUC-V8-NATIVE-CONTEXT-001), shaved: equal
// to the same code compiled natively.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link, runInitializers } from "./__fixtures__/c-link.js";
import { shaveMusl } from "./__fixtures__/c-musl.js";
import { createCMemory, createCSystem, shaveCUnit } from "./raise-c.js";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const FIXTURE = here("./__fixtures__/cxx/v8-context.cc");
const work = mkdtempSync(join(tmpdir(), "yakcc-cxx-context-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("C++ as V8's context setup has it", () => {
  it("std::atomic of a class, compare-exchange of a double by its bytes, a type trait of a private type, the typed overflow builtins, a trap, and a class template instance named by an enumerator another scoped enumeration also has, and the address of a vector element as its base, equal native", () => {
    writeFileSync(
      join(work, "main.cc"),
      `#include "${FIXTURE}"\n#include <cstdio>\nint main() { printf("%d %d %d %d %d %d %d %d\\n", atomics(5), atomics(-2), overflows(70000, 70000), overflows(-3, 5), overflows(1 << 30, 4), checked(21), v8::enter(2), object_cache(4)); }\n`,
    );
    execFileSync("clang++", ["-std=c++20", "-w", "main.cc", "-o", "main"], { cwd: work });
    const want = execFileSync(join(work, "main"), { encoding: "utf8" }).trim();
    const unit = shaveCUnit(
      FIXTURE,
      ["_Z7atomicsi", "_Z9overflowsii", "_Z7checkedi", "_ZN2v85enterEi", "_Z12object_cachei"],
      ["-std=c++20"],
      "clang++",
      "v8-context.cc",
      [],
      true,
    );
    expect([...unit.refused]).toEqual([]);
    // (The trap, as the kernel delivers `ud2`: SIGILL sent to the thread, in a loop.)
    const trap = [...unit.atoms.entries()].find(([k]) => k.includes("HandleFailure"))?.[1];
    expect(JSON.stringify(trap)).toMatch(/for \(;;\) \{.*__yk_syscall\(200n, __yk_syscall\(186n/);
    const musl = shaveMusl(["strlen"]);
    for (const lowered of [false, true]) {
      const memory = createCMemory();
      const system = createCSystem(memory);
      const env = link(
        new Map([...musl.atoms, ...unit.atoms]),
        lowered,
        memory,
        [...musl.units, unit],
        system.leaves as unknown as Record<string, Fn>,
      );
      runInitializers(env as Record<string, Fn>, [unit]);
      const got = [
        (env._Z7atomicsi as Fn)(5),
        (env._Z7atomicsi as Fn)(-2),
        (env._Z9overflowsii as Fn)(70000, 70000),
        (env._Z9overflowsii as Fn)(-3, 5),
        (env._Z9overflowsii as Fn)(1 << 30, 4),
        (env._Z7checkedi as Fn)(21),
        (env._ZN2v85enterEi as Fn)(2),
        (env._Z12object_cachei as Fn)(4),
      ].join(" ");
      expect(got).toBe(want);
    }
  }, 600_000);

  // (Running it needs libstdc++'s compiled hashtable, fetched beside the project: see
  // raise-cpp-stl.test.ts.)
  it("an unordered_map whose hash codes are cached (V8's Heap): `_Hash_node_value<.., __hash_cached::value>` by its value in the symbol", () => {
    const unit = shaveCUnit(
      FIXTURE,
      ["_Z6hashedi"],
      ["-std=c++20"],
      "clang++",
      "v8-context.cc",
      [],
      true,
    );
    expect([...unit.refused]).toEqual([]);
    expect([...unit.atoms.keys()].some((k) => k.includes("_M_key_equals"))).toBe(true);
  }, 600_000);
});
