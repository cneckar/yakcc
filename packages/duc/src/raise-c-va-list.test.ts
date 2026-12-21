// SPDX-License-Identifier: Apache-2.0
/**
 * Variable arguments on each target's `va_list` (#2153, #2225): the raised list is the target's
 * own, read as the target reads it (raise-c's VaModel): x86-64's `__va_list_tag` with its register
 * save area, aarch64's 32-byte record, riscv64's 8-byte slots, 32-bit arm's 4-byte slots. va_start,
 * va_arg, va_copy and a list passed on to a function each equal the C compiled natively, raised and
 * lowered.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { link } from "./__fixtures__/c-link.js";
import { createCMemory, shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-va-list-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `
#include <stdarg.h>
static long sum(int n, va_list ap) { long s = 0; while (n--) s += va_arg(ap, int); return s; }
static long twice(int n, va_list ap) {
  va_list c;
  va_copy(c, ap);
  long a = sum(n, ap);
  long b = 0;
  for (int i = 0; i < n; i++) b += 2 * va_arg(c, int);
  va_end(c);
  return a * 1000 + b;
}
static long mixed(int n, ...) {
  va_list ap;
  va_start(ap, n);
  long long w = va_arg(ap, long long);
  double d = va_arg(ap, double);
  const char *s = va_arg(ap, const char *);
  long r = twice(n, ap);
  va_end(ap);
  return (long)(w + (long long)(d * 4)) * 7 + s[1] + r;
}
long t(int a, int b, int c) { return mixed(3, (long long)a << 33, b / 4.0, "xyz", a, b, c); }
`;
const CASES: readonly [number, number, number][] = [
  [1, 2, 3],
  [-5, 7, 100],
  [0, 0, 0],
  [123, -9, 4],
  [2147483647, -2147483648, 17],
];

describe.skipIf(!hasClang)("raise: va_list on each target", () => {
  const file = join(work, "va.c");
  writeFileSync(file, SOURCE);
  const driver = join(work, "main.c");
  writeFileSync(
    driver,
    `#include <stdio.h>\nlong t(int, int, int);\nint main(void) {\n${CASES.map((c) => `  printf("%ld\\n", t(${c.join(", ")}));`).join("\n")}\n  return 0;\n}\n`,
  );
  const exe = join(work, "va");
  execFileSync("clang", ["-O0", file, driver, "-o", exe]);
  const want = execFileSync(exe, { encoding: "utf8" }).trim().split("\n");
  // 32-bit arm's own answers (its long is 32 bits), compiled for it and run under QEMU, where
  // the cross compiler and QEMU are installed (the nightly's native jobs install both).
  const wantArm = (() => {
    try {
      const armExe = join(work, "va-arm");
      execFileSync("arm-linux-gnueabihf-gcc", ["-O0", "-static", file, driver, "-o", armExe]);
      return execFileSync("qemu-arm", [armExe], { encoding: "utf8" }).trim().split("\n");
    } catch {
      return undefined;
    }
  })();

  for (const target of [
    "x86_64-linux-gnu",
    "riscv64-linux-gnu",
    "aarch64-linux-gnu",
    "arm-linux-gnueabihf",
  ])
    it.skipIf(target.startsWith("arm") && wantArm === undefined)(
      `equals the C compiled natively, raised for ${target}`,
      () => {
        const unit = shaveCUnit(
          file,
          ["t"],
          [`--target=${target}`, "-ffreestanding"],
          "clang",
          "va.c",
        );
        expect([...unit.refused]).toEqual([]);
        for (const lowered of [false, true]) {
          const env = link(unit.atoms, lowered, createCMemory(), [unit]);
          expect(
            CASES.map((c) => String(env.t?.(...c))),
            lowered ? "lowered" : "raised",
          ).toEqual(target.startsWith("arm") ? wantArm : want);
        }
      },
      120_000,
    );
});
