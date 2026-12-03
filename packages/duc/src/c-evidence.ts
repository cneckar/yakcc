// SPDX-License-Identifier: Apache-2.0
/**
 * Evidence for a raised C, C++ or Rust function (#1652, item 4): differential vectors against the
 * natively compiled original. A function's inputs are generated from its C signature (edge values
 * and a seeded sample for each parameter's kind); the original, compiled by clang from the same
 * sources and arguments (or rustc's IR), is called on each and its result recorded. The atom is
 * then checked against the vectors by running it over the memory leaves.
 *
 * A function with a scalar signature (integers, bool, float, double; any return of those or void)
 * gets vectors. One that takes or returns a pointer or a record, a method, or a function with
 * internal linkage (not callable from another object) is listed as skipped with the reason.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ts } from "ts-morph";
import type { FileArgs } from "./c-files.js";
import { type CSignature, C_LEAVES_JS, createCMemory, createCSystem } from "./raise-c.js";
import { type RaiseResult, filesUnder } from "./raise.js";

/** One call: each argument and the result, as text (an integer in decimal, a float by its bits). */
export interface Vector {
  readonly args: readonly string[];
  readonly result: string;
}

export interface FunctionVectors {
  readonly name: string;
  readonly signature: CSignature;
  readonly vectors: readonly Vector[];
  /** Calls the original did not return from (within a second) or crashed on: not vectors. */
  readonly unreturned: number;
}

/**
 * What the original is built from: the same files and arguments raise() was given, a whole module
 * of LLVM IR, or a Cargo crate (built natively as a static library).
 */
export type NativeOriginal =
  | { readonly kind: "c"; readonly files: readonly string[]; readonly args?: FileArgs }
  | { readonly kind: "llvm-ir"; readonly ir: readonly string[] }
  | { readonly kind: "cargo"; readonly dir: string };

const SCALAR: Readonly<
  Record<string, { c: string; bits: number; signed: boolean; float?: boolean }>
> = {
  bool: { c: "_Bool", bits: 1, signed: false },
  i8: { c: "int8_t", bits: 8, signed: true },
  u8: { c: "uint8_t", bits: 8, signed: false },
  i16: { c: "int16_t", bits: 16, signed: true },
  u16: { c: "uint16_t", bits: 16, signed: false },
  i32: { c: "int32_t", bits: 32, signed: true },
  u32: { c: "uint32_t", bits: 32, signed: false },
  i64: { c: "int64_t", bits: 64, signed: true },
  u64: { c: "uint64_t", bits: 64, signed: false },
  f32: { c: "float", bits: 32, signed: true, float: true },
  f64: { c: "double", bits: 64, signed: true, float: true },
};

/** Why a function gets no vectors, or undefined when it does. */
export function vectorable(name: string, s: CSignature | undefined): string | undefined {
  if (s === undefined) return "no signature (a function written, not raised)";
  if (s.method) return "a method (takes its object's address)";
  // (A file's static function is keyed `name__unit`: no other object can call it.)
  if (/^[A-Za-z]\w*__\w+$/.test(name)) return "internal linkage";
  for (const p of s.params) if (SCALAR[p] === undefined) return `a parameter of kind ${p}`;
  if (s.ret !== "void" && SCALAR[s.ret] === undefined) return `a result of kind ${s.ret}`;
  return undefined;
}

