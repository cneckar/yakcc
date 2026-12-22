// SPDX-License-Identifier: Apache-2.0
// A unit's variable-argument model is its target's, whatever macros its options define or undefine
// (#2398: CORE-MATH's fixture undefines __x86_64__ for its portable paths, and cr_pow's printf was
// refused as "variable arguments on a target whose va_list is not raised").
import { execFileSync } from "node:child_process";
import { arch } from "node:os";
import { describe, expect, it } from "vitest";
import { vaModelOf, withoutMacroOptions } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const macros = (args: string[]): string =>
  execFileSync("clang", [...args, "-dM", "-E", "-x", "c", "/dev/null"], { encoding: "utf8" });

describe("the variable-argument model is the target's", () => {
  it("drops -D and -U in both spellings, and keeps every other option", () => {
    expect(
      withoutMacroOptions([
        "-U__x86_64__",
        "-D",
        "X=1",
        "-DY",
        "-U",
        "Z",
        "-I/x",
        "-std=c11",
        "--target=aarch64-linux-gnu",
      ]),
    ).toEqual(["-I/x", "-std=c11", "--target=aarch64-linux-gnu"]);
  });

  it.skipIf(!hasClang || arch() !== "x64")(
    "an x86-64 unit with __x86_64__ undefined is still sysv64",
    () => {
      const args = ["-U__x86_64__", "-U__SSE2__"];
      expect(vaModelOf(macros(args))).toBeUndefined();
      expect(vaModelOf(macros(withoutMacroOptions(args)))).toBe("sysv64");
    },
  );
});
