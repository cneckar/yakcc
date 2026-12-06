// SPDX-License-Identifier: Apache-2.0
/**
 * Clang's floating-point classification builtins, raised (#1564: V8's StringStream calls
 * `__builtin_isinf`): each function, on doubles and floats that cover the classes (zeros, normals,
 * subnormals, either infinity, NaN, the largest finite), gives what the same C compiled natively
 * gives.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { C_LIBRARY, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-float-class-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const FUNCTIONS = `
int yk_isinf(double x) { return __builtin_isinf(x); }
int yk_isinf_sign(double x) { return __builtin_isinf_sign(x); }
int yk_isnan(double x) { return __builtin_isnan(x); }
int yk_isfinite(double x) { return __builtin_isfinite(x); }
int yk_isinf_f(float x) { return __builtin_isinf(x); }
int yk_isinf_sign_f(float x) { return __builtin_isinf_sign(x); }
/* As V8's StringStream::Add writes a double: by its class first. */
int yk_kind(double x) {
  if (__builtin_isnan(x)) return 3;
  if (__builtin_isinf(x)) return x > 0 ? 1 : 2;
  return 0;
}
`;
const NAMES = [
  "yk_isinf",
  "yk_isinf_sign",
  "yk_isnan",
  "yk_isfinite",
  "yk_isinf_f",
  "yk_isinf_sign_f",
  "yk_kind",
];
const XS = [
  0,
  -0,
  1,
  -2.5,
  5e-324,
  1.7976931348623157e308,
  3.5e38,
  1e39,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.NaN,
];

describe.skipIf(!hasClang)("raise-c: floating-point classification builtins (#1564)", () => {
  const file = join(work, "class.c");
  writeFileSync(file, FUNCTIONS);
  const r = raise({ kind: "c", files: [file] });

  it("raises every function", () => {
    expect(r.refused).toEqual([]);
    expect(r.functions.map((f) => f.name).sort()).toEqual([...NAMES].sort());
  });

  it("gives what the C compiled natively gives", () => {
    // Each input by its bits, so -0, NaN and the infinities reach the C exactly.
    const bits = (x: number): string => {
      const d = new DataView(new ArrayBuffer(8));
      d.setFloat64(0, x);
      return `0x${d.getBigUint64(0).toString(16)}ull`;
    };
    const driver = `#include <stdio.h>
#include <string.h>
${FUNCTIONS}
static double at(unsigned long long b) { double d; memcpy(&d, &b, 8); return d; }
int main(void) {
  unsigned long long xs[] = {${XS.map(bits).join(", ")}};
  for (int i = 0; i < ${XS.length}; i++) {
    double x = at(xs[i]);
    printf("%d %d %d %d %d %d %d\\n", yk_isinf(x), yk_isinf_sign(x), yk_isnan(x), yk_isfinite(x),
      yk_isinf_f((float)x), yk_isinf_sign_f((float)x), yk_kind(x));
  }
  return 0;
}
`;
    writeFileSync(join(work, "driver.c"), driver);
    execFileSync("clang", ["-O0", join(work, "driver.c"), "-o", join(work, "driver")]);
    const want = execFileSync(join(work, "driver"), { encoding: "utf8" }).trim().split("\n");
    const linked = linkRaised(r, C_LIBRARY);
    // A float parameter is the double rounded to binary32, as the C's (float) cast rounds it.
    const f32 = (x: number): number => Math.fround(x);
    const got = XS.map((x) =>
      [
        linked.call("yk_isinf", x),
        linked.call("yk_isinf_sign", x),
        linked.call("yk_isnan", x),
        linked.call("yk_isfinite", x),
        linked.call("yk_isinf_f", f32(x)),
        linked.call("yk_isinf_sign_f", f32(x)),
        linked.call("yk_kind", x),
      ].join(" "),
    );
    expect(got).toEqual(want);
  });
});
