// SPDX-License-Identifier: Apache-2.0
/**
 * raise-llvm.ts (DEC-DUC-COMPILED-IR-001, #1517): rustc's LLVM IR, written as C, computes what
 * rustc's own build computes, and lane:c's C front end raises all of it to atoms.
 *
 * The fixture (src/__fixtures__/rust-core1) is a `no_std` crate's four functions and everything they
 * reach in `core`, built from source: UTF-8 validation, string iteration, sorting, 128-bit
 * arithmetic, and core::fmt through `dyn Write` (vtables, calls through pointers, float formatting).
 * Its IR is vendored, cut to what the four functions reach, so CI needs clang and no Rust; rustc's
 * outputs on the generated inputs are vendored too (scripts/rust-ir-fixture.ts regenerates both).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { shaveCUnit } from "./raise-c.js";
import { cName, llvmClosure, llvmToC, parseModule } from "./raise-llvm.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const FIXTURE = fileURLToPath(new URL("./__fixtures__/rust-core1/", import.meta.url));
const IR = readFileSync(join(FIXTURE, "closure.ll"), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "yakcc-raise-llvm-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("raise-llvm: the IR read", () => {
  it("reads every function of the fixture, and writes every one as C", () => {
    const m = parseModule(IR);
    expect(m.functions.length).toBeGreaterThan(1000);
    const r = llvmToC(IR);
    expect([...r.refused]).toEqual([]);
    expect(r.defined.length).toBe(m.functions.length);
    for (const e of ["yk_count_words", "yk_sort_desc", "yk_mulmod", "yk_format"])
      expect(r.defined).toContain(e);
  });

  it("cuts modules to what entries reach, renaming a private name two modules both define", () => {
    const a = [
      "@p = private constant i64 1",
      "define i64 @f() {",
      "start:",
      "  %x = load i64, ptr @p, align 8",
      "  %y = call i64 @g()",
      "  %z = add i64 %x, %y",
      "  ret i64 %z",
      "}",
      "define i64 @unused() {",
      "start:",
      "  ret i64 0",
      "}",
    ].join("\n");
    const b = [
      "@p = private constant i64 2",
      "define i64 @g() {",
      "start:",
      "  %x = load i64, ptr @p, align 8",
      "  ret i64 %x",
      "}",
    ].join("\n");
    const cut = llvmClosure([a, b], ["f"]);
    expect(cut).toContain("@p.m0 = private constant i64 1");
    expect(cut).toContain("@p.m1 = private constant i64 2");
    expect(cut).not.toContain("@unused");
    expect(
      parseModule(cut)
        .functions.map((f) => f.name)
        .sort(),
    ).toEqual(["f", "g"]);
  });

  it("reads a byte string's escapes, a backslash among them", () => {
    const m = parseModule('@s = private constant [4 x i8] c"a\\\\\\0Az"');
    expect(m.globals[0]?.init).toEqual({ k: "cstr", bytes: [97, 92, 10, 122] });
  });

  it("names any LLVM name as a C identifier, distinctly", () => {
    expect(cName("yk_mulmod")).toBe("yk_mulmod");
    expect(cName("alloc_1.m0")).toBe("ll_alloc_1_2em0");
    expect(cName("a.b")).not.toBe(cName("a_b"));
  });
});

describe.skipIf(!hasClang)("raise-llvm: the C computes what rustc's build computes", () => {
  const r = llvmToC(IR);
  const cc = join(scratch, "core1.cc");
  writeFileSync(cc, r.source);

  it("compiles with clang, and equals rustc's build on every generated input", () => {
    const obj = join(scratch, "core1.o");
    execFileSync("clang++", [
      "-std=c++20",
      "-O0",
      "-Werror",
      "-Wno-unused-label",
      "-c",
      cc,
      "-o",
      obj,
    ]);
    const exe = join(scratch, "core1");
    execFileSync("clang", ["-O0", join(FIXTURE, "driver.c"), obj, "-o", exe]);
    const got = execFileSync(exe, {
      input: readFileSync(join(FIXTURE, "inputs.txt")),
      timeout: 60_000,
    }).toString();
    const want = readFileSync(join(FIXTURE, "expected.txt"), "utf8");
    const g = got.split("\n");
    const w = want.split("\n");
    expect(g.length).toBe(w.length);
    for (let i = 0; i < w.length; i++) expect(g[i], `case ${i + 1}`).toBe(w[i]);
  }, 120_000);

  it("is raised to atoms by the C front end, every function", () => {
    const unit = shaveCUnit(cc, r.defined, ["-std=c++20"]);
    expect([...unit.refused].map(([n, why]) => `${n}: ${String(why)}`)).toEqual([]);
    for (const name of r.defined) expect(unit.atoms.has(name), name).toBe(true);
  }, 600_000);
});
