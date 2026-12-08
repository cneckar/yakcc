// SPDX-License-Identifier: Apache-2.0
/**
 * A bound point: a function a file given first defines in place of a library file's own definition
 * (`atoms/v8/heap-setup.cc`'s `ReadOnlySpace::SetPermissionsForPages`, over V8's in
 * read-only-spaces.cc). The shave links the first file's, even when the library file is shaved
 * first, for a function of its own that calls it (#1563). Before, the library's copy, raised with
 * its caller, was taken.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Fn, link } from "./__fixtures__/c-link.js";
import { shaveCFiles } from "./c-files.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-bound-point-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("a bound point over a library's own definition", () => {
  it("is the one linked, though the library's caller is shaved first", () => {
    const bound = join(work, "bound.c");
    const lib = join(work, "lib.c");
    writeFileSync(bound, "int level(void) { return 1; }\n");
    writeFileSync(lib, "int level(void) { return 2; }\nint seal(void) { return level() * 10; }\n");
    const r = shaveCFiles([bound, lib], ["seal"], [], "clang");
    expect(r.refused).toEqual([]);
    expect([...r.atoms.keys()].sort()).toEqual(["level", "seal"]);
    const env = link(r.atoms, false);
    expect((env.seal as Fn)()).toBe(10);
  }, 120_000);
});
