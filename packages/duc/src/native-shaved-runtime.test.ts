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
import { canRun, harness, runCWithRuntime } from "./__fixtures__/native-harness.js";
import { RUNTIME_RAISED, RUNTIME_RAISED_LIBC } from "./atoms/runtime.js";
import { emitLlvmBoxed } from "./emit-llvm-boxed.js";
import { liftAtom } from "./lift.js";
import { NOLIBC_CFLAGS, compileRuntime, storedRuntime } from "./native.js";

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
  // A Symbol made a number throws, directly and through valueOf (it looped forever before).
  {
    src: "export function f(k) { const s = Symbol('x'); const t = (g) => { try { return String(g()); } catch (e) { return e.name + ': ' + e.message; } }; return [t(() => Number(s)), t(() => +s), t(() => Math.abs(s)), t(() => +{ valueOf() { return s; } }), t(() => BigInt.asIntN(s, 0n)), t(() => k * 2)]; }",
    calls: [[1], [2.5]],
  },
  // An object's own @@toPrimitive that is not callable throws a TypeError; null and undefined fall back to valueOf.
  {
    src: "export function f(k) { const t = (g) => { try { return String(g()); } catch (e) { return e.name; } }; const o = (p) => ({ [Symbol.toPrimitive]: p, valueOf() { return 7; }, toString() { return 's'; } }); return [1, 'x', {}, null, undefined].map((p) => [t(() => +o(p)), t(() => `${o(p)}`), t(() => o(p) + k)].join(',')).concat([t(() => +o(() => 42)), t(() => `${o((h) => h)}`)]); }",
    calls: [[1], [2.5]],
  },
  // An object whose valueOf and toString give no primitive (or with no prototype) throws a TypeError, as Node does.
  {
    src: "export function f(k) { const t = (g) => { try { return String(g()); } catch (e) { return e.name + ': ' + e.message; } }; const os = [{ valueOf: {}, toString: {} }, { valueOf() { return {}; }, toString() { return {}; } }, { toString: null }, Object.create(null), { __proto__: null, toString() { return 'q'; } }, { valueOf() { return {}; } }, {}]; return os.map((o) => [t(() => +o), t(() => `${o}`), t(() => o + k), t(() => BigInt.asIntN(0, o)).split(':')[0]].join('|')); }",
    calls: [[1], [2.5]],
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

  it("is refused with a C library where the lowering does not pass the target's va_list to it (#2153)", () => {
    // (32-bit arm passes a va_list as a record of one word; macOS and Windows are their own plans.)
    for (const target of ["arm-linux", "x86_64-macos", "x86_64-windows"])
      expect(() => compileRuntime({ target, shaved: true })).toThrow(/va_list.*YK_NOLIBC/);
  });

  it("is linked from its stored atoms for a build's flags, a cross target's sysroot aside (#2153 Step A)", () => {
    // What a build with no C library passes (build.ts): the runtime's flags, and for a cross
    // target its linker's sysroot. Then the stored set, and nothing in runtime/ is read.
    for (const t of Object.keys(RUNTIME_RAISED)) {
      expect(storedRuntime(t, NOLIBC_CFLAGS)).toBe(RUNTIME_RAISED[t]);
      expect(
        storedRuntime(t, ["--sysroot=/", "-isystem", "/usr/x/include", ...NOLIBC_CFLAGS]),
      ).toBe(RUNTIME_RAISED[t]);
    }
    // Other flags are not what the set was raised with: yk.c is raised for them, as before.
    expect(
      storedRuntime("x86_64-unknown-linux-gnu", [...NOLIBC_CFLAGS, "-DYK_GC=0"]),
    ).toBeUndefined();
    // A build with the C library (no flags of its own): the set raised with its headers (#2153).
    for (const t of Object.keys(RUNTIME_RAISED_LIBC)) {
      expect(storedRuntime(t, [])).toBe(RUNTIME_RAISED_LIBC[t]);
      expect(storedRuntime(t, ["--sysroot=/", "-isystem", "/usr/x/include"])).toBe(
        RUNTIME_RAISED_LIBC[t],
      );
    }
    expect(storedRuntime("x86_64-unknown-linux-gnu", ["-DYK_GC=0"])).toBeUndefined();
    expect(storedRuntime("x86_64-apple-darwin", NOLIBC_CFLAGS)).toBeUndefined();
  });

  for (const [i, p] of PROGRAMS.entries())
    it(`program ${i + 1}: the shaved runtime gives what clang's runtime and Node give`, async () => {
      const m = emitLlvmBoxed(liftAtom(p.src));
      const shaved = harness(m, work, "x86_64-linux", { shaved: true })(p.calls);
      const compiled = harness(m, work, "x86_64-linux", { shaved: false })(p.calls);
      // With the C library: the stored set raised with glibc's headers (#2153 `--libc`).
      const libc = harness(m, work, "x86_64-linux", { shaved: true, libc: true })(p.calls);
      const mod = (await import(`data:text/javascript,${encodeURIComponent(p.src)}`)) as {
        f: (...a: unknown[]) => unknown;
      };
      const node = p.calls.map((c) => mod.f(...c));
      expect(shaved.stderr).toBe("");
      expect(shaved.results).toEqual(compiled.results);
      expect(shaved.results).toEqual(node);
      expect(libc.stderr).toBe("");
      expect(libc.results).toEqual(node);
    }, 900_000);
});

