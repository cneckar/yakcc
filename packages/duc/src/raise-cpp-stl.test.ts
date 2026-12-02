// SPDX-License-Identifier: Apache-2.0
// libstdc++'s std::unordered_map and std::shared_ptr (#1562: node_options.cc's), raised with
// Node's flags (no RTTI, no exceptions): with no refusal, and, with libstdc++'s compiled sources
// fetched beside the project (c-node's LIBSTDCXX), linked and run against what C++ computes.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { shaveCFiles } from "./__fixtures__/c-files.js";
import { type Fn, link, runInitializers } from "./__fixtures__/c-link.js";
import { shaveMusl, withMuslInit } from "./__fixtures__/c-musl.js";
import { LIBSTDCXX_FILES, hasLibstdcxx, nodeArgsFor } from "./__fixtures__/c-node.js";
import { createCMemory, createCSystem, shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/stl.cpp", import.meta.url));
const RUNTIME = fileURLToPath(new URL("./__fixtures__/c/cxx-runtime.cpp", import.meta.url));
/** libstdc++'s members its headers leave to the library (std::string's _M_replace_cold). */
const INST = fileURLToPath(new URL("./__fixtures__/c/libstdcxx-inst.cpp", import.meta.url));
const ARGS = ["-std=gnu++20", "-fno-rtti", "-fno-exceptions", "-fno-strict-aliasing"];

/** yk_map as C++ computes it: the size, and each entry's kind times value plus its key's length. */
const mapOf = (a: number, b: number): number => {
  const m = new Map<string, [number, number]>([
    ["alpha", [3, a]],
    ["beta", [2, b]],
  ]);
  const n = (b & 0x7fffffff) % 40;
  for (let i = 0; i < n; i++) if (!m.has(`k${i}`)) m.set(`k${i}`, [i, i]);
  m.delete("k0");
  let s = m.size;
  for (const [k, [kind, v]] of m) s += kind * v + k.length;
  return s | 0;
};

/** yk_strings as C++ computes it: n of each, the reversed string's first character. */
const stringsOf = (a: number): number => {
  const n = (a & 0x7fffffff) % 10;
  return n * 11111 + (n > 0 ? 97 + n - 1 : 0);
};

describe.skipIf(!hasClang)("libstdc++'s unordered_map and shared_ptr, raised", () => {
  const unit = shaveCUnit(
    FIXTURE,
    ["yk_map", "yk_shared", "yk_parser", "yk_parser2", "yk_strings", "yk_aliases"],
    ARGS,
    "clang++",
    "stl.cpp",
    [],
    true,
  );

  it("raises with no refusal", () => {
    expect([...unit.refused]).toEqual([]);
  });

  it.skipIf(!hasLibstdcxx)(
    "runs as C++ computes it, over libstdc++'s compiled hashtable",
    () => {
      const roots = [...new Set([...unit.atoms.values()].flatMap((a) => a.externals))].filter(
        (x) => !unit.atoms.has(x),
      );
      const files = shaveCFiles(
        [INST, RUNTIME, ...LIBSTDCXX_FILES],
        roots,
        nodeArgsFor,
        "clang++",
        undefined,
        // (The statics the unit uses that another file defines: shared_ptr's
        // __libc_single_threaded, cxx-runtime's.)
        [...unit.staticRefs].filter((k) => !unit.statics.has(k)),
      );
      expect(files.refused).toEqual([]);
      const libc = [...new Set([...files.externals, ...roots])].filter(
        (x) => !unit.atoms.has(x) && !files.atoms.has(x),
      );
      const musl = withMuslInit(shaveMusl([...libc, "malloc", "free"]));
      expect(musl.missing).toEqual([]);
      const memory = createCMemory();
      const system = createCSystem(memory);
      const env = link(
        new Map([...musl.atoms, ...files.atoms, ...unit.atoms]),
        false,
        memory,
        [...musl.units, ...files.units, unit],
        system.leaves as unknown as Record<string, Fn>,
      );
      env.yk_musl_init?.();
      // (Its globals, two parsers, the second made of the first, constructed as a program starts.)
      runInitializers(env as Record<string, Fn>, [...files.units, unit]);
      for (const [a, b] of [
        [0, 0],
        [7, 3],
        [-5, 39],
        [123456, 1000],
        [1, -1],
      ] as const) {
        expect(Number((env.yk_map as Fn)(a, b))).toBe(mapOf(a, b));
        expect(Number((env.yk_shared as Fn)(a))).toBe(a + 2);
        // (Its options' names times their types, its child parsers' inserted through Convert's
        // AdaptedField, --count's value, and --count's implication.)
        expect(Number((env.yk_parser as Fn)(a))).toBe(a + 105);
        // (A second parser, OptionsParser<Opts2>: its own instances of the same nested classes.)
        expect(Number((env.yk_parser2 as Fn)(a))).toBe(a + 4);
        expect(Number((env.yk_strings as Fn)(a))).toBe(stringsOf(a));
        // (A global parser's aliases, its child's inserted through std::begin and std::end.)
        expect(Number((env.yk_aliases as Fn)(a))).toBe(a + 82);
      }
    },
    1_800_000,
  );
});
