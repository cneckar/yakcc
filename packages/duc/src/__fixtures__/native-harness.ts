// SPDX-License-Identifier: Apache-2.0
// Test support for the native lowering of boxed values (#1292): a C harness around an object and the
// runtime, built natively or cross-linked against a target's glibc and run under QEMU; and the text
// form the runtime reads and writes values in (`yk_read`, `yk_write`).
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { libgccFlags } from "../build.js";
import type { LlvmModule } from "../emit-llvm.js";
import { compileObject, compileRuntime } from "../native.js";

export const has = (tool: string, ...args: string[]): boolean =>
  spawnSync(tool, args.length > 0 ? args : ["--version"]).status === 0;

const sysrootFlags = (triple: string): string[] => [
  "--sysroot=/",
  "-isystem",
  `/usr/${triple}/include`,
];

interface Target {
  readonly cflags: readonly string[];
  readonly link: readonly string[];
  readonly run: (exe: string) => [string, string[]];
  readonly cc: string;
}
const CROSS_TRIPLES: Readonly<Record<string, string>> = {
  "aarch64-linux": "aarch64-linux-gnu",
  "arm-linux": "arm-linux-gnueabihf",
  "riscv64-linux": "riscv64-linux-gnu",
};
const CROSS_FLAGS: Readonly<Record<string, readonly string[]>> = {
  "arm-linux": ["-march=armv7-a", "-mfloat-abi=hard", "-mfpu=vfpv3-d16"],
  "riscv64-linux": ["-march=rv64gc", "-mabi=lp64d"],
};
const QEMU: Readonly<Record<string, string>> = {
  "aarch64-linux": "qemu-aarch64",
  "arm-linux": "qemu-arm",
  "riscv64-linux": "qemu-riscv64",
};

function targetOf(target: string): Target {
  if (target === "x86_64-linux") return { cflags: [], link: [], run: (exe) => [exe, []], cc: "cc" };
  const triple = CROSS_TRIPLES[target] as string;
  return {
    cflags: sysrootFlags(triple),
    link: [
      `--target=${triple}`,
      ...sysrootFlags(triple),
      ...(CROSS_FLAGS[target] ?? []),
      `-L/usr/${triple}/lib`,
      "-fuse-ld=lld",
      "-static",
    ],
    run: (exe) => [QEMU[target] as string, [exe]],
    cc: "clang",
  };
}

/**
 * A C program linked against the native runtime for `target` with no C library (#2225), clang's
 * compile of yk.c or the shaved one, and run (under QEMU off x86-64): what it prints.
 */
export function runCWithRuntime(
  target: string,
  dir: string,
  source: string,
  shaved: boolean,
): { stdout: string; status: number | null } {
  const tag = `${target}-${shaved ? "shaved" : "compiled"}`;
  const rt = join(dir, `rt-${tag}.o`);
  writeFileSync(rt, compileRuntime({ target, cflags: NOLIBC_CFLAGS, shaved }));
  const c = join(dir, `c-${tag}.c`);
  writeFileSync(c, source);
  const exe = join(dir, `c-${tag}`);
  const t = targetOf(target);
  const link = spawnSync(
    t.cc,
    [
      ...t.link,
      ...NOLIBC_CFLAGS,
      "-nostdlib",
      "-static",
      "-no-pie",
      ...libgccFlags(target),
      c,
      rt,
      "-lgcc",
      "-o",
      exe,
    ],
    { encoding: "utf8" },
  );
  if (link.status !== 0) throw new Error(`linking ${tag}: ${link.stderr}`);
  const [cmd, args] = t.run(exe);
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 60_000 });
  return { stdout: r.stdout, status: r.status };
}

/** Whether the tools to build and run a target's harness are here. */
export function canRun(target: string): boolean {
  if (!has("llc") || !has("clang")) return false;
  if (target === "x86_64-linux")
    return has("cc") && process.platform === "linux" && process.arch === "x64";
  const triple = CROSS_TRIPLES[target];
  return (
    triple !== undefined &&
    has(QEMU[target] as string, "--version") &&
    spawnSync("test", ["-d", `/usr/${triple}/lib`]).status === 0
  );
}

