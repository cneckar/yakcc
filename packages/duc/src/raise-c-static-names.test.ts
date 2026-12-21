// SPDX-License-Identifier: Apache-2.0
/**
 * A static function's key is its unit's (`name__unit`), whatever the unit's other functions are
 * called (#2259). The roots are found by clang's `-ast-dump-filter`, which matches part of a name:
 * asked for `mixed`, it dumps `mixed64` too. That one is no root, and as one it took the bare name,
 * as if it had external linkage: two units' statics of one name collided, and the lowering gave it
 * a C entry point.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-static-names-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const names = (file: string, source: string): string[] => {
  const path = join(work, file);
  writeFileSync(path, source);
  const r = raise({ kind: "c", files: [path], args: ["-std=c11"] });
  expect(r.refused).toEqual([]);
  return r.functions.map((f) => f.name).sort();
};

describe.skipIf(!hasClang)("a static function's name (#2259)", () => {
  it("keeps its unit's suffix when a public function's name is a prefix of it", () => {
    expect(
      names(
        "f.c",
        `double mixed(int n) { return n * 0.5; }
static unsigned mixed64(unsigned a) { return a + 1u; }
unsigned use(unsigned n) { return mixed64(n); }
`,
      ),
    ).toEqual(["mixed", "mixed64__f", "use"]);
  });

  it("keeps it with no public function of that prefix (as before)", () => {
    expect(
      names(
        "g.c",
        `static unsigned mixed64(unsigned a) { return a + 1u; }
unsigned use(unsigned n) { return mixed64(n); }
`,
      ),
    ).toEqual(["mixed64__g", "use"]);
  });

  it("does not make a public function a root of another's name", () => {
    // (`size` is asked for; `size_of` is a function of its own, raised as a root by its own name.)
    expect(
      names(
        "h.c",
        `int size(int n) { return n; }
int size_of(int n) { return size(n) + 1; }
`,
      ),
    ).toEqual(["size", "size_of"]);
  });
});
