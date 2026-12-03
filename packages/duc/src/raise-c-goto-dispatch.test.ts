// SPDX-License-Identifier: Apache-2.0
// Gotos the raiser's structured forms did not reach (#1652; QuickJS, raised whole): a goto from
// before a loop into its body (JS_SetPropertyInternal's `goto prototype_lookup`), from one case
// of a switch into a loop of another (js_parse_export's `goto fail1`), and GNU C's computed goto
// over a table of label addresses (JS_CallInternal's `goto *dispatch_table[opcode]`). Each equal
// to the same C compiled natively, on generated vectors.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkVectors, differentialVectors, linkRaised, raise } from "./index.js";
import { labelValue } from "./raise-c.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-goto-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Raised, and equal to native on its vectors (many: the inputs pick the paths). */
const equalNative = (name: string, source: string): void => {
  const file = join(work, `${name}.c`);
  writeFileSync(file, source);
  const r = raise({ kind: "c", files: [file] });
  expect(r.refused).toEqual([]);
  const { vectors, skipped } = differentialVectors({ kind: "c", files: [file] }, r, {
    count: 300,
  });
  expect(skipped).toEqual([]);
  const fv = vectors.find((v) => v.name === name);
  expect(fv?.vectors.length).toBeGreaterThan(300);
  const c = checkVectors(linkRaised(r), fv as never);
  expect(c.failures).toEqual([]);
  expect(c.passed).toBe(fv?.vectors.length);
};

describe.skipIf(!hasClang)("gotos into loops, and computed gotos, raised", () => {
  it("a goto from before a loop into its body, in a block dispatched for its other labels", () => {
    equalNative(
      "yk_g3",
      `int yk_g3(int tag, int a, int b) {
  int p = 0, p1 = 0, ret = 0, n = 0;
  if (tag != 0) {
    if (a > 0) { p = 0; p1 = a; goto prototype_lookup; }
    else {
      switch (tag) {
      case 1: return -1;
      default: p = 0; p1 = b; goto prototype_lookup;
      }
    }
  } else {
    p = a; p1 = b;
    if (p != p1) goto retry2;
  }
retry:
  if (p1 & 1) {
    if (p1 & 2) return 1;
    else if (p1 & 4) goto read_only_prop;
    else if (p1 & 8) { p1 = p1 - 8; goto retry; }
    else goto read_only_prop;
  }
  for (;;) {
    if (p1 & 16) {
      if (p1 & 32) {
        if (p1 & 64) { if (p == p1) return 2; else break; }
        else if (p1 & 128) goto typed_array_oob;
      } else if (p1 & 256) {
        ret = p1 & 3;
        if (ret != 0) {
        typed_array_oob:
          if (p == p1) return 3;
          break;
        }
      }
    }
    p1 = p1 >> 1;
    n++;
  prototype_lookup:
    if (!p1) break;
  retry2:
    if (p1 & 512) {
      if (p1 & 1024) return 4;
      else if (p1 & 2048) { p1 = p1 - 2048; goto retry2; }
      else if (!(p1 & 4096)) goto read_only_prop;
      else break;
    }
  }
  if (a & 1) return -2;
  if (!p) return -3;
  if (p == b) {
    if (a & 2) { if (a & 4) return 5; else goto generic_create_prop; }
    else goto generic_create_prop;
  } else {
    ret = a & 8;
    if (ret) {
      if (a & 16) return 6;
      else {
        if (!(a & 32)) {
        read_only_prop:
          return -100 - n;
        }
      }
      return 7;
    } else {
    generic_create_prop:
      return 8 + n;
    }
  }
}
`,
    );
  }, 900_000);

  it("a goto from one case of a switch into a loop of another", () => {
    equalNative(
      "yk_g4",
      `int yk_g4(int tok, int a, int b) {
  int ln = 0, en = 0, acc = 0;
  switch (tok) {
  case 1:
    while (a > 0) {
      ln = a;
      en = 0;
      if (b & 1) goto fail;
      if (b & 2) {
        if (b & 4) goto fail;
        en = b;
        if (b & 8) {
        fail:
          acc -= ln;
        fail1:
          acc -= en;
          return acc - 1000;
        }
      } else {
        en = ln;
      }
      acc += ln + en;
      a = a - 3;
      b = b >> 1;
    }
    break;
  case 2:
    en = b;
    if (a & 1) goto fail1;
    acc = en * 2;
    if (a & 2) goto fail1;
    break;
  default:
    acc = 7;
  }
  return acc;
}
`,
    );
  }, 900_000);

  it("a computed goto over a static table of label addresses (an interpreter's dispatch)", () => {
    equalNative(
      "yk_g5",
      `int yk_g5(const unsigned char *code, int n) {
  static const void *const table[4] = { &&op_add, &&op_dbl, &&op_end, &&op_neg };
  int acc = 1, i = 0;
  if (n <= 0) return -1;
#define NEXT goto *table[code[i++ % n] & 3]
  NEXT;
op_add:
  acc += 3;
  if (i > 40) return acc;
  NEXT;
op_dbl:
  acc *= 2;
  if (i > 40) return acc;
  NEXT;
op_neg:
  acc = -acc;
  if (i > 40) return acc;
  NEXT;
op_end:
  return acc + i * 1000;
}
`,
    );
    // (Each label's address a number of its name, in a range no memory region uses.)
    expect(labelValue("op_add")).not.toBe(labelValue("op_dbl"));
    expect(labelValue("op_add")).toBeGreaterThanOrEqual(0x7e0000000000);
    expect(labelValue("op_add")).toBeLessThan(0x7f0000000000);
  }, 900_000);
});