/** A JavaScript value in the runtime's text form. */
export function encode(v: unknown): string {
  if (typeof v === "number") {
    const d = new DataView(new ArrayBuffer(8));
    d.setFloat64(0, v);
    return `n${d.getBigUint64(0).toString(16).padStart(16, "0")}`;
  }
  if (typeof v === "string") {
    let units = "";
    for (let i = 0; i < v.length; i++) units += v.charCodeAt(i).toString(16).padStart(4, "0");
    return `s${v.length}:${units}`;
  }
  if (Array.isArray(v)) return [`a${v.length}`, ...v.map(encode)].join(" ");
  if (v !== null && typeof v === "object")
    return [
      `o${Object.keys(v).length}`,
      ...Object.entries(v).flatMap(([k, x]) => [encode(k), encode(x)]),
    ].join(" ");
  if (typeof v === "bigint") return `b${v.toString()}`;
  if (v === undefined) return "u";
  if (v === null) return "l";
  if (v === true) return "t";
  if (v === false) return "f";
  throw new Error(`no text form for ${typeof v}`);
}

/** The runtime's text form read back as a JavaScript value. */
export function decode(text: string): unknown {
  let at = 0;
  const read = (): unknown => {
    while (text[at] === " ") at++;
    const c = text[at++];
    if (c === "n") {
      const d = new DataView(new ArrayBuffer(8));
      d.setBigUint64(0, BigInt(`0x${text.slice(at, at + 16)}`));
      at += 16;
      return d.getFloat64(0);
    }
    if (c === "s") {
      const colon = text.indexOf(":", at);
      const len = Number(text.slice(at, colon));
      at = colon + 1;
      let s = "";
      for (let i = 0; i < len; i++, at += 4)
        s += String.fromCharCode(Number.parseInt(text.slice(at, at + 4), 16));
      return s;
    }
    if (c === "a") {
      let end = at;
      while (/[0-9]/.test(text[end] as string)) end++;
      const len = Number(text.slice(at, end));
      at = end;
      return Array.from({ length: len }, read);
    }
    if (c === "o") {
      let end = at;
      while (/[0-9]/.test(text[end] as string)) end++;
      const len = Number(text.slice(at, end));
      at = end;
      const o: Record<string, unknown> = {};
      for (let i = 0; i < len; i++) {
        const k = read() as string;
        o[k] = read();
      }
      return o;
    }
    if (c === "b") {
      let end = at;
      while (/[-0-9]/.test(text[end] ?? "")) end++;
      const v = BigInt(text.slice(at, end));
      at = end;
      return v;
    }
    if (c === "F") return FUNCTION;
    return { u: undefined, l: null, t: true, f: false }[c as "u" | "l" | "t" | "f"];
  };
  return read();
}

/** What the runtime writes for a function: its value has no text form. */
export const FUNCTION = Symbol("function");

/**
 * Two values the same: Object.is for primitives, element by element for arrays, key by key (in
 * order) for objects; a function is any function.
 */
export function same(a: unknown, b: unknown): boolean {
  if (a === FUNCTION || b === FUNCTION) return typeof (a === FUNCTION ? b : a) === "function";
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (
    a !== null &&
    b !== null &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every(
        (k, i) =>
          k === kb[i] && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
      )
    );
  }
  return Object.is(a, b);
}

let built = 0;

/**
 * YK_NOLIBC=1: the harnesses linked with no C library (#1361 P1), the runtime on system calls
 * alone, so every native test runs against nolibc.h too, on each target.
 */
const NOLIBC = process.env.YK_NOLIBC === "1";
const NOLIBC_CFLAGS = [
  "-DYK_NOLIBC",
  "-ffreestanding",
  "-fno-builtin",
  "-fno-math-errno",
  "-fno-stack-protector",
];

/**
 * The runtime as `harness` links it, for a test that links its own C harness on x86-64 (#2153): with
 * no C library under YK_NOLIBC=1, and then shaved, unless YAKCC_SHAVED_RUNTIME=0.
 */
export function harnessRuntime(): Uint8Array {
  return compileRuntime({ cflags: NOLIBC ? NOLIBC_CFLAGS : [] });
}

/**
 * The top of such a test's C harness: the C library's headers, or under YK_NOLIBC=1 the declarations
 * of what the runtime defines for itself (nolibc.h), which has no scanf. So the harness reads its
 * input with these two, on fgetc, either way: a word (skipping blanks before it, and taking the one
 * blank after it), and an unsigned decimal word. Each returns 0 at the end of the input.
 */
