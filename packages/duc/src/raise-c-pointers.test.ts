// SPDX-License-Identifier: Apache-2.0
/**
 * Which of a raised function's 64-bit conversions to a number are of C pointers (#2153): for each
 * `__ykBigToF64(` in the atom's text, in order, `pointerConversions` says whether the value it
 * converts is an address. A C `long` converted to `double` raises to the same text, so without it
 * a lowering cannot hold a loaded pointer as an integer. The atom's text, and so its identity, is
 * as it was: nothing of this is in it.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { raise } from "./index.js";
import { RUNTIME_SOURCE } from "./native.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-pointers-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `
struct node { struct node *next; long v; };
struct node *second(struct node *n) { return n->next->next; }
double as_double(long x) { return (double)x; }
void *from_int(unsigned long a) { return (void *)a; }
double mixed(struct node *n) { return (double)n->next->v; }
long plain(long a, long b) { return a + b; }
`;

const conversions = (text: string): number => text.split("__ykBigToF64(").length - 1;

describe.skipIf(!hasClang)("raise: which conversions are of pointers", () => {
  const file = join(work, "pointers.c");
  writeFileSync(file, SOURCE);
  const r = raise({ kind: "c", files: [file] });
  const fn = (name: string) => {
    const f = r.functions.find((x) => x.name === name);
    if (f === undefined) throw new Error(`${name} not raised: ${JSON.stringify(r.refused)}`);
    return f;
  };

  it("marks a pointer loaded from memory", () => {
    const f = fn("second");
    expect(conversions(f.typescript)).toBe(2);
    expect(f.pointerConversions).toEqual([true, true]);
  });

  it("marks an integer converted to a pointer", () => {
    expect(fn("from_int").pointerConversions).toEqual([true]);
  });

  it("does not mark a C integer converted to a double, and gives nothing when no conversion is a pointer", () => {
    const f = fn("as_double");
    expect(conversions(f.typescript)).toBe(1);
    expect(f.pointerConversions).toBeUndefined();
    expect(fn("plain").pointerConversions).toBeUndefined();
  });

  it("follows the order of the text: the double's conversion around the pointer's load", () => {
    const f = fn("mixed");
    expect(conversions(f.typescript)).toBe(2);
    expect(f.pointerConversions).toEqual([false, true]);
  });

  it("leaves nothing of the marks in the text", () => {
    for (const f of r.functions) expect(f.typescript).not.toContain("ykPtr");
  });

  it("on yk.c, every function's array has one entry per conversion, and the text no marks", () => {
    const y = raise({
      kind: "c",
      files: [RUNTIME_SOURCE],
      args: [
        "-DYK_NOLIBC",
        "-ffreestanding",
        "-fno-builtin",
        "-fno-math-errno",
        "-fno-stack-protector",
        "-DYK_V8_BIGINT_ENTRY=yk_entry",
        "-std=c11",
      ],
      interface: true,
    });
    expect(y.refused).toEqual([]);
    let marked = 0;
    for (const f of y.functions) {
      expect(f.typescript).not.toContain("ykPtr");
      if (f.pointerConversions === undefined) continue;
      expect(f.pointerConversions.length).toBe(conversions(f.typescript));
      marked += f.pointerConversions.filter((x) => x).length;
    }
    expect(marked).toBeGreaterThan(0);
  }, 600_000);
});
