// SPDX-License-Identifier: Apache-2.0
// A constexpr constant whose initializer calls functions (V8's `kOneByteCharFlags`: 256 calls of
// `BuildOneByteCharFlags`, which C++ evaluates as it compiles; lane:native's ask on #1564): raised
// as the value clang computed (its global in the unit's IR), a literal, not the calls again each
// time it is read: an array of bytes, one of signed integers. Equal to native.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";
import { irIntegers } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-constexpr-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("LLVM IR constants read as integers", () => {
  it("scalars, byte strings, lists, zeroes; others undefined", () => {
    expect(irIntegers("i32 -7")).toEqual([-7n]);
    expect(irIntegers("i1 true")).toEqual([1n]);
    expect(irIntegers('[4 x i8] c"\\01a\\FF\\00"')).toEqual([1n, 97n, 255n, 0n]);
    expect(irIntegers("[3 x i16] [i16 1, i16 -2, i16 300]")).toEqual([1n, -2n, 300n]);
    expect(irIntegers("[2 x i64] zeroinitializer")).toEqual([0n, 0n]);
    expect(irIntegers("double 1.5")).toBeUndefined();
    expect(irIntegers("%struct.S { i32 1 }")).toBeUndefined();
    expect(irIntegers('[3 x i8] c"ab"')).toBeUndefined();
  });
});

describe.skipIf(!hasClang)("constexpr constants built by calls, raised as their values", () => {
  it("a table of 256, signed values and a scalar: literals, equal to native", () => {
    const file = join(work, "flags.cpp");
    const calls = Array.from({ length: 256 }, (_, c) => `yk_build(${c})`).join(", ");
    writeFileSync(
      file,
      `#include <cstdint>
constexpr uint8_t yk_build(int c) {
  return (c >= '0' && c <= '9' ? 1 : 0) | (c == ' ' || c == '\\t' ? 2 : 0) | (c >= 'a' && c <= 'z' ? 4 : 0) | (c > 127 ? 128 : 0);
}
constexpr int16_t yk_neg(int k) { return (int16_t)(-k * 300); }
constexpr uint8_t yk_flags[256] = { ${calls} };
constexpr int16_t yk_negs[4] = { yk_neg(1), yk_neg(2), yk_neg(3), yk_neg(-4) };
constexpr int64_t yk_mix(int64_t x) { return x * 0x9E3779B97F4A7C15LL; }
constexpr int64_t yk_seed = yk_mix(7);
extern "C" int yk_class(int c) { return yk_flags[c & 255]; }
extern "C" int yk_neg_at(int i) { return yk_negs[i & 3]; }
extern "C" long long yk_seeded(long long x) { return x ^ yk_seed; }
`,
    );
    const args = ["-std=c++17"];
    const r = raise({ kind: "c", files: [file], args });
    expect(r.refused).toEqual([]);
    // (The value, not the calls that built it. A scalar clang folds where it is read has no global
    // in the IR: its initializer is raised, as before.)
    for (const name of ["yk_class", "yk_neg_at"]) {
      const ts = r.functions.find((f) => f.name === name)?.typescript ?? "";
      expect(ts, name).not.toMatch(/_Z\d+yk_(?:build|neg|mix)/);
    }
    const only = ["yk_class", "yk_neg_at", "yk_seeded"];
    const { vectors, skipped } = differentialVectors({ kind: "c", files: [file], args }, r, {
      only,
    });
    expect(skipped).toEqual([]);
    const linked = linkRaised(r);
    for (const fv of vectors) expect(checkVectors(linked, fv).failures, fv.name).toEqual([]);
    expect(linked.call("yk_class", 0x61)).toBe(4);
    expect(linked.call("yk_neg_at", 3)).toBe(1200);
    expect(linked.call("yk_neg_at", 1)).toBe(-600);
  }, 900_000);
});