export const C_PRELUDE = `${
  NOLIBC
    ? `#include <stddef.h>
#include <stdint.h>
typedef struct FILE FILE; extern FILE *stdin, *stdout, *stderr;
int fgetc(FILE *); int fputc(int, FILE *); int fflush(FILE *);
size_t strlen(const char *); int strcmp(const char *, const char *);
void *memcpy(void *, const void *, size_t); void *memset(void *, int, size_t);
void *malloc(size_t); void free(void *); void exit(int); void abort(void);
/* printf and fprintf here, on fputc: %s %c %d %u %llu and %%, the ones these harnesses use. Not the
   runtime's, so that what a harness prints does not depend on the runtime it tests (#2225 gave the
   shaved runtime's variadic functions their C entry points). Any other conversion is written as
   "<bad format>", so a test sees it. */
static void __attribute__((unused)) h_digits(FILE *f, unsigned long long u, int neg) {
  char d[24];
  int n = 0;
  do d[n++] = (char)('0' + u % 10); while ((u /= 10) != 0);
  if (neg) fputc('-', f);
  while (n > 0) fputc(d[--n], f);
}
static int __attribute__((unused)) h_fprintf(FILE *f, const char *fmt, ...) {
  __builtin_va_list ap;
  __builtin_va_start(ap, fmt);
  for (const char *p = fmt; *p; p++) {
    if (*p != '%') { fputc(*p, f); continue; }
    p++;
    if (*p == '%') fputc('%', f);
    else if (*p == 'c') fputc(__builtin_va_arg(ap, int), f);
    else if (*p == 's') for (const char *x = __builtin_va_arg(ap, const char *); *x; x++) fputc(*x, f);
    else if (*p == 'd') { int v = __builtin_va_arg(ap, int); h_digits(f, v < 0 ? 0u - (unsigned)v : (unsigned)v, v < 0); }
    else if (*p == 'u') h_digits(f, __builtin_va_arg(ap, unsigned), 0);
    else if (p[0] == 'l' && p[1] == 'l' && p[2] == 'u') { h_digits(f, __builtin_va_arg(ap, unsigned long long), 0); p += 2; }
    else { for (const char *x = "<bad format>"; *x; x++) fputc(*x, f); break; }
  }
  __builtin_va_end(ap);
  return 0;
}
#define fprintf h_fprintf
#define printf(...) h_fprintf(stdout, __VA_ARGS__)`
    : `#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>`
}
/* A number as text, for printf's %s: its integer digits when it is one, else "non-integer"
   (nolibc.h's printf has no %g, and every number these harnesses print is an integer). */
