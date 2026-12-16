// SPDX-License-Identifier: Apache-2.0
/**
 * What a raised function calls that is not raised with it carries its C signature (#2153): each
 * external as its declaration gives it (`raise(..).externalSignatures`, and each function's
 * `calls.externals`), and each call through a function pointer, in the order of `__ykFnAt(` in
 * the atom's text (`calls.indirect`). A backend that calls at the C ABI declares them from these.
 * The atom's text, and so its identity, is as it was: nothing of this is in it.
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

const work = mkdtempSync(join(tmpdir(), "yakcc-raise-c-calls-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `
extern long yk_sys(long n, long a, long b, long c, long d, long e, long f);
extern int vsum(int n, ...);
extern void note(const char *what, unsigned long long size);
typedef int (*op_fn)(int, double);
int apply(op_fn f, int a) { return f(a, 1.5) + (*f)(a, 2.0); }
long sys2(long a) { return yk_sys(1, a, 0, 0, 0, 0, 0); }
int callv(int a) { return vsum(2, a, 3.0); }
void (*taken)(const char *, unsigned long long) = 0;
void keep(void) { taken = note; }
void each(void (*g)(void *), void *p, int n) { for (int i = 0; i < n; i++) g(p); }
`;

describe.skipIf(!hasClang)("raise: the C signatures of what an atom calls", () => {
  const file = join(work, "calls.c");
  writeFileSync(file, SOURCE);
  const r = raise({ kind: "c", files: [file] });
  const fn = (name: string) => {
    const f = r.functions.find((x) => x.name === name);
    if (f === undefined) throw new Error(`${name} not raised: ${JSON.stringify(r.refused)}`);
    return f;
  };
  const shape = (s: { params: readonly string[]; ret: string } | undefined) =>
    s === undefined ? undefined : { params: [...s.params], ret: s.ret };

  it("gives each external's signature, as declared, a variadic one's fixed parameters", () => {
    expect(r.refused).toEqual([]);
    const ext = r.externalSignatures ?? {};
    expect(shape(ext.yk_sys)).toEqual({ params: Array(7).fill("i64"), ret: "i64" });
    expect(shape(ext.vsum)).toEqual({ params: ["i32"], ret: "i32" });
    expect(ext.vsum?.spelled).toContain("...");
    // (Taken as a value, not called: its address is passed on, at its own type.)
    expect(shape(ext.note)).toEqual({ params: ["ptr", "u64"], ret: "void" });
    expect(shape(fn("sys2").calls?.externals?.yk_sys)).toEqual(shape(ext.yk_sys));
  });

  it("gives each call through a pointer its pointee's signature, in the text's order", () => {
    const apply = fn("apply");
    expect(apply.typescript.match(/__ykFnAt\(/g)?.length).toBe(2);
    expect(apply.calls?.indirect?.map(shape)).toEqual([
      { params: ["i32", "f64"], ret: "i32" },
      { params: ["i32", "f64"], ret: "i32" },
    ]);
    expect(fn("each").calls?.indirect?.map(shape)).toEqual([{ params: ["ptr"], ret: "void" }]);
  });

  it("leaves the atoms' text as it was: no mark of a signature in it", () => {
    for (const f of r.functions) expect(f.typescript).not.toContain("ykSig");
  });
});
