// SPDX-License-Identifier: Apache-2.0
// Constants QuickJS's whole raise needed (#1652): `offsetof` of a member of an anonymous struct
// or union (`list_entry(el, JSVarRef, var_ref_link)`, its `container_of`), and a static's
// initializer that uses `NAN`, `INFINITY` and `HUGE_VAL` (glibc's `__builtin_nanf("")` and
// `__builtin_inff()`, calls clang folds; `js_global_funcs`). Equal to the same C compiled natively.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { C_LIBRARY, checkVectors, differentialVectors, linkRaised, raise } from "./index.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-c-constants-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Raised, and equal to native on its vectors (memcpy is the C library's). */
const equalNative = (name: string, source: string): void => {
  const file = join(work, `${name}.c`);
  writeFileSync(file, source);
  const r = raise({ kind: "c", files: [file] });
  expect(r.refused).toEqual([]);
  const { vectors, skipped } = differentialVectors({ kind: "c", files: [file] }, r, {
    library: C_LIBRARY,
  });
  expect(skipped).toEqual([]);
  const fv = vectors.find((v) => v.name === name);
  expect(fv?.vectors.length).toBeGreaterThan(8);
  const c = checkVectors(linkRaised(r, C_LIBRARY), fv as never);
  expect(c.failures).toEqual([]);
  expect(c.passed).toBe(fv?.vectors.length);
};

describe.skipIf(!hasClang)(
  "C constants: offsetof through anonymous members, builtin constants",
  () => {
    it("offsetof of a member of an anonymous struct in an anonymous union, and container_of", () => {
      equalNative(
        "yk_g6",
        `#include <stddef.h>
#include <stdint.h>
struct link { struct link *next, *prev; };
typedef struct node {
  union { long header; struct { int rc; unsigned char mark; }; };
  int tag;
  union { long value; struct { struct link entry; void *owner; }; };
} node;
#define container_of(ptr, type, member) ((type *)((uint8_t *)(ptr) - offsetof(type, member)))
int yk_g6(node *n) {
  struct link *l = &n->entry;
  node *back = container_of(l, node, entry);
  return (int)((char *)back - (char *)n) + (int)offsetof(node, owner) * 100 + (int)offsetof(node, mark) * 10000;
}
`,
      );
    }, 900_000);

    it("a static initialized with NAN, INFINITY and HUGE_VAL", () => {
      equalNative(
        "yk_g7",
        `#include <math.h>
#include <string.h>
struct entry { const char *name; int flags; union { double f64; long i; } u; };
static const struct entry yk_table[] = {
  { "Infinity", 0, .u = { .f64 = INFINITY } },
  { "NaN", 1, .u = { .f64 = NAN } },
  { "big", 2, .u = { .f64 = HUGE_VAL } },
  { "one", 3, .u = { .f64 = 1.0 } },
};
unsigned long yk_g7(int i) {
  unsigned long b;
  const struct entry *e = &yk_table[(unsigned)i % 4];
  memcpy(&b, &e->u.f64, 8);
  return b ^ (unsigned long)e->flags ^ (unsigned long)(unsigned char)e->name[0];
}
`,
      );
    }, 900_000);
  },
);
