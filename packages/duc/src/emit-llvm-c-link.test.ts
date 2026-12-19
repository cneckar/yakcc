// SPDX-License-Identifier: Apache-2.0
/**
 * What a unit is beyond its functions, lowered freestanding (#2153): its file-scope assembly kept
 * as the module's, a weak reference nothing defines declared weak (null at a link that has none),
 * and, with `interface`, every external variable defined whether a function uses it or not.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type RaisedCAtom, emitFreestandingC } from "./emit-llvm-c.js";
import { raise } from "./raise.js";

const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-emit-c-link-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const SOURCE = `
__asm__(".globl yk_seven\\nyk_seven:\\n  movl $7, %eax\\n  ret\\n.ascii \\"q\\\\\\"b\\"");
int yk_seven(void);
extern char yk_maybe[] __attribute__((weak));
int yk_exposed = 41;
long yk_has(void) { return yk_maybe != 0 ? 1 : 0; }
int yk_call(void) { return yk_seven() + 1; }
`;

/** The unit raised and lowered, compiled to an object; its symbols, as nm lists them. */
const lowered = (options: { interface?: boolean }) => {
  const file = join(work, "u.c");
  writeFileSync(file, SOURCE);
  const r = raise({ kind: "c", files: [file], args: ["-std=c11"], interface: true });
  expect(r.refused).toEqual([]);
  const atoms = new Map<string, RaisedCAtom>(
    r.functions.map((f): [string, RaisedCAtom] => [
      f.name,
      {
        source: f.typescript,
        ...(f.signature !== undefined ? { signature: f.signature } : {}),
        ...(f.calls !== undefined ? { calls: f.calls } : {}),
      },
    ]),
  );
  const m = emitFreestandingC(atoms, r.statics, {
    moduleAsm: r.moduleAsm ?? [],
    weak: new Set(r.weak ?? []),
    ...options,
  });
  expect([...m.refused]).toEqual([]);
  writeFileSync(join(work, "u.ll"), m.ir);
  execFileSync("clang", ["--target=x86_64-linux-gnu", "-c", "u.ll", "-o", "u.o"], {
    cwd: work,
    stdio: ["ignore", "ignore", "ignore"],
  });
  return { ir: m.ir, nm: execFileSync("nm", ["u.o"], { cwd: work, encoding: "utf8" }) };
};

describe.skipIf(!hasClang)(
  "a unit's assembly, weak references and interface, lowered (#2153)",
  () => {
    it("keeps the file-scope assembly, a quote and a backslash in it escaped, and defines what it defines", () => {
      const { ir, nm } = lowered({});
      expect(ir).toContain('module asm ".ascii \\22q\\5C\\22b\\22"');
      expect(nm).toMatch(/^[0-9a-f]+ T yk_seven$/m);
    }, 60_000);

    it("declares a weak reference nothing defines weak", () => {
      const { ir, nm } = lowered({});
      expect(ir).toMatch(/@"?yk_maybe"? = extern_weak global i8/);
      expect(nm).toMatch(/^\s+w yk_maybe$/m);
    }, 60_000);

    it("defines an external variable no function uses with interface, and not without", () => {
      expect(lowered({ interface: true }).nm).toMatch(/^[0-9a-f]+ D yk_exposed$/m);
      expect(lowered({}).nm).not.toMatch(/yk_exposed/);
    }, 60_000);

    it("links: the weak reference is null, the assembly's function is called", () => {
      lowered({ interface: true });
      writeFileSync(
        join(work, "main.c"),
        "long yk_has(void); int yk_call(void); extern int yk_exposed;\nint main(void) { return (int)(yk_has() * 100 + yk_call() * 10) + (yk_exposed == 41); }\n",
      );
      execFileSync("clang", ["-no-pie", "main.c", "u.o", "-o", "run"], { cwd: work });
      let status = 0;
      try {
        execFileSync(join(work, "run"));
      } catch (e) {
        status = (e as { status: number }).status;
      }
      expect(status).toBe(81);
    }, 60_000);
  },
);

/** A unit raised for 32-bit arm (ILP32): its addresses, in statics and constant data, are 4 bytes. */
const ILP32_SOURCE = `
static const char *names[] = { "a", "bc", "def" };
int g = 5;
int *pg = &g;
unsigned yk_len(int i) { const char *s = names[i]; unsigned n = 0; while (s[n]) n++; return n; }
int yk_pg(void) { return *pg; }
unsigned yk_local(int i) { const char *t[] = { "xy", "z" }; return (unsigned)t[i & 1][0]; }
`;
const ARM = ["--target=armv7-unknown-linux-gnueabihf", "-march=armv7-a", "-mfloat-abi=hard"];

const ilp32 = (pointerBytes?: 4 | 8) => {
  const file = join(work, "a.c");
  writeFileSync(file, ILP32_SOURCE);
  const r = raise({ kind: "c", files: [file], args: [...ARM, "-std=c11"], interface: true });
  expect(r.refused).toEqual([]);
  const atoms = new Map<string, RaisedCAtom>(
    r.functions.map((f): [string, RaisedCAtom] => [
      f.name,
      {
        source: f.typescript,
        ...(f.signature !== undefined ? { signature: f.signature } : {}),
        ...(f.calls !== undefined ? { calls: f.calls } : {}),
      },
    ]),
  );
  return emitFreestandingC(atoms, r.statics, {
    interface: true,
    ...(pointerBytes !== undefined ? { pointerBytes } : {}),
  });
};

describe.skipIf(!hasClang)("a unit's 4-byte addresses, lowered for an ILP32 target (#2153)", () => {
  it("lowers them with pointerBytes 4, and the object is arm's", () => {
    const m = ilp32(4);
    expect([...m.refused]).toEqual([]);
    writeFileSync(join(work, "a.ll"), m.ir);
    execFileSync("clang", [...ARM, "-c", "a.ll", "-o", "a.o"], { cwd: work, stdio: "ignore" });
    const nm = execFileSync("nm", ["a.o"], { cwd: work, encoding: "utf8" });
    expect(nm).toMatch(/ T yk_len$/m);
    expect(nm).toMatch(/ D pg$/m);
  }, 60_000);

  it("refuses them on a target whose addresses are 8 bytes, the default", () => {
    expect(() => ilp32()).toThrow(/holds a 4-byte address, and the target's are 8/);
  }, 60_000);
});
