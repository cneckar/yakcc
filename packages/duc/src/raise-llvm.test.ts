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
import { cName, llvmClosure, llvmShards, llvmToC, parseModule } from "./raise-llvm.js";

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

  it("keeps a global's definition over another module's declaration of it", () => {
    const a = [
      "@t = external thread_local global i64",
      "define i64 @f() {",
      "start:",
      "  %x = load i64, ptr @t, align 8",
      "  ret i64 %x",
      "}",
    ].join("\n");
    const cut = llvmClosure([a, "@t = thread_local global i64 7, align 8"], ["f"]);
    expect(cut).toContain("@t = thread_local global i64 7");
    expect(cut).not.toContain("external thread_local");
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

describe.skipIf(!hasClang)(
  "raise-llvm: x86 intrinsics and the one inline assembly it writes",
  () => {
    const ir = [
      "define i64 @carry(i8 %c, i64 %a, i64 %b) {",
      "start:",
      "  %r = call { i8, i64 } @llvm.x86.addcarry.64(i8 %c, i64 %a, i64 %b)",
      "  %o = extractvalue { i8, i64 } %r, 0",
      "  %s = extractvalue { i8, i64 } %r, 1",
      "  %z = zext i8 %o to i64",
      "  %x = xor i64 %s, %z",
      "  ret i64 %x",
      "}",
      "define i64 @borrow(i8 %c, i64 %a, i64 %b) {",
      "start:",
      "  %r = call { i8, i64 } @llvm.x86.subborrow.64(i8 %c, i64 %a, i64 %b)",
      "  %o = extractvalue { i8, i64 } %r, 0",
      "  %s = extractvalue { i8, i64 } %r, 1",
      "  %z = zext i8 %o to i64",
      "  %x = add i64 %s, %z",
      "  ret i64 %x",
      "}",
      "define i64 @divrem(i64 %hi, i64 %lo, i64 %d) {",
      "start:",
      '  %0 = call { i64, i64 } asm inteldialect "div ${2:q}", "=&{dx},=&{ax},r,0,1,~{dirflag},~{fpsr},~{flags}"(i64 %d, i64 %hi, i64 %lo)',
      "  %r = extractvalue { i64, i64 } %0, 0",
      "  %q = extractvalue { i64, i64 } %0, 1",
      "  %x = mul i64 %q, 1000003",
      "  %y = add i64 %x, %r",
      "  ret i64 %y",
      "}",
      "define double @lg(double %x) {",
      "start:",
      "  %r = call double @llvm.log2.f64(double %x)",
      "  ret double %r",
      "}",
      "declare { i8, i64 } @llvm.x86.addcarry.64(i8, i64, i64)",
      "declare { i8, i64 } @llvm.x86.subborrow.64(i8, i64, i64)",
      "declare double @llvm.log2.f64(double)",
    ].join("\n");

    it("computes what the instructions mean", () => {
      const r = llvmToC(ir);
      expect([...r.refused]).toEqual([]);
      const cc = join(scratch, "x86.cc");
      writeFileSync(
        cc,
        `${r.source}
#include <stdio.h>
int main() {
  printf("%llu %llu %llu %llu\\n", (unsigned long long)carry(1, ~0ull, 0), (unsigned long long)carry(0, 5, 7),
         (unsigned long long)borrow(1, 0, 0), (unsigned long long)borrow(0, 9, 4));
  printf("%llu %llu\\n", (unsigned long long)divrem(3, 12345, 1ull << 40), (unsigned long long)divrem(0, 99, 10));
  printf("%.17g\\n", lg(1024.0));
}
`,
      );
      const exe = join(scratch, "x86");
      execFileSync("clang++", ["-std=c++20", "-O0", "-w", cc, "-o", exe]);
      const mod = 2n ** 64n;
      const n = (3n << 64n) | 12345n;
      const d = 1n << 40n;
      const divrem = (q: bigint, r: bigint): bigint => (q * 1000003n + r) % mod;
      expect(execFileSync(exe).toString().split("\n")).toEqual([
        // carry(1, ~0, 0) wraps to 0 with a carry; borrow(1, 0, 0) is ~0 with a borrow, + 1 wraps.
        "1 12 0 5",
        `${divrem(n / d, n % d)} ${divrem(9n, 9n)}`,
        "10",
        "",
      ]);
    });
  },
);

describe.skipIf(!hasClang)(
  "raise-llvm: the assembly, wide integers and vectors of a large closure",
  () => {
    const ir = [
      "define i64 @bb(i64 %x) {",
      "start:",
      '  call void asm sideeffect inteldialect "/* ${0:q} */", "r,~{dirflag},~{fpsr},~{flags}"(i64 %x)',
      '  %y = call i64 asm sideeffect alignstack inteldialect "/*${0:q}*/", "=&r,0,~{dirflag},~{fpsr},~{flags},~{memory}"(i64 %x)',
      "  %z = add i64 %y, 1",
      "  ret i64 %z",
      "}",
      "define i32 @cpu(i32 %leaf) {",
      "start:",
      '  %0 = call { i32, i32, i32, i32 } asm sideeffect inteldialect "mov ${0:q}, rbx\\0Acpuid\\0Axchg ${0:q}, rbx", "=&r,=&{ax},=&{cx},=&{dx},1,2,~{memory}"(i32 %leaf, i32 0)',
      "  %a = extractvalue { i32, i32, i32, i32 } %0, 0",
      "  %b = extractvalue { i32, i32, i32, i32 } %0, 1",
      "  %c = extractvalue { i32, i32, i32, i32 } %0, 2",
      "  %d = extractvalue { i32, i32, i32, i32 } %0, 3",
      "  %x = call i64 @llvm.x86.xgetbv(i32 0)",
      "  %e = trunc i64 %x to i32",
      "  %o1 = or i32 %a, %b",
      "  %o2 = or i32 %c, %d",
      "  %o3 = or i32 %o1, %o2",
      "  %o4 = or i32 %o3, %e",
      "  ret i32 %o4",
      "}",
      "define i64 @hi96(i64 %a, i64 %b) {",
      "start:",
      "  %x = zext i64 %a to i96",
      "  %y = zext i64 %b to i96",
      "  %s = shl i96 %x, 40",
      "  %t = add i96 %s, %y",
      "  %u = lshr i96 %t, 64",
      "  %v = trunc i96 %u to i64",
      "  ret i64 %v",
      "}",
      "define void @sat(ptr %o, ptr %a, ptr %b) {",
      "start:",
      "  %x = load <16 x i8>, ptr %a, align 1",
      "  %y = load <16 x i8>, ptr %b, align 1",
      "  %z = call <16 x i8> @llvm.usub.sat.v16i8(<16 x i8> %x, <16 x i8> %y)",
      "  store <16 x i8> %z, ptr %o, align 1",
      "  ret void",
      "}",
      "define void @shuf(ptr %o, ptr %a, ptr %b) {",
      "start:",
      "  %x = load <16 x i8>, ptr %a, align 1",
      "  %y = load <16 x i8>, ptr %b, align 1",
      "  %z = call <16 x i8> @llvm.x86.ssse3.pshuf.b.128(<16 x i8> %x, <16 x i8> %y)",
      "  store <16 x i8> %z, ptr %o, align 1",
      "  ret void",
      "}",
      "declare i64 @llvm.x86.xgetbv(i32)",
      "declare <16 x i8> @llvm.usub.sat.v16i8(<16 x i8>, <16 x i8>)",
      "declare <16 x i8> @llvm.x86.ssse3.pshuf.b.128(<16 x i8>, <16 x i8>)",
      "define double @mx(double %a, double %b) {",
      "start:",
      "  %r = call double @llvm.maximumnum.f64(double %a, double %b)",
      "  ret double %r",
      "}",
      "define double @mn(double %a, double %b) {",
      "start:",
      "  %r = call double @llvm.minimumnum.f64(double %a, double %b)",
      "  ret double %r",
      "}",
      "declare double @llvm.maximumnum.f64(double, double)",
      "declare double @llvm.minimumnum.f64(double, double)",
    ].join("\n");

    it("computes what each means: black_box is the value, cpuid the baseline CPU", () => {
      const r = llvmToC(ir);
      expect([...r.refused]).toEqual([]);
      const cc = join(scratch, "wide.cc");
      writeFileSync(
        cc,
        `${r.source}
#include <stdio.h>
int main() {
  printf("%llu %u\\n", (unsigned long long)bb(41), (unsigned)cpu(7));
  double z = 0.0, nan = z / z;
  printf("%g %g %g %g %g %g %g %g\\n", 1 / mx(-z, z), 1 / mx(z, -z), 1 / mn(z, -z), 1 / mn(-z, z), mx(nan, 2), mn(3, nan), mx(1, 2), mn(1, 2));
  printf("%llu %llu\\n", (unsigned long long)hi96(~0ull, ~0ull), (unsigned long long)hi96(1ull << 30, 0));
  uint8_t a[16], b[16], o[16];
  for (int i = 0; i < 16; i++) { a[i] = (uint8_t)(i * 17); b[i] = (uint8_t)(255 - i * 13); }
  sat((uint64_t)o, (uint64_t)a, (uint64_t)b);
  for (int i = 0; i < 16; i++) printf("%u ", o[i]);
  printf("\\n");
  for (int i = 0; i < 16; i++) b[i] = (uint8_t)(i % 3 == 0 ? 0x80 | i : 15 - i);
  shuf((uint64_t)o, (uint64_t)a, (uint64_t)b);
  for (int i = 0; i < 16; i++) printf("%u ", o[i]);
  printf("\\n");
}
`,
      );
      const exe = join(scratch, "wide");
      execFileSync("clang++", ["-std=c++20", "-O0", "-w", cc, "-o", exe]);
      const hi96 = (a: bigint, b: bigint): bigint =>
        ((((a << 40n) % 2n ** 96n) + b) % 2n ** 96n) >> 64n;
      const a = Array.from({ length: 16 }, (_, i) => (i * 17) & 255);
      const b = Array.from({ length: 16 }, (_, i) => (255 - i * 13) & 255);
      const sat = a.map((x, i) => Math.max(0, x - (b[i] as number)));
      const sel = Array.from({ length: 16 }, (_, i) => (i % 3 === 0 ? 0x80 | i : 15 - i));
      const shuf = sel.map((s) => (s & 0x80 ? 0 : (a[s & 15] as number)));
      expect(execFileSync(exe).toString().split("\n")).toEqual([
        "42 0",
        // IEEE 754-2019's maximumNumber/minimumNumber: -0 below +0, a NaN yields the other.
        "inf inf -inf -inf 2 3 2 1",
        `${hi96(2n ** 64n - 1n, 2n ** 64n - 1n)} ${hi96(1n << 30n, 0n)}`,
        `${sat.join(" ")} `,
        `${shuf.join(" ")} `,
        "",
      ]);
    });
  },
);

describe.skipIf(!hasClang)("raise-llvm: a unit in shards", () => {
  it("splits the functions, each shard compiling alone with the shared prelude", () => {
    const r = llvmToC(IR);
    const per = Math.ceil(r.defined.length / 3);
    const shards = llvmShards(r, per);
    expect(shards.length).toBe(3);
    expect(shards.flatMap((s) => s.defined)).toEqual(r.defined);
    shards.forEach((s, i) => {
      const cc = join(scratch, `shard${i}.cc`);
      writeFileSync(cc, s.source);
      execFileSync("clang++", ["-std=c++20", "-fsyntax-only", "-w", cc]);
    });
  }, 120_000);
});
