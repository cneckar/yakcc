// SPDX-License-Identifier: Apache-2.0
/**
 * The C library a raised unit's evidence links (#1652 item 4): `atoms/libc.ts` is what shaving
 * musl's string.h, allocator, abort and assert, qsort, ctype and strtol gives now. Given it, a
 * function calling the C library (memcmp, strnlen, malloc and free, strtol, toupper) has vectors
 * where it had none, and they reproduce the same C compiled natively. Needs clang.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { shaveLibcLibrary } from "./__fixtures__/libc-library.js";
import { LIBC_ATOM_SOURCES, LIBC_STATICS } from "./atoms/libc.js";
import { C_LIBRARY, checkVectors, differentialVectors, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-libc-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.skipIf(!hasClang)("the C library atoms (musl's)", () => {
  it("atoms/libc.ts is what shaving musl gives", () => {
    const lib = shaveLibcLibrary();
    expect(lib.refused).toEqual([]);
    expect(Object.fromEntries(lib.atoms)).toEqual(LIBC_ATOM_SOURCES);
    expect(Object.fromEntries(lib.statics)).toEqual(LIBC_STATICS);
  }, 900_000);

  it("functions calling the C library have vectors, equal to native", () => {
    const file = join(work, "uses.c");
    writeFileSync(
      file,
      `#include <ctype.h>
#include <stdlib.h>
#include <string.h>
int yk_cmp(const char *a, const char *b, unsigned n) { int r = memcmp(a, b, n % 64); return r < 0 ? -1 : r > 0; }
unsigned long yk_len(const char *s) { return strnlen(s, 100); }
int yk_heap(int n) {
  int k = (n & 63) + 1, s = 0;
  int *p = malloc(k * sizeof *p);
  for (int i = 0; i < k; i++) p[i] = i * n;
  p = realloc(p, 2 * k * sizeof *p);
  for (int i = 0; i < k; i++) s += p[i];
  free(p);
  return s;
}
long yk_num(const char *s) { char b[16]; memcpy(b, s, 15); b[15] = 0; b[0] = '0' + (b[0] & 7); return strtol(b, 0, 10); }
int yk_up(int c) { return toupper(c & 0x7f); }
`,
    );
    const r = raise({ kind: "c", files: [file] });
    expect(r.refused).toEqual([]);
    const original = { kind: "c", files: [file] } as const;
    // Without the library, each calls what nothing raised here defines: no vector is reproduced.
    const bare = linkRaised(r);
    for (const fv of differentialVectors(original, r).vectors) {
      const check = checkVectors(bare, fv);
      expect(check.failures, fv.name).toEqual([]);
      expect(check.reproduced, fv.name).toEqual([]);
    }
    const { vectors, skipped } = differentialVectors(original, r, { library: C_LIBRARY });
    expect(skipped).toEqual([]);
    expect(vectors.map((v) => v.name).sort()).toEqual([
      "yk_cmp",
      "yk_heap",
      "yk_len",
      "yk_num",
      "yk_up",
    ]);
    const linked = linkRaised(r, C_LIBRARY);
    for (const fv of vectors) {
      const check = checkVectors(linked, fv);
      expect(check.failures, fv.name).toEqual([]);
      expect(check.reproduced.length, fv.name).toBeGreaterThan(0);
    }
  }, 900_000);
});
