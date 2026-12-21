// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime shaved (#2153, step 3's switch): runtime/yk.c raised by yakcc's C front end
 * with every external variable defined, lowered freestanding with its file-scope assembly and weak
 * references (emit-llvm-c.ts), and linked in place of clang's compile of it. The same programs, on
 * the same calls, give what they give with clang's runtime and what Node gives.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canRun, harness } from "./__fixtures__/native-harness.js";
import { emitLlvmBoxed } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { compileRuntime } from "./native.js";

const work = mkdtempSync(join(tmpdir(), "yakcc-shaved-runtime-"));

/** Each program, run natively with each runtime, against the same function run here. */
const PROGRAMS: readonly { src: string; calls: unknown[][] }[] = [
  // Numbers and V8's conversions (the runtime's calls into the shaved V8).
  {
    src: "export function f(x) { return [String(x), x.toFixed(2), x.toString(16), (x * 3) | 0]; }",
    calls: [[0], [-0], [1.5], [1 / 3], [1e21], [-123.456], [2 ** 53]],
  },
  // Strings, arrays, objects and closures (the runtime's allocator and collector).
  {
    src: "export function f(s, n) { const a = []; for (let i = 0; i < n; i++) a.push(s.slice(i) + i); const o = { k: a.join('|') }; return [o.k.length, a.map((x) => x.toUpperCase()).reverse(), JSON.stringify(o)]; }",
    calls: [
      ["abc", 3],
      ["", 0],
      ["héllo wörld", 7],
    ],
  },
  // BigInt (V8's BigInt library through the runtime).
  {
    src: "export function f(a, b) { const x = BigInt(a), y = BigInt(b); return [String(x * y), String(x ** 3n), String(y === 0n ? 0n : x / y)]; }",
    calls: [
      [12345678901, 97],
      [-3, 0],
      [2 ** 40, -7],
    ],
  },
  // Exceptions (setjmp and longjmp, the runtime's file-scope assembly).
  {
    src: "export function f(n) { try { if (n > 2) throw new Error('big ' + n); return 'ok ' + n; } catch (e) { return e.message; } finally { n++; } }",
    calls: [[1], [3], [100]],
  },
];

describe.skipIf(!canRun("x86_64-linux"))("the native runtime shaved (#2153)", () => {
  it("builds: every function of yk.c raised and lowered, none refused", () => {
    const o = compileRuntime({
      cflags: [
        "-DYK_NOLIBC",
        "-ffreestanding",
        "-fno-builtin",
        "-fno-math-errno",
        "-fno-stack-protector",
      ],
      shaved: true,
    });
    expect(o.length).toBeGreaterThan(0);
    // (A C entry point for what another object names: a runtime function, not one of yk.c's statics
    // the module alone calls, which the optimizer may inline, as clang's compile of yk.c does.)
    const file = join(work, "runtime.o");
    writeFileSync(file, o);
    const symbols = execFileSync("llvm-nm", ["--defined-only", "--extern-only", "-j", file], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    }).split("\n");
    expect(symbols).toContain("yk_template");
    // (A static whose address is taken, a builtin's table entry, keeps its entry point.)
    for (const called of ["json_value__yk", "json_key__yk", "copy_short__yk"])
      expect(symbols).not.toContain(called);
    expect(symbols).toContain("builtin_array__yk");
  }, 600_000);

  it("is refused with a C library: its headers are another program's", () => {
    expect(() => compileRuntime({ shaved: true })).toThrow(/YK_NOLIBC/);
  });

  for (const [i, p] of PROGRAMS.entries())
    it(`program ${i + 1}: the shaved runtime gives what clang's runtime and Node give`, async () => {
      const m = emitLlvmBoxed(liftAtom(p.src));
      const shaved = harness(m, work, "x86_64-linux", { shaved: true })(p.calls);
      const compiled = harness(m, work, "x86_64-linux", { shaved: false })(p.calls);
      const mod = (await import(`data:text/javascript,${encodeURIComponent(p.src)}`)) as {
        f: (...a: unknown[]) => unknown;
      };
      const node = p.calls.map((c) => mod.f(...c));
      expect(shaved.stderr).toBe("");
      expect(shaved.results).toEqual(compiled.results);
      expect(shaved.results).toEqual(node);
    }, 900_000);
});

/** The other Linux targets, under QEMU: aarch64, riscv64, and 32-bit arm (ILP32: 4-byte addresses). */
for (const target of ["aarch64-linux", "riscv64-linux", "arm-linux"])
  describe.skipIf(!canRun(target))(`the native runtime shaved, on ${target} (#2153)`, () => {
    for (const [i, p] of PROGRAMS.entries())
      it(`program ${i + 1}: the shaved runtime gives what clang's runtime and Node give`, async () => {
        const m = emitLlvmBoxed(liftAtom(p.src));
        const shaved = harness(m, work, target, { shaved: true })(p.calls);
        const compiled = harness(m, work, target, { shaved: false })(p.calls);
        const mod = (await import(`data:text/javascript,${encodeURIComponent(p.src)}`)) as {
          f: (...a: unknown[]) => unknown;
        };
        const node = p.calls.map((c) => mod.f(...c));
        expect(shaved.stderr).toBe("");
        expect(shaved.results).toEqual(compiled.results);
        expect(shaved.results).toEqual(node);
      }, 900_000);
  });
