// SPDX-License-Identifier: Apache-2.0
/**
 * A static a unit uses that no file of the shave defines is reported, as a function no file
 * defines is (#1564): `externalStatics`, which the caller defines or a later shave supplies. It
 * was dropped, and showed only as a trap at its first read.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { shaveCFiles } from "./c-files.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-c-files-statics-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("c-files: statics no file defines", () => {
  it("lists a static used and defined by no file, and not one another file defines", () => {
    const a = join(work, "a.c");
    const b = join(work, "b.c");
    writeFileSync(
      a,
      "extern int counter;\nextern int limit;\nint f(int x) { return x + counter + limit; }\n",
    );
    writeFileSync(b, "int limit = 7;\nint g(int x) { return x - limit; }\n");
    const shaved = shaveCFiles([a, b], ["f"], [], "clang");
    expect(shaved.refused).toEqual([]);
    expect(shaved.atoms.has("f")).toBe(true);
    expect(shaved.externalStatics).toEqual(["counter"]);
  }, 120_000);
});