static const char *__attribute__((unused)) h_num(double v) {
  static char bufs[8][32];
  static unsigned next = 0;
  char *b = bufs[next++ % 8];
  if (!(v == v && v > -9.0e18 && v < 9.0e18 && (double)(long long)v == v)) return "non-integer";
  long long x = (long long)v;
  unsigned long long u = x < 0 ? 0ull - (unsigned long long)x : (unsigned long long)x;
  char d[24];
  int n = 0, i = 0;
  do d[n++] = (char)('0' + u % 10); while ((u /= 10) != 0);
  if (x < 0) b[i++] = '-';
  while (n > 0) b[i++] = d[--n];
  b[i] = 0;
  return b;
}
static int __attribute__((unused)) h_blank(int c) { return c == ' ' || c == '\\n' || c == '\\t' || c == '\\r'; }
static int __attribute__((unused)) h_word(char *b, int cap) {
  int c, n = 0;
  do c = fgetc(stdin); while (h_blank(c));
  if (c < 0) return 0;
  for (; c >= 0 && !h_blank(c); c = fgetc(stdin)) if (n < cap - 1) b[n++] = (char)c;
  b[n] = 0;
  return 1;
}
static int __attribute__((unused)) h_uint(unsigned *v) {
  char b[24];
  if (!h_word(b, sizeof b)) return 0;
  unsigned x = 0;
  for (const char *p = b; *p; p++) {
    if (*p < '0' || *p > '9') return 0;
    x = x * 10 + (unsigned)(*p - '0');
  }
  *v = x;
  return 1;
}
`;

/**
 * Link such a harness in `dir` (its C sources and objects, with any -D flags, in `args`) into `run`:
 * as before with the C library, or under YK_NOLIBC=1 with none, as `harness` links.
 */
export function linkHarness(dir: string, args: readonly string[]) {
  return spawnSync(
    "cc",
    NOLIBC
      ? [
          ...NOLIBC_CFLAGS,
          "-nostdlib",
          "-static",
          "-no-pie",
          ...libgccFlags("x86_64-linux"),
          ...args,
          "-lgcc",
          "-o",
          "run",
        ]
      : [...args, "-lm", "-o", "run"],
    { cwd: dir },
  );
}

/**
 * The module and the runtime linked into a harness for the target. The harness reads each call's
 * arguments and writes its result, one line each; a call that throws ends the run with the error.
 */
export function harness(
  m: LlvmModule,
  work: string,
  target = "x86_64-linux",
  /**
   * The runtime: shaved (yk.c raised and lowered freestanding, #2153; with no C library, or with
   * `libc` the C library's), or compiled by clang. By default it is shaved under YK_NOLIBC=1, and
   * with the C library where its stored set lowers (compileRuntime; YAKCC_SHAVED_RUNTIME=0 compiles
   * it). `libc` links the C library whatever YK_NOLIBC says.
   */
  runtime: { readonly shaved?: boolean; readonly libc?: boolean } = {},
): (calls: readonly unknown[][]) => { results: unknown[]; stderr: string } {
  const t = targetOf(target);
  const dir = join(work, `h${built++}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "f.o"), compileObject(m, { target }));
  const libc = runtime.libc === true;
  const shaved = runtime.shaved ?? (!libc && process.env.YAKCC_SHAVED_RUNTIME !== "0" && NOLIBC);
  const nolibc = !libc && (NOLIBC || shaved);
  writeFileSync(
    join(dir, "yk.o"),
    compileRuntime({
      target,
      cflags: [...t.cflags, ...(nolibc ? NOLIBC_CFLAGS : [])],
      ...(runtime.shaved !== undefined || nolibc ? { shaved } : {}),
    }),
  );
  const n = m.params.length;
  writeFileSync(
    join(dir, "h.c"),
    [
      ...(nolibc
        ? [
            "typedef struct FILE FILE; extern FILE *stdin, *stdout;",
            "int fputc(int, FILE *); int fflush(FILE *);",
            "#define setvbuf(f, b, m, n) ((void)0)",
          ]
        : ["#include <stdio.h>"]),
      "#include <stdint.h>",
      "typedef uint64_t yk;",
      `extern yk ${m.symbol}(${Array(n).fill("yk").join(", ") || "void"});`,
      "yk yk_read(FILE *); void yk_write(FILE *, yk); yk yk_settle(yk);",
      // After each call its jobs run, and a promise is written as what it settles to (#1295).
      `int main(void) { setvbuf(stdout, NULL, _IOFBF, 1 << 16); for (;;) { ${Array.from({ length: n }, (_, i) => `yk a${i} = yk_read(stdin);`).join(" ")} yk_write(stdout, yk_settle(${m.symbol}(${Array.from({ length: n }, (_, i) => `a${i}`).join(", ")}))); fputc('\\n', stdout); fflush(stdout); } }`,
    ].join("\n"),
  );
  const cc = spawnSync(
    t.cc,
    nolibc
      ? [
          ...t.link,
          ...NOLIBC_CFLAGS,
          "-nostdlib",
          "-static",
          "-no-pie",
          ...libgccFlags(target),
          "-O0",
          "h.c",
          "f.o",
          "yk.o",
          "-lgcc",
          "-o",
          "run",
        ]
      : [...t.link, "-O0", "h.c", "f.o", "yk.o", "-lm", "-o", "run"],
    { cwd: dir },
  );
  if (cc.status !== 0) throw new Error(`${t.cc} failed: ${cc.stderr.toString()}`);
  return (calls) => {
    const input = calls.map((args) => args.map(encode).join(" ")).join("\n");
    const [exe, args] = t.run(join(dir, "run"));
    const run = spawnSync(exe, args, { input: `${input}\n`, maxBuffer: 1 << 26 });
    const lines = run.stdout
      .toString()
      .split("\n")
      .filter((l) => l !== "");
    return { results: lines.map(decode), stderr: run.stderr.toString() };
  };
}