/**
 * A C program that calls the runtime's variadic functions (#2225): each gets its C entry point,
 * which makes the caller's va_list and gives its address to the raised body, so the C caller's
 * integers and pointers are read where the target's convention put them (in registers, then on
 * the stack). Where a `va_list` is a pointer (x86-64's decays to one; riscv64's is one), `vfprintf`
 * and `vsnprintf` read a C caller's own list too; where it is a record passed by value (aarch64,
 * 32-bit arm), the lowering has no C entry point for them yet (#2225).
 */
const stdioC = (lists: boolean): string => `
typedef struct FILE FILE; extern FILE *stdout; int fflush(FILE *);
typedef __SIZE_TYPE__ size_t;
int printf(const char *, ...); int fprintf(FILE *, const char *, ...);
int snprintf(char *, size_t, const char *, ...);
${
  lists
    ? `int vfprintf(FILE *, const char *, __builtin_va_list);
int vsnprintf(char *, size_t, const char *, __builtin_va_list);
static int pf(const char *fmt, ...) { __builtin_va_list ap; __builtin_va_start(ap, fmt); int n = vfprintf(stdout, fmt, ap); __builtin_va_end(ap); return n; }
static int sf(char *b, size_t n, const char *fmt, ...) { __builtin_va_list ap; __builtin_va_start(ap, fmt); int r = vsnprintf(b, n, fmt, ap); __builtin_va_end(ap); return r; }`
    : ""
}
int main(void) {
  char buf[64];
  printf("p %d %s %c %lld %u %x\\n", -42, "str", 'z', 1234567890123ll, 4000000000u, 255);
  printf("many %d %d %d %d %d %d %d %d %d %d %s\\n", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "end");
  fprintf(stdout, "fp %d %s\\n", 9, "x");
  int n = snprintf(buf, sizeof buf, "sn %d-%s-%d", 3, "y", -1);
  printf("%s %d\\n", buf, n);
${
  lists
    ? `  pf("vf %d %s %lld %d %d %d %d %d\\n", 42, "q", -5ll, 1, 2, 3, 4, 5);
  sf(buf, sizeof buf, "vs %d %d", 5, 6);
  printf("%s\\n", buf);`
    : ""
}
  fflush(stdout);
  return 0;
}
`;
const stdioOut = (lists: boolean): string =>
  [
    "p -42 str z 1234567890123 4000000000 ff",
    "many 1 2 3 4 5 6 7 8 9 10 end",
    "fp 9 x",
    "sn 3-y--1 9",
    ...(lists ? ["vf 42 q -5 1 2 3 4 5", "vs 5 6"] : []),
    "",
  ].join("\n");

for (const target of ["x86_64-linux", "aarch64-linux", "riscv64-linux", "arm-linux"])
  describe.skipIf(!canRun(target))(
    `the shaved runtime's variadic functions, called from C, on ${target} (#2225)`,
    () => {
      const lists = target === "x86_64-linux" || target === "riscv64-linux";
      it(`printf, fprintf, snprintf${lists ? ", vfprintf and vsnprintf" : ""} print what clang's runtime's print`, () => {
        const shaved = runCWithRuntime(target, work, stdioC(lists), true);
        const compiled = runCWithRuntime(target, work, stdioC(lists), false);
        expect(compiled).toEqual({ stdout: stdioOut(lists), status: 0 });
        expect(shaved).toEqual({ stdout: stdioOut(lists), status: 0 });
      }, 900_000);
    },
  );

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
