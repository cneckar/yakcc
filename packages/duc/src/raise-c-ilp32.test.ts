// SPDX-License-Identifier: Apache-2.0
/**
 * C on an ILP32 target, 32-bit arm (#2153): a pointer and a long are 4 bytes. Sizes, pointer
 * arrays and records with pointers (constant data and statics), a pointer difference as a
 * `size_t` and a `ptrdiff_t`, an unsigned long that wraps at 32 bits, an address through
 * `uintptr_t`, and variable arguments. Each result is the one clang computes for the target
 * (its own folding at -O2, where it folds; otherwise the same on every target), raised and
 * lowered. x86-64's are unchanged.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/ilp32.c", import.meta.url));
const NAMES = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"];

/** What clang folds each function to on the target, where it folds it to a constant. */
const folded = (target: string): Map<string, string> => {
  const ir = execFileSync(
    "clang",
    [`--target=${target}`, "-ffreestanding", "-O2", "-S", "-emit-llvm", "-o", "-", FIXTURE],
    { encoding: "utf8" },
  );
  const out = new Map<string, string>();
  for (const m of ir.matchAll(/^define [^@]*@(t\d)\(\)[^{]*\{\n\s*ret i\d+ (-?\d+)\n\}/gm))
    out.set(m[1] as string, m[2] as string);
  return out;
};

describe.skipIf(!hasClang)("raise: an ILP32 target", () => {
  const cases: [string, Record<string, string>][] = [
    // (t3, t5: the same on every target; t7: b.next's v, 3, plus 10 times sizeof(uintptr_t).)
    ["arm-linux-gnueabihf", { t3: "123", t5: "456", t7: "43" }],
    ["x86_64-linux-gnu", { t3: "123", t5: "456", t7: "83" }],
  ];
  for (const [target, free] of cases)
    it(`equals what clang computes for ${target}, raised and lowered`, () => {
      const want = folded(target);
      for (const n of ["t1", "t2", "t4", "t6"]) expect(want.has(n), `${n} folded`).toBe(true);
      for (const [n, v] of Object.entries(free)) want.set(n, v);
      const unit = shaveCUnit(
        FIXTURE,
        NAMES,
        [`--target=${target}`, "-ffreestanding"],
        "clang",
        "ilp32.c",
      );
      expect([...unit.refused]).toEqual([]);
      for (const lowered of [false, true]) {
        const env = link(unit.atoms, lowered, createCMemory(), [unit]);
        expect(
          NAMES.map((n) => String(env[n]?.())),
          lowered ? "lowered" : "raised",
        ).toEqual(NAMES.map((n) => want.get(n)));
      }
    }, 120_000);
});
