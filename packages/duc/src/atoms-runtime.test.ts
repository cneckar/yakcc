// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime as stored atoms (#2153 Step A): `atoms/runtime*.ts` is what raising yk.c for
 * each Linux target of a no-C-library build gives now, as the build raises it. Needs clang.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  RUNTIME_TARGETS,
  runtimeRaiseArgs,
  shaveRuntimeLibrary,
} from "./__fixtures__/runtime-library.js";
import { RUNTIME_RAISED } from "./atoms/runtime.js";
import { raiseRuntime } from "./native.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasClang)("the native runtime as stored atoms", () => {
  it("atoms/runtime*.ts is what raising yk.c gives, for each target", () => {
    for (const [t, r] of shaveRuntimeLibrary()) {
      const stored = RUNTIME_RAISED[t];
      expect(stored, t).toBeDefined();
      expect(stored?.atoms, t).toEqual(Object.fromEntries(r.atoms));
      expect(stored?.statics, t).toEqual(Object.fromEntries(r.statics));
      expect(stored?.moduleAsm, t).toEqual(r.moduleAsm);
      expect(stored?.weak, t).toEqual(r.weak);
    }
    expect(Object.keys(RUNTIME_RAISED).sort()).toEqual([...RUNTIME_TARGETS].sort());
  }, 900_000);

  it("the build's include flags for a cross target change nothing the raise gives", () => {
    // (A build passes its linker's --sysroot and -isystem; with no C library yk.c reads only
    // nolibc.h and clang's freestanding headers, so the stored raise is every host's.)
    const t = "aarch64-unknown-linux-gnu";
    const r = raiseRuntime([
      ...runtimeRaiseArgs(t),
      "--sysroot=/nonexistent",
      "-isystem",
      "/nonexistent/include",
    ]);
    expect(Object.fromEntries(r.atoms)).toEqual(RUNTIME_RAISED[t]?.atoms);
    expect(Object.fromEntries(r.statics)).toEqual(RUNTIME_RAISED[t]?.statics);
  }, 900_000);
});