/** A seeded generator (xorshift64*), so the vectors are the same each run. */
function generator(seed: number): () => bigint {
  let x = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n;
  return () => {
    x ^= x >> 12n;
    x ^= (x << 25n) & 0xffffffffffffffffn;
    x ^= x >> 27n;
    return (x * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
  };
}

/** A kind's values as raw bits (an integer's two's complement, a float's IEEE bits). */
function valuesOf(kind: string, count: number, next: () => bigint): bigint[] {
  const k = SCALAR[kind] as (typeof SCALAR)[string];
  const mask = (1n << BigInt(k.bits)) - 1n;
  if (kind === "bool") return [0n, 1n, ...Array.from({ length: count }, () => next() & 1n)];
  if (kind === "f64")
    return [
      0n,
      0x8000000000000000n,
      0x3ff0000000000000n,
      0xbff8000000000000n,
      0x7ff0000000000000n,
      0xfff0000000000000n,
      0x7ff8000000000000n,
      1n,
      0x7fefffffffffffffn,
      ...Array.from({ length: count }, (_, i) =>
        i % 2 === 0 ? next() : (0x3f00000000000000n + (next() & 0x00ffffffffffffffn)) & mask,
      ),
    ];
  if (kind === "f32")
    return [
      0n,
      0x80000000n,
      0x3f800000n,
      0x7f800000n,
      0xff800000n,
      0x7fc00000n,
      1n,
      ...Array.from({ length: count }, () => next() & mask),
    ];
  const edges = [0n, 1n, mask, mask >> 1n, (mask >> 1n) + 1n, 2n, 10n, mask - 1n];
  return [
    ...edges,
    ...Array.from({ length: count }, (_, i) => (i % 3 === 0 ? next() & 0xffn : next()) & mask),
  ];
}

/** A raw value as the text a vector records: an integer in decimal, a float's bits in hex. */
function text(kind: string, raw: bigint): string {
  const k = SCALAR[kind] as (typeof SCALAR)[string];
  if (k.float === true) return `0x${raw.toString(16).padStart(k.bits / 4, "0")}`;
  return k.signed ? String(BigInt.asIntN(k.bits, raw)) : String(BigInt.asUintN(k.bits, raw));
}

/**
 * The vectors of each function of `result` that has a scalar signature, computed by the original
 * compiled natively. `count` generated calls per function, besides each kind's edge values.
 */
export function differentialVectors(
  original: NativeOriginal,
  result: RaiseResult,
  options: {
    readonly count?: number;
    readonly seed?: number;
    readonly only?: readonly string[];
  } = {},
): { vectors: FunctionVectors[]; skipped: { name: string; reason: string }[] } {
  const count = options.count ?? 24;
  const only = new Set(options.only ?? result.roots);
  const skipped: { name: string; reason: string }[] = [];
  const chosen: { name: string; signature: CSignature; calls: bigint[][] }[] = [];
  let seed = options.seed ?? 1652;
  const work = mkdtempSync(join(tmpdir(), "yakcc-evidence-"));
  try {
    const objects = buildOriginal(original, work);
    // (What another object can call: the symbols the original defines globally.)
    const exported = new Set<string>();
    for (const o of objects)
      for (const line of execFileSync("nm", ["--defined-only", o], { encoding: "utf8" }).split(
        "\n",
      )) {
        const m = /^\S*\s+([TWV])\s+(\S+)$/.exec(line);
        if (m !== null) exported.add(m[2] as string);
      }
    for (const f of result.functions) {
      if (!only.has(f.name)) continue;
      const why =
        vectorable(f.name, f.signature) ?? (exported.has(f.name) ? undefined : "internal linkage");
      if (why !== undefined) {
        skipped.push({ name: f.name, reason: why });
        continue;
      }
      const s = f.signature as CSignature;
      const next = generator(seed++);
      const columns = s.params.map((p) => valuesOf(p, count, next));
      const n = Math.max(1, ...columns.map((c) => c.length));
      // (Each column's edges in turn against the others' samples: every edge value is used.)
      const calls = Array.from({ length: n }, (_, i) =>
        columns.map((c) => c[i % c.length] as bigint),
      );
      chosen.push({ name: f.name, signature: s, calls });
    }
    if (chosen.length === 0) return { vectors: [], skipped };
    const lit = (kind: string, raw: bigint): string => {
      const k = SCALAR[kind] as (typeof SCALAR)[string];
      if (kind === "f64") return `yk__bits_f64(0x${raw.toString(16)}ULL)`;
      if (kind === "f32") return `yk__bits_f32(0x${raw.toString(16)}U)`;
      return k.signed
        ? `(${k.c})(int64_t)0x${BigInt.asUintN(64, BigInt.asIntN(k.bits, raw)).toString(16)}ULL`
        : `(${k.c})0x${raw.toString(16)}ULL`;
    };
    const print = (kind: string, e: string): string => {
      if (kind === "void") return `(${e}, yk_put_void())`;
      if (kind === "f64") return `yk_put_f64(${e})`;
      if (kind === "f32") return `yk_put_f32(${e})`;
      return (SCALAR[kind] as (typeof SCALAR)[string]).signed ? `yk_put_i(${e})` : `yk_put_u(${e})`;
    };
    const driver = `#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
/* Each call in a child of its own with an alarm: one that does not return (a loop outside the
   function's domain) or crashes prints "!" and is not a vector. */
static int yk_call(void) {
  fflush(stdout);
  pid_t pid = fork();
  if (pid == 0) { alarm(1); return 1; }
  int st = 0;
  waitpid(pid, &st, 0);
  if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) { puts("!"); fflush(stdout); }
  return 0;
}
static void yk_done(void) { fflush(stdout); _exit(0); }
static void yk_put_void(void) { puts("void"); }
static double yk__bits_f64(uint64_t b) { double x; memcpy(&x, &b, 8); return x; }
static float yk__bits_f32(uint32_t b) { float x; memcpy(&x, &b, 4); return x; }
static void yk_put_i(int64_t v) { printf("%lld\\n", (long long)v); }
static void yk_put_u(uint64_t v) { printf("%llu\\n", (unsigned long long)v); }
static void yk_put_f64(double v) { uint64_t b; memcpy(&b, &v, 8); printf("0x%016llx\\n", (unsigned long long)b); }
static void yk_put_f32(float v) { uint32_t b; memcpy(&b, &v, 4); printf("0x%08x\\n", b); }
${chosen
  .map(
    (c, i) =>
      `${c.signature.ret === "void" ? "void" : (SCALAR[c.signature.ret] as (typeof SCALAR)[string]).c} yk_fn${i}(${c.signature.params.map((p) => (SCALAR[p] as (typeof SCALAR)[string]).c).join(", ") || "void"}) __asm__(${JSON.stringify(c.name)});`,
  )
  .join("\n")}
int main(void) {
${chosen
  .flatMap((c, i) =>
    c.calls.map(
      (args) =>
        `  if (yk_call()) { ${print(c.signature.ret, `yk_fn${i}(${args.map((a, j) => lit(c.signature.params[j] as string, a)).join(", ")})`)}; yk_done(); }`,
    ),
  )
  .join("\n")}
  return 0;
}
`;
    const main = join(work, "driver.c");
    writeFileSync(main, driver);
    const exe = join(work, "original");
    execFileSync(
      "clang++",
      ["-x", "c", main, "-x", "none", ...objects, "-o", exe, "-lm", "-lpthread", "-ldl"],
      {
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    const lines = execFileSync(exe, { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n");
    let at = 0;
    const vectors = chosen.map((c) => {
      const out: Vector[] = [];
      let unreturned = 0;
      for (const args of c.calls) {
        const line = (lines[at++] as string).trim();
        if (line === "!") unreturned++;
        else
          out.push({
            args: args.map((a, j) => text(c.signature.params[j] as string, a)),
            result: line,
          });
      }
      return { name: c.name, signature: c.signature, vectors: out, unreturned };
    });
    return { vectors, skipped };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * rustc's LLVM may be newer than clang's: the poison flags newer IR writes (`trunc nuw`,
 * `getelementptr inbounds nuw`, `icmp samesign`, `uitofp nneg`, `captures(…)`) dropped or spelled
 * the older way. Dropping one only defines
 * more, so the original computes the same wherever it was defined.
 */
function olderIr(text: string): string {
  return text
    .replace(/\btrunc((?: nuw| nsw)+) /g, "trunc ")
    .replace(/\bgetelementptr( inbounds)?((?: nuw| nusw)+) /g, "getelementptr$1 ")
    .replace(/\bicmp samesign /g, "icmp ")
    .replace(/\buitofp nneg /g, "uitofp ")
    .replace(/\bcaptures\(none\)/g, "nocapture")
    .replace(/ captures\([^)]*\)/g, "");
}

function buildOriginal(original: NativeOriginal, work: string): string[] {
  if (original.kind === "cargo") {
    const target = join(work, "target");
    execFileSync(
      "cargo",
      ["rustc", "--release", "--lib", "--crate-type", "staticlib", "--target-dir", target],
      { cwd: original.dir, stdio: ["ignore", "ignore", "pipe"] },
    );
    // (The crate's own library: `release/lib<name>.a`, perhaps under a target triple.)
    const libs = filesUnder(target, /\.a$/).filter((f) => /\/release\/[^/]+\.a$/.test(f));
    if (libs.length === 0) throw new Error(`cargo built no static library for ${original.dir}`);
    return libs;
  }
  if (original.kind === "llvm-ir")
    return original.ir.map((text, i) => {
      const ll = join(work, `m${i}.ll`);
      const o = join(work, `m${i}.o`);
      writeFileSync(ll, olderIr(text));
      execFileSync("clang", ["-c", "-O0", "-Wno-override-module", ll, "-o", o], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      return o;
    });
  return original.files.map((f, i) => {
    const args = typeof original.args === "function" ? original.args(f) : (original.args ?? []);
    const o = join(work, `o${i}.o`);
    execFileSync(
      /\.(cc|cpp|cxx|C)$/.test(f) ? "clang++" : "clang",
      [...args, "-O0", "-c", f, "-o", o],
      {
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    return o;
  });
}

/** A raised result's atoms as functions over one memory, calling one another by name. */
export function linkRaised(result: RaiseResult): {
  readonly call: (name: string, ...args: unknown[]) => unknown;
  readonly memory: ReturnType<typeof createCMemory>;
} {
  type Fn = (...a: unknown[]) => unknown;
  const memory = createCMemory();
  const system = createCSystem(memory);
  const leaves: Record<string, Fn> = {
    ...(C_LEAVES_JS as unknown as Record<string, Fn>),
    ...(memory.leaves as unknown as Record<string, Fn>),
    ...(system.leaves as unknown as Record<string, Fn>),
  };
  const env: Record<string, Fn> = { ...leaves };
  const names = [...Object.keys(leaves), ...result.functions.map((f) => f.name)];
  const missing =
    (n: string): Fn =>
    () => {
      throw new Error(`no atom or leaf for ${n}`);
    };
  const fns = new Map<string, Fn>(
    names.map((n) => [n, (...x: unknown[]) => (env[n] ?? missing(n))(...x)]),
  );
  for (const n of result.externals) if (!fns.has(n)) fns.set(n, missing(n));
  const all = [...fns.keys()];
  for (const f of result.functions) {
    const js = ts
      .transpileModule(f.typescript, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
      .outputText.replace(/^export /m, "");
    env[f.name] = new Function(...all, `${js}; return f;`)(...all.map((n) => fns.get(n))) as Fn;
  }
  for (const [k, d] of result.statics) memory.defineStatic(k, d);
  memory.resolveFunctions((name) => fns.get(name));
  return { call: (name, ...args) => (env[name] as Fn)(...args), memory };
}

/** An argument as the atom takes it (a number, or a bigint for a 64-bit integer). */
function argOf(kind: string, t: string): unknown {
  if (kind === "f64") {
    const b = new DataView(new ArrayBuffer(8));
    b.setBigUint64(0, BigInt(t));
    return b.getFloat64(0);
  }
  if (kind === "f32") {
    const b = new DataView(new ArrayBuffer(4));
    b.setUint32(0, Number(BigInt(t)));
    return b.getFloat32(0);
  }
  return kind === "i64" || kind === "u64" ? BigInt(t) : Number(t);
}

/** An atom's result as a vector records it. */
function resultOf(kind: string, v: unknown): string {
  if (kind === "void") return "void";
  if (kind === "f64" || kind === "f32") {
    const wide = kind === "f64";
    const b = new DataView(new ArrayBuffer(8));
    if (wide) b.setFloat64(0, Number(v));
    else b.setFloat32(0, Number(v));
    return wide
      ? `0x${b.getBigUint64(0).toString(16).padStart(16, "0")}`
      : `0x${b.getUint32(0).toString(16).padStart(8, "0")}`;
  }
  const k = SCALAR[kind] as (typeof SCALAR)[string];
  const big =
    typeof v === "bigint" ? v : BigInt(typeof v === "boolean" ? Number(v) : Math.trunc(Number(v)));
  if (kind === "bool") return big === 0n ? "0" : "1";
  return k.signed ? String(BigInt.asIntN(k.bits, big)) : String(BigInt.asUintN(k.bits, big));
}

/** Each vector's call of the atom, compared: the vectors it does not reproduce. */
export function checkVectors(
  linked: ReturnType<typeof linkRaised>,
  fv: FunctionVectors,
): { passed: number; failures: string[] } {
  const failures: string[] = [];
  let passed = 0;
  for (const v of fv.vectors) {
    let got: string;
    try {
      got = resultOf(
        fv.signature.ret,
        linked.call(fv.name, ...v.args.map((a, i) => argOf(fv.signature.params[i] as string, a))),
      );
    } catch (e) {
      got = `threw ${(e as Error).message}`;
    }
    // (A NaN is any NaN: the payload a native operation leaves is not the language's.)
    const nan = (x: string): boolean => {
      if (!/^0x[0-9a-f]+$/.test(x)) return false;
      const b = BigInt(x);
      return fv.signature.ret === "f64"
        ? ((b >> 52n) & 0x7ffn) === 0x7ffn && (b & ((1n << 52n) - 1n)) !== 0n
        : fv.signature.ret === "f32" && ((b >> 23n) & 0xffn) === 0xffn && (b & 0x7fffffn) !== 0n;
    };
    if (got === v.result || (nan(got) && nan(v.result))) passed++;
    else failures.push(`${fv.name}(${v.args.join(", ")}): atom ${got}, native ${v.result}`);
  }
  return { passed, failures };
}
