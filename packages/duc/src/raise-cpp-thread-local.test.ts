// SPDX-License-Identifier: Apache-2.0
// The C++ front end on thread-local variables (#1564): one per thread in a program of several, so
// an atom that uses one is refused, unless the shave is told the program is single-threaded. Then
// each is one static, as it is in a program of one thread, and the atoms run as natively.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { createCMemory, shaveCUnit } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const FIXTURE = fileURLToPath(new URL("./__fixtures__/c/thread-local.cpp", import.meta.url));
const ROOTS = ["yk_bump", "yk_local", "yk_other", "yk_plain"];
const shave = (singleThreaded: boolean) =>
  shaveCUnit(
    FIXTURE,
    ROOTS,
    ["-std=c++17"],
    "clang++",
    "thread-local.cpp",
    [],
    false,
    true,
    singleThreaded,
  );

describe.skipIf(!hasClang)("C++ thread-local variables, shaved", () => {
  it("by default, each atom that uses a thread-local is refused, with the variable named", () => {
    const unit = shave(false);
    expect([...unit.refused.keys()].sort()).toEqual(["yk_bump", "yk_local", "yk_other"]);
    expect(unit.refused.get("yk_bump")).toMatch(/the thread-local "yk_count"/);
    expect(unit.refused.get("yk_local")).toMatch(/the thread-local "calls"/);
    expect(unit.refused.get("yk_other")).toMatch(/the thread-local "yk_elsewhere"/);
    expect(unit.atoms.has("yk_plain")).toBe(true);
  });

  it("told the program is single-threaded, each is a static and runs as natively", () => {
    const unit = shave(true);
    expect([...unit.refused]).toEqual([]);
    for (const n of ROOTS) expect(unit.atoms.has(n), n).toBe(true);
    expect(unit.staticRefs.has("yk_elsewhere")).toBe(true);
    for (const lowered of [false, true]) {
      const env = link(unit.atoms, lowered, createCMemory(), [unit]);
      const bump = env.yk_bump as Fn;
      const local = env.yk_local as Fn;
      // (Natively, in one thread: yk_count starts at 1, calls at 0.)
      expect([bump(), bump(), bump()]).toEqual([2, 3, 4]);
      expect([local(), local()]).toEqual([1, 2]);
      expect((env.yk_plain as Fn)(41)).toBe(42);
    }
  });
});
