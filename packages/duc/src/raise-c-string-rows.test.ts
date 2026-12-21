// SPDX-License-Identifier: Apache-2.0
/**
 * A string that initializes an array is laid out as long as that array (#2263): its units and the
 * NUL, the rest zero, or the NUL left out where the string fills the array exactly
 * (`char s[3] = "abc"`), as C lays it out. A function's `static const char names[3][12]` was
 * raised with its strings packed (29 bytes for 36) while its indexing went by rows of 12, so
 * `names[1]` read the middle of the first string.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-string-rows-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/**
 * The bytes of a function's constant array, as its raised text lays them out: its constant memory
 * (`<name>_d`), or, where nothing takes its address, its rows as arrays (`let <name> = [[..]]`).
 */
const laid = (source: string, fn: string, array: string): number[] => {
  const path = join(work, `${fn}.c`);
  writeFileSync(path, source);
  const r = raise({ kind: "c", files: [path], args: ["-std=c11"] });
  expect(r.refused).toEqual([]);
  const text = r.functions.find((f) => f.name === fn)?.typescript ?? "";
  const m =
    new RegExp(`const ${array}_d = __ykData\\("[iu]8", \\[([^\\]]*)\\]\\)`).exec(text) ??
    new RegExp(`let ${array} = \\[(\\[[^;]*\\])\\];`).exec(text);
  expect(m).not.toBeNull();
  return (m?.[1] ?? "")
    .replace(/[[\]]/g, "")
    .split(",")
    .map((x) => Number(x.trim()));
};

const bytes = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const row = (s: string, n: number): number[] =>
  [...bytes(s), 0, ...new Array(n).fill(0)].slice(0, n);

describe.skipIf(!hasClang)("a string as an array's initializer (#2263)", () => {
  it("pads each row of a 2-D char array to its length", () => {
    expect(
      laid(
        `#include <string.h>
int key_of(int n) {
  static const char names[3][12] = {"valueOf", "toString", "constructor"};
  return (int)strlen(names[(unsigned)n % 3u]);
}
`,
        "key_of",
        "names",
      ),
    ).toEqual([...row("valueOf", 12), ...row("toString", 12), ...row("constructor", 12)]);
  });

  it("leaves out the NUL of a string that fills its row", () => {
    expect(
      laid(
        `int at(int i, int j) {
  static const char rows[2][3] = {"abc", "de"};
  return rows[i & 1][j % 3];
}
`,
        "at",
        "rows",
      ),
    ).toEqual([...bytes("abc"), ...row("de", 3)]);
  });
});
