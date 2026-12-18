// SPDX-License-Identifier: Apache-2.0
/**
 * What a C unit is to the program it is linked into, beyond its functions (#2153): its file-scope
 * asm (`moduleAsm`, a `setjmp` written in assembly), the globals it declares weak and does not
 * define (`weak`), and, asked for (`interface`), the variables it defines with external linkage
 * that none of its own functions reads (`stdin`, read by the program's `main`). And `__builtin_memcpy` of a constant
 * size is the compiler's copy, never a call: a unit's own `memcpy` that copies a word with it does
 * not call itself.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-unit-interface-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `
typedef unsigned long size_t;
typedef struct { int fd; } FILE;
static FILE yk_stdin = { 0 };
FILE *stdin = &yk_stdin;
int counter;
extern const long yk_frame_count __attribute__((weak));
extern const long defined_elsewhere;
__asm__(".globl yk_probe\\nyk_probe:\\n\\tret");
void *memcpy(void *d, const void *s, size_t n) {
  unsigned char *p = d;
  const unsigned char *q = s;
  while (n >= 8) {
    unsigned long w;
    __builtin_memcpy(&w, q, 8);
    __builtin_memcpy(p, &w, 8);
    p += 8; q += 8; n -= 8;
  }
  while (n--) *p++ = *q++;
  return d;
}
int has_frames(void) { return &yk_frame_count != 0; }
long other(void) { return defined_elsewhere; }
`;

describe.skipIf(!hasClang)("raise: a C unit's interface", () => {
  const file = join(work, "rt.c");
  writeFileSync(file, SOURCE);
  const r = raise({
    kind: "c",
    files: [file],
    args: ["-ffreestanding", "-fno-builtin"],
    interface: true,
  });

  it("raises every function", () => {
    expect(r.refused).toEqual([]);
    expect(r.functions.map((f) => f.name).sort()).toEqual(["has_frames", "memcpy", "other"]);
  });

  it("gives the file-scope asm, each line in order", () => {
    expect(r.moduleAsm).toEqual([".globl yk_probe", "yk_probe:", "\tret"]);
  });

  it("names the globals declared weak and not defined, and only those", () => {
    expect(r.weak).toEqual(["yk_frame_count"]);
  });

  it("defines the variables with external linkage that no function of its own reads", () => {
    expect(r.statics.has("stdin")).toBe(true);
    expect(r.statics.has("counter")).toBe(true);
    // (What stdin points to, too.)
    expect(r.statics.has("rt.c:yk_stdin")).toBe(true);
  });

  it("raises __builtin_memcpy of a constant size as a copy, not a call of memcpy", () => {
    const m = r.functions.find((f) => f.name === "memcpy");
    expect(m?.links).toEqual([]);
    expect(m?.typescript).not.toMatch(/\bmemcpy\(/);
    expect(m?.typescript).toContain("__ykStore64(");
  });
});

describe.skipIf(!hasClang)("raise: a C unit's unread variables, not asked for", () => {
  it("defines only what its functions read: a registry keys a static by its name", () => {
    const file = join(work, "lib.c");
    writeFileSync(
      file,
      'const char lib_copyright[] = " lib 1.0 ";\nint used;\nint bump(void) { return ++used; }\n',
    );
    const r = raise({ kind: "c", files: [file] });
    expect([...r.statics.keys()]).toEqual(["used"]);
  });
});

describe.skipIf(!hasClang)("raise: a C unit with none of these", () => {
  it("has no moduleAsm or weak", () => {
    const file = join(work, "plain.c");
    writeFileSync(file, "int add(int a, int b) { return a + b; }\n");
    const r = raise({ kind: "c", files: [file] });
    expect(r.moduleAsm).toBeUndefined();
    expect(r.weak).toBeUndefined();
  });
});
