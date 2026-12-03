// SPDX-License-Identifier: Apache-2.0
/**
 * V8's TurboFan built-ins as the runtime links them (#1366, DEC-DUC-V8-BUILTIN-GRAPHS-001):
 * `atoms/v8-torque.ts` is what raising and shaving every vendored graph gives now, one atom per
 * built-in, nothing refused. That they compute what Node's own built-ins compute is
 * raise-turbofan-node.test.ts's (on Node's heap). Needs clang.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { shaveV8TorqueLibrary, v8TorqueBuiltins } from "./__fixtures__/v8-torque-library.js";
import { V8_TORQUE_ATOM_SOURCES, V8_TORQUE_STATICS } from "./atoms/v8-torque.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasClang)("V8's TurboFan built-ins the runtime links, shaved (#1366)", () => {
  it("atoms/v8-torque.ts has every vendored built-in", () => {
    expect(Object.keys(V8_TORQUE_ATOM_SOURCES).sort()).toEqual(
      v8TorqueBuiltins().map((n) => `V8B_${n}`),
    );
  });

  it("atoms/v8-torque.ts equals raising and shaving the vendored graphs now", () => {
    const lib = shaveV8TorqueLibrary();
    expect(lib.refused).toEqual([]);
    expect(Object.fromEntries(lib.atoms)).toEqual(V8_TORQUE_ATOM_SOURCES);
    expect(Object.fromEntries(lib.statics)).toEqual(V8_TORQUE_STATICS);
  }, 900_000);
});
