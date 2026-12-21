// SPDX-License-Identifier: Apache-2.0
/**
 * The freestanding lowering of raised C (#2153): each function lowered runs as the C compiled by
 * clang does, on sample arguments, and its object needs nothing linked: no runtime, no C library,
 * no compiler runtime.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { canRun } from "./__fixtures__/native-harness.js";
import { type RaisedCAtom, emitFreestandingC } from "./emit-llvm-c.js";
import { raise } from "./raise.js";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const hasClang = (() => {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    execFileSync("nm", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const work = mkdtempSync(join(tmpdir(), "yakcc-freestanding-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const C_TYPE: Readonly<Record<string, string>> = {
  i8: "int8_t",
  u8: "uint8_t",
  i16: "int16_t",
  u16: "uint16_t",
  i32: "int32_t",
  u32: "uint32_t",
  i64: "int64_t",
  u64: "uint64_t",
  f64: "double",
};
const SAMPLES: Readonly<Record<string, readonly string[]>> = {
  i8: ["-128", "-1", "0", "7", "127"],
  u8: ["0", "1", "200", "255"],
  i16: ["-32768", "-3", "0", "9", "32767"],
  u16: ["0", "5", "65535"],
  i32: ["0", "1", "-1", "7", "-13", "100", "2147483647", "(-2147483647-1)", "65536", "-100000"],
  u32: ["0u", "1u", "7u", "31u", "33u", "4294967295u", "2147483648u", "100000u"],
  i64: [
    "0ll",
    "1ll",
    "-1ll",
    "123456789012ll",
    "(-9223372036854775807ll-1)",
    "9223372036854775807ll",
  ],
  u64: [
    "0ull",
    "1ull",
    "18446744073709551615ull",
    "9223372036854775808ull",
    "0x9E3779B97F4A7C15ull",
  ],
  f64: ["0.0", "-0.0", "1.5", "-2.75", "1e300", "3.0e9", "-7.0", "0.1", "1.8e19", "-9.1e18"],
};
const PRINT: Readonly<Record<string, [string, string]>> = {
  i8: ["%d", "int"],
  u8: ["%u", "unsigned"],
  i16: ["%d", "int"],
  u16: ["%u", "unsigned"],
  i32: ["%d", "int"],
  u32: ["%u", "unsigned"],
  i64: ["%lld", "long long"],
  u64: ["%llu", "unsigned long long"],
  f64: ["%a", "double"],
};

/** Raises a C file, lowers it freestanding, and runs its functions both ways. */
function differential(
  name: string,
  file: string,
  linked: readonly string[] = [],
  /** Functions whose C is defined only for arguments not negative (`t[i % 5]`). */
  nonNegative: readonly string[] = [],
  options: Parameters<typeof emitFreestandingC>[2] = {},
) {
  const dir = join(work, name);
  execFileSync("mkdir", ["-p", dir]);
  const r = raise({ kind: "c", files: [file], args: ["-std=c11"] });
  const atoms = new Map<string, RaisedCAtom>(
    r.functions.map((f) => [
      f.name,
      {
        source: f.typescript,
        signature: f.signature,
        calls: f.calls,
        // (Which conversions make a pointer, as the native build passes them.)
        ...(f.pointerConversions !== undefined ? { pointerConversions: f.pointerConversions } : {}),
      },
    ]),
  );
  const m = emitFreestandingC(atoms, r.statics, options);
  writeFileSync(join(dir, "m.ll"), m.ir);
  const decls: string[] = [];
  const body: string[] = [];
  for (const n of m.lowered) {
    const sig = atoms.get(n)?.signature;
    // (A file's static functions are not called from outside it.)
    if (sig === undefined || /__\w+$/.test(n)) continue;
    if (![...sig.params, sig.ret].every((k) => C_TYPE[k] !== undefined || k === "void")) continue;
    const ret = sig.ret === "void" ? "void" : (C_TYPE[sig.ret] as string);
    decls.push(`${ret} ${n}(${sig.params.map((k) => C_TYPE[k]).join(", ") || "void"});`);
    let combos: string[][] = [[]];
    for (const k of sig.params)
      combos = combos
        .flatMap((c) =>
          (SAMPLES[k] ?? [])
            .filter((s) => !nonNegative.includes(n) || !/^\(?-/.test(s))
            .map((s) => [...c, s]),
        )
        .slice(0, 200);
    for (const c of combos) {
      const call = `${n}(${c.join(", ")})`;
      if (sig.ret === "void") body.push(`${call}; printf("${n} ok\\n");`);
      else {
        const [f, cast] = PRINT[sig.ret] as [string, string];
        body.push(`printf("${n}(${c.join(",")}) = ${f}\\n", (${cast})${call});`);
      }
    }
  }
  const driver = join(dir, "driver.c");
  writeFileSync(
    driver,
    `#include <stdio.h>\n#include <stdint.h>\n${decls.join("\n")}\nint main(void) {\n${body.join("\n")}\nreturn 0;\n}\n`,
  );
  const orig = join(dir, "orig");
  const low = join(dir, "low");
  const obj = join(dir, "m.o");
  execFileSync("clang", ["-O0", "-std=c11", driver, file, ...linked, "-o", orig]);
  execFileSync("clang", ["-O2", "-c", "-x", "ir", join(dir, "m.ll"), "-o", obj], {
    stdio: "ignore",
  });
  execFileSync("clang", ["-O0", "-std=c11", driver, obj, ...linked, "-o", low]);
  const expected = execFileSync(orig, { encoding: "utf8" }).split("\n");
  const actual = execFileSync(low, { encoding: "utf8" }).split("\n");
  const undefinedSymbols = execFileSync("nm", ["-u", obj], { encoding: "utf8" }).trim();
  return { m, calls: body.length, expected, actual, undefinedSymbols };
}

describe.skipIf(!hasClang || !canRun("x86_64-linux"))("raised C, lowered freestanding", () => {
  it("lowers every function of the semantics fixture, as clang compiles it, with nothing to link", () => {
    const d = differential("semantics", here("./__fixtures__/c/semantics.c"));
    expect([...d.m.refused]).toEqual([]);
    expect(d.calls).toBeGreaterThan(1000);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("converts between 64-bit integers and doubles with no compiler runtime; lays out tables of addresses", () => {
    // (clang at -O0 calls the C library's floor and trunc; the lowered module calls nothing.)
    const d = differential("freestanding", here("./__fixtures__/c/freestanding.c"), ["-lm"]);
    expect([...d.m.refused]).toEqual([]);
    expect(d.m.ir).toContain("@__ykc_bigtof64(i128");
    // Tables of addresses passed by pointer: constant data of other data's and functions' addresses.
    expect(d.m.ir).toMatch(/constant <\{ ptr, ptr, ptr \}> <\{ ptr @"d\.\d+"/);
    expect(d.m.ir).toMatch(/constant <\{ ptr, ptr \}> <\{ ptr @"twice__freestanding"/);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("lowers memory: frames, loads and stores, constant data", () => {
    const d = differential("memory", here("./__fixtures__/c/memory.c"));
    expect(d.m.lowered.length).toBeGreaterThanOrEqual(17);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("calls the machine's externals: the system call at C's ABI, copysign and stmxcsr as LLVM's", () => {
    const d = differential("sys", here("./__fixtures__/c/freestanding-sys.c"), [
      here("./__fixtures__/c/yk-sys-stub.c"),
    ]);
    expect([...d.m.refused]).toEqual([]);
    expect(d.m.ir).toContain("declare i64 @yk_sys(i64, i64, i64, i64, i64, i64, i64)");
    expect(d.m.ir).toContain("call void @llvm.x86.sse.stmxcsr(ptr");
    expect(d.actual).toEqual(d.expected);
    // What the program link supplies: the system module's system call.
    expect(d.undefinedSymbols.split("\n").map((l) => l.trim())).toEqual(["U yk_sys"]);
  }, 120_000);

  it("gives a variadic definition its C entry point: the C caller's va_list, read as the target reads it", () => {
    const dir = join(work, "variadic");
    execFileSync("mkdir", ["-p", dir]);
    const file = here("./__fixtures__/c/freestanding-variadic.c");
    const r = raise({ kind: "c", files: [file], args: ["-std=c11"] });
    expect(r.refused).toEqual([]);
    const m = emitFreestandingC(
      new Map(
        r.functions.map((f): [string, RaisedCAtom] => [
          f.name,
          { source: f.typescript, signature: f.signature, calls: f.calls },
        ]),
      ),
      r.statics,
    );
    expect([...m.refused]).toEqual([]);
    // The entry point is C's variadic definition, and makes the list it passes on.
    expect(m.ir).toMatch(/define i64 @"vsum"\(ptr %p0, \.\.\.\)/);
    expect(m.ir).toContain("call void @llvm.va_start(ptr %va)");
    writeFileSync(join(dir, "m.ll"), m.ir);
    // Past the registers: x86-64 passes six integers and eight doubles in registers, the rest on
    // the stack; mixed, so that each kind runs out at a different argument.
    const calls = [
      'vsum("i", 5)',
      'vsum("iiiiiiii", 1, -2, 3, -4, 5, -6, 7, -8)',
      'vsum("dddddddddd", 0.5, 1.5, -2.25, 3.0, 4.125, -5.5, 6.0, 7.75, 8.5, -9.0)',
      'vsum("idlpidlpidlpidlp", 1, 0.25, 1ll << 40, &g, -2, 1.5, -3ll, &g, 3, -0.75, 77ll, &g, 4, 2.0, -(1ll << 35), &g)',
      'vsum("lllllllll", 1ll, 2ll, 3ll, 4ll, 5ll, 6ll, 7ll, 8ll, 9ll)',
      'vtwice("dididididididididi", 1.0, 1, 2.0, 2, 3.0, 3, 4.0, 4, 5.0, 5, 6.0, 6, 7.0, 7, 8.0, 8, 9.0, 9)',
      'list("ipdl", 3, &g, -1.5, 1ll << 50)',
      'list("iiiiiiiddddddddddi", 1, 2, 3, 4, 5, 6, 7, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11)',
      "(int64_t)dsum(12, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.5)",
      "inside(4, 0.75)",
      "inside(-100, -3.5)",
    ];
    const driver = join(dir, "driver.c");
    writeFileSync(
      driver,
      [
        "#include <stdarg.h>",
        "#include <stdint.h>",
        "#include <stdio.h>",
        "int64_t vsum(const char *, ...);",
        "int64_t vtwice(const char *, ...);",
        "int64_t vtake(const char *, va_list);",
        "double dsum(int, ...);",
        "int64_t inside(int, double);",
        "static int g = 42;",
        "static int64_t list(const char *t, ...) { va_list ap; va_start(ap, t); int64_t s = vtake(t, ap); va_end(ap); return s; }",
        "int main(void) {",
        ...calls.map((c) => `  printf("%lld\\n", (long long)(${c}));`),
        "  return 0;",
        "}",
      ].join("\n"),
    );
    const orig = join(dir, "orig");
    const low = join(dir, "low");
    const obj = join(dir, "m.o");
    execFileSync("clang", ["-O0", "-std=c11", driver, file, "-o", orig]);
    execFileSync("clang", ["-O2", "-c", "-x", "ir", join(dir, "m.ll"), "-o", obj], {
      stdio: "ignore",
    });
    execFileSync("clang", ["-O0", "-std=c11", driver, obj, "-o", low]);
    const expected = execFileSync(orig, { encoding: "utf8" }).trim().split("\n");
    expect(expected).toHaveLength(calls.length);
    expect(execFileSync(low, { encoding: "utf8" }).trim().split("\n")).toEqual(expected);
  }, 120_000);

  it("calls through a function pointer and an external at C's calling convention, by their signatures", () => {
    const d = differential(
      "calls",
      here("./__fixtures__/c/freestanding-calls.c"),
      [here("./__fixtures__/c/freestanding-calls-stub.c")],
      [],
      // (x86-64's va_list argument: the list's address.)
      { vaListArgument: "address" },
    );
    expect([...d.m.refused].sort()).toEqual([
      ["call_counted_some", expect.stringMatching(/makecontext with variable arguments it counts/)],
      ["call_variadic", expect.stringMatching(/a variadic call of ext_sum .*no va_list form/)],
    ]);
    // makecontext given no arguments to count: C's variadic call of its fixed arguments.
    expect(d.m.ir).toContain('declare void @"makecontext"(ptr, ptr, i32, ...)');
    expect(d.m.ir).toMatch(
      /call void \(ptr, ptr, i32, \.\.\.\) @"makecontext"\(ptr [^,]+, ptr [^,]+, i32 0\)/,
    );
    // The C library's variadic function, as its va_list form: the list of its variable arguments.
    expect(d.m.ir).toContain('declare i32 @"vsnprintf"(ptr, i64, ptr, ptr)');
    expect(d.m.ir).not.toContain('@"snprintf"');
    expect([...d.m.lowered]).toContain("call_format");
    // An external that does not return, of no parameters: its attribute is not one (#2153).
    expect(d.m.ir).toContain('declare void @"ext_stop"()');
    // Calls through a pointer, and the externals declared at their C types.
    expect(d.m.ir).toMatch(/call zeroext i8 %\w+\(i32 /);
    expect(d.m.ir).toMatch(/call signext i16 %\w+\(i16 signext /);
    expect(d.m.ir).toContain('declare i64 @"ext_scale"(i64, i32)');
    expect(d.m.ir).toContain('declare zeroext i8 @"ext_low"(i32)');
    // A function's address given to an external: a pointer at C's convention.
    expect(d.m.ir).toContain('declare i32 @"ext_apply"(ptr, i32)');
    expect(d.actual).toEqual(d.expected);
    // What the program link supplies: the externals, and the C library's vsnprintf.
    expect(d.undefinedSymbols.split("\n").map((l) => l.trim())).toEqual([
      "U ext_apply",
      "U ext_low",
      "U ext_scale",
      "U ext_stop",
      "U makecontext",
      "U vsnprintf",
    ]);
  }, 120_000);

  it("lowers a unit's own memset and memcpy as their loops, not as calls to themselves; its strlen of a literal is a constant", () => {
    const d = differential("libc", here("./__fixtures__/c/freestanding-libc.c"));
    expect([...d.m.refused]).toEqual([]);
    expect(d.m.ir).toMatch(
      /define ptr @"memcpy"\(.*\) nounwind "no-builtins" "frame-pointer"="all" \{/,
    );
    // (A load at an address and an offset is a getelementptr of the address: strlen of a literal,
    // inlined, is a constant, so key_kind compares the key's length with 7 and 8, counting nothing:
    // in its own function or, inlined, in its C entry; by an `icmp` or a `switch`.)
    const optimized = execFileSync(
      "clang",
      ["-O2", "-S", "-emit-llvm", "-x", "ir", join(work, "libc", "m.ll"), "-o", "-"],
      { encoding: "utf8", maxBuffer: 1 << 28 },
    );
    const at = optimized.search(/define [^@]*@"?(c\.)?key_kind"?\(/);
    expect(at).toBeGreaterThanOrEqual(0);
    const kind = optimized.slice(at, optimized.indexOf("\n}\n", at));
    expect(kind).toMatch(/icmp eq i64 %\w+, 7|i64 7, label/);
    expect(kind).toMatch(/icmp eq i64 %\w+, 8|i64 8, label/);
    expect(kind).not.toMatch(/call [^\n]*strlen/);
    expect(d.calls).toBeGreaterThan(0);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("carries pointers as integers: walked, offset, subtracted, joined with null, returned", () => {
    const d = differential("addresses", here("./__fixtures__/c/freestanding-addresses.c"));
    expect([...d.m.refused]).toEqual([]);
    // (The collector finds what is live by the words that are heap addresses: a pointer is kept
    // as one, not as a double's bits.)
    expect(d.m.ir).toMatch(/alloca i64/);
    expect(d.calls).toBeGreaterThan(0);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("holds C's integers as integers, passed to and returned from the unit's functions as such", () => {
    const d = differential("integers", here("./__fixtures__/c/freestanding-integers.c"));
    expect([...d.m.refused]).toEqual([]);
    // (An integer of a narrow C kind is an i64 in the atoms' own calling convention: no double
    // is made of it for a call, on either side, and none is in a function only of integers.)
    const fn = (name: string): string => {
      const at = d.m.ir.search(new RegExp(`define internal \\w+ @"c\\.${name}"\\(`));
      expect(at).toBeGreaterThanOrEqual(0);
      return d.m.ir.slice(at, d.m.ir.indexOf("\n}\n", at));
    };
    expect(fn("mix__freestanding_integers")).toMatch(
      /\(i64 %p0, i64 %p1, i64 %p2, i64 %p3, i64 %p4, i64 %p5\)/,
    );
    // (Of a value computed: a constant's conversion is folded when the module compiles.)
    for (const name of ["mix__freestanding_integers", "hash_mix", "narrow_calls"])
      expect(fn(name)).not.toMatch(/(sitofp|fptosi|uitofp) \w+ %|__ykc_toint32/);
    // (An address is an address: walked by a loop counted by a size_t, and offset by a size_t and
    // an element's size times one, no number is made an address.)
    for (const name of [
      "copy_back__freestanding_integers",
      "element__freestanding_integers",
      "units__freestanding_integers",
    ])
      expect(fn(name)).not.toMatch(/fptosi double %/);
    // (A product by a literal is an integer only where it is one: past 2^53 by its bits, or by 0,
    // which makes -0 of a negative number, it is a double's.)
    for (const name of ["wide_product", "zero_product"]) {
      expect(fn(name)).toMatch(/fmul double/);
      expect(fn(name)).not.toMatch(/mul i64/);
    }
    // (An address less an address is the integer of their difference, made of no double; a table
    // of integer constants is constant data of 32-bit integers, an element read as one.)
    expect(fn("span__freestanding_integers")).toMatch(/sub i64 %/);
    // (A 64-bit integer is passed and returned as its i64, extended by its kind by the callee.)
    expect(fn("span__freestanding_integers")).toMatch(
      /^define internal i64 @"c\.span__freestanding_integers"\(i64 %p0, i64 %p1\)/,
    );
    expect(fn("fold64__freestanding_integers")).toMatch(
      /\(i64 %p0, i64 %p1\)[\s\S]*zext i64 %p0 to i128[\s\S]*sext i64 %p1 to i128/,
    );
    expect(fn("span__freestanding_integers")).not.toMatch(/sitofp|fsub|fptosi/);
    expect(d.m.ir).toMatch(/constant \[8 x i32\] \[i32 16, i32 32, i32 48, i32 -294967296,/);
    expect(d.m.ir).toMatch(/constant \[4 x i32\] \[i32 -3, i32 7, i32 -32768, i32 32767\]/);
    // (A 64-bit counter is held as its i64, extended where it is read: the one 128-bit slot of a
    // loop counted by a size_t is its sum's, before it is wrapped to 64 bits.)
    expect(fn("differs__freestanding_integers").match(/alloca i128/g)?.length ?? 0).toBe(1);
    // (A result returned from inside a loop is carried by the loop from undefined, its slot's zero:
    // an integer still, returned as one, with no ToInt32 of a double.)
    expect(fn("differs__freestanding_integers")).not.toMatch(/__ykc_toint32/);
    // (A loop that a return or a break leaves ends at the round that sets the flag, not at the
    // head's test of it.)
    expect(fn("differs__freestanding_integers")).toMatch(
      /br i1 %\w+, label %exit\d+, label %loop\d+/,
    );
    // (A quotient or remainder of two 32-bit integers, made one by `>>> 0` or `| 0`, is integer
    // division, not a double's quotient and its ToInt32.)
    expect(fn("halves")).toMatch(/udiv i32/);
    expect(fn("quotients")).toMatch(/sdiv i64/);
    for (const name of ["halves", "quotients"]) expect(fn(name)).not.toMatch(/__ykc_toint32/);
    // (A conditional's value is a branch to each, as clang's `?:`: the optimizer threads the
    // decoder's ASCII bytes past the length's and the mask's other arms.)
    expect(fn("utf8_units")).toMatch(/br i1 %\w+, label %st\d+, label %se\d+/);
    // (A pointer read from memory is loaded as one, and an address offset from it is a
    // `getelementptr` of it: no integer made a pointer.)
    expect(fn("threaded")).toMatch(/load ptr, ptr/);
    // (A counter of an unsigned int below a 32-bit length counts up with no mask to 32 bits.)
    expect(fn("first_of")).toMatch(/add nuw nsw i64 %\w+, 1\n/);
    // (`a && b` of comparisons is a select of `b`, as clang's, not a branch around it and a join.)
    expect(fn("skip_spaces")).toMatch(/select i1 %\w+, i1 %\w+, i1 false/);
    // (A local array of pointers is one of words, indexed by one unsigned compare: no double made
    // of an address, no test of an index's being whole.)
    expect(fn("pointer_table")).toMatch(/alloca \[6 x i64\]/);
    expect(fn("pointer_table")).not.toMatch(/fcmp oeq/);
    // (A local array of uint64_t is one of words; masks, `|`, `^` and a right shift by a constant
    // keep a uint64_t its i64, so fmod's mantissas are carried as 64-bit integers; what is left
    // in 128 bits is temporaries the optimizer narrows. A count of leading zeros is an integer's.)
    expect(fn("word_table")).toMatch(/alloca \[5 x i64\]/);
    expect(fn("mantissa_steps").match(/alloca i128/g)?.length ?? 0).toBeLessThanOrEqual(8);
    expect(fn("leading_zeros")).toMatch(/llvm\.ctlz\.i32/);
    expect(fn("leading_zeros")).not.toMatch(/__ykc_toint32/);
    // (A counter counted down by `b-- > 0` is a select of `b - 1` and its wrapped value.)
    expect(fn("counted_down")).toMatch(/select i1 %\w+, i64 4294967295, i64 %\w+/);
    // (A signed counter stepped by one toward a bound of its kind is an `add nsw` of it.)
    expect(fn("stepped_counters")).toMatch(/add nsw i64 %\w+, -1\n/);
    expect(fn("stepped_counters")).toMatch(/add nsw i64 %\w+, 1\n/);
    // (A uint64_t made a number is `uitofp`, not a 128-bit integer's software conversion.)
    expect(fn("addr_number")).toMatch(/uitofp i64/);
    expect(fn("addr_number")).not.toMatch(/__ykc_bigtof64/);
    // (ToInt32 branches to its bits' arithmetic past 2^63, not computing it for every number.)
    expect(d.m.ir).toMatch(
      /@__ykc_toint64\(double %x\)[^}]*br i1 %small, label %fast, label %slow/,
    );
    expect(fn("tables")).toMatch(/load i32, ptr/);
    expect(fn("tables")).not.toMatch(/(sitofp|fptosi|uitofp) \w+ %|alloca \[/);
    expect(d.calls).toBeGreaterThan(0);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("lowers statics, and a call through a static table of function pointers", () => {
    const d = differential("statics", here("./__fixtures__/c/statics.c"), [], ["statics_sum"]);
    expect([...d.m.refused]).toEqual([]);
    expect(d.actual).toEqual(d.expected);
    expect(d.undefinedSymbols).toBe("");
  }, 120_000);

  it("makes BigInt(x) and Number(x) of any width as JavaScript does", () => {
    // The helpers are the module's own; a main in the same module calls them.
    const m = emitFreestandingC(new Map(), []);
    const xs = [
      0,
      3,
      -5,
      2 ** 63,
      -(2 ** 63),
      2 ** 64 + 2 ** 12,
      2 ** 80,
      -(2 ** 100),
      2 ** 126 * 1.5,
      2 ** 127,
      -(2 ** 127),
      2 ** 130,
      2 ** 200 * 1.25,
      1e300,
      2 ** 53 + 2,
      1.2345678901234568e29,
    ];
    const lines = xs.map((x, i) =>
      [
        `  %r${i} = call i128 @__ykc_numtobig(double ${x.toExponential(20).replace("e+", "e")})`,
        `  %h${i}a = lshr i128 %r${i}, 64`,
        `  %h${i} = trunc i128 %h${i}a to i64`,
        `  %l${i} = trunc i128 %r${i} to i64`,
        `  %d${i} = call double @__ykc_bigtof64(i128 %r${i})`,
        `  call i32 (ptr, ...) @printf(ptr @fmt, i64 %h${i}, i64 %l${i}, double %d${i})`,
      ].join("\n"),
    );
    const ir = [
      m.ir,
      "declare i32 @printf(ptr, ...)",
      '@fmt = private constant [19 x i8] c"%016llx%016llx %a\\0A\\00"',
      "define i32 @main() {",
      ...lines,
      "  ret i32 0",
      "}",
    ].join("\n");
    const file = join(work, "helpers.ll");
    const exe = join(work, "helpers");
    writeFileSync(file, ir);
    execFileSync("clang", ["-O2", "-Wno-override-module", file, "-o", exe]);
    const out = execFileSync(exe, { encoding: "utf8" }).trim().split("\n");
    xs.forEach((x, i) => {
      const [bits, number] = (out[i] as string).split(" ");
      expect(bits).toBe(BigInt.asUintN(128, BigInt(x)).toString(16).padStart(32, "0"));
      expect(Number(BigInt.asIntN(128, BigInt(x)))).toBe(hexFloat(number as string));
    });
  }, 120_000);
});

/** A C `%a` hexadecimal float. */
function hexFloat(s: string): number {
  const m = /^(-?)0x([01])\.?([0-9a-f]*)p([+-]\d+)$/.exec(s);
  if (m === null) throw new Error(`not a %a float: ${s}`);
  const frac =
    m[3] === "" ? 0 : Number.parseInt(m[3] as string, 16) / 16 ** (m[3] as string).length;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) + frac) * 2 ** Number(m[4]);
}
