// SPDX-License-Identifier: Apache-2.0
/**
 * Evidence for a raised C, C++ or Rust function (#1652, item 4): differential vectors against the
 * natively compiled original. A function's inputs are generated from its C signature (edge values
 * and a seeded sample for each parameter's kind); the original, compiled by clang from the same
 * sources and arguments (or rustc's IR), is called on each and its result recorded. The atom is
 * then checked against the vectors by running it over the memory leaves.
 *
 * A function whose parameters and result are scalars (integers, bool, float, double) or pointers
 * gets vectors. Each pointer parameter is a buffer of BUFFER bytes, filled from a seed the vector
 * records (the last byte 0, so a string ends in it), the integer parameters of such a function
 * kept small (a length or an index inside the buffer), and the result is the returned value with
 * each buffer's hash after the call (what it wrote; a pointer into a buffer it wrote is hashed as
 * that buffer and offset). A pointer returned is recorded as the buffer and offset it points into,
 * `null`, or `other`. One that takes or returns a record, a method, or
 * a function with internal linkage (not callable from another object) is skipped with the reason.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ts } from "ts-morph";
import { LIBC_ATOM_SOURCES, LIBC_STATICS } from "./atoms/libc.js";
import { type FileArgs, instanceOfMember, libstdcxxExports } from "./c-files.js";
import {
  CMemoryTrap,
  type CRecordAbi,
  type CSignature,
  C_LEAVES_JS,
  type StaticDef,
  createCMemory,
  createCSystem,
} from "./raise-c.js";
import { RUSTC_FILE_ARGS, type RaiseResult, filesUnder } from "./raise.js";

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
  | { readonly kind: "cargo"; readonly dir: string }
  /** One Rust file, a library crate of its own (as raise's `rust` input compiles it). */
  | { readonly kind: "rust"; readonly file: string };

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

/**
 * The bytes of each pointer parameter's buffer: room for the object a pointer parameter names, a
 * library's state record among them (zlib's `deflate_state` is 5952 bytes, `inflate_state` 7160).
 * In a smaller one, the native original writes past the buffer (undefined, unnoticed) where the
 * atom traps, and the vector is evidence of neither.
 */
export const BUFFER = 16384;

/** A buffer's bytes from its seed (xorshift64, the driver's the same), its last byte 0. */
function fill(seed: bigint): Uint8Array {
  // A seed of 64 bits runs on two 32-bit halves: the same bytes, without a BigInt per step.
  if (seed < 0n || seed >= 1n << 64n) return fillWide(seed);
  const b = new Uint8Array(BUFFER);
  const x = seed | 1n;
  let hi = Number(x >> 32n) >>> 0;
  let lo = Number(x & 0xffffffffn) >>> 0;
  for (let k = 0; k < BUFFER; k++) {
    // x ^= x << 13
    hi = (hi ^ ((hi << 13) | (lo >>> 19))) >>> 0;
    lo = (lo ^ (lo << 13)) >>> 0;
    // x ^= x >> 7
    lo = (lo ^ ((lo >>> 7) | (hi << 25))) >>> 0;
    hi = (hi ^ (hi >>> 7)) >>> 0;
    // x ^= x << 17
    hi = (hi ^ ((hi << 17) | (lo >>> 15))) >>> 0;
    lo = (lo ^ (lo << 17)) >>> 0;
    b[k] = lo & 0xff;
  }
  b[BUFFER - 1] = 0;
  return b;
}

/** fill() on BigInts, for a seed outside 64 bits (its high bits reach the low ones by `>>`). */
function fillWide(seed: bigint): Uint8Array {
  const b = new Uint8Array(BUFFER);
  let x = seed | 1n;
  const m = 0xffffffffffffffffn;
  for (let k = 0; k < BUFFER; k++) {
    x ^= (x << 13n) & m;
    x ^= x >> 7n;
    x ^= (x << 17n) & m;
    b[k] = Number(x & 0xffn);
  }
  b[BUFFER - 1] = 0;
  return b;
}

/** FNV-1a, 64-bit, as 16 hex digits (the driver's the same). */
/**
 * A buffer as its hash reads it: each 8-byte word (by offset in the buffer) that is the address of
 * a byte in one of the call's buffers, or just past one, is written as the canonical
 * `0x59b0 << 48 | i << 32 | offset`, so a pointer the function stored hashes the same natively and
 * over the memory leaves, whose addresses differ. One that is an address in the program's image (a
 * function, a static, a constant: zlib's `_tr_init` stores `&static_l_desc`) is written as
 * `0x59b1 << 48`: the image's addresses differ too, and which of its objects it is, is not compared.
 * One in the heap (what the function allocated, a string's characters) is written as
 * `0x59b2 << 48`, for the same reason. The driver's `__ykdrv_done` does the same.
 */
function canonical(
  b: Uint8Array,
  bases: readonly number[],
  inImage: (a: number) => boolean,
  inHeap: (a: number) => boolean,
  input?: Uint8Array,
): Uint8Array {
  const out = b.slice();
  const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const was = input === undefined ? undefined : new DataView(input.buffer, input.byteOffset);
  for (let k = 0; k + 8 <= out.length; k += 8) {
    const w = v.getBigUint64(k, true);
    // (A word the buffer was filled with and the call left is its bytes, not an address: the
    // model's addresses are small numbers, as a word of bools, 0 or 1 each, is; a native process
    // has none there.)
    if (was !== undefined && was.getBigUint64(k, true) === w) continue;
    const at = within(w, bases);
    if (at !== undefined)
      v.setBigUint64(k, (0x59b0n << 48n) | (BigInt(at.i) << 32n) | BigInt(at.d), true);
    else if (w > 0n && w < 1n << 47n) {
      // (In a region, or just past one, as a buffer is: natively the image and the heap are
      // ranges, and a vector's end, one past its allocation, is in the heap's.)
      const a = Number(w);
      const image = inImage(a) || (!inHeap(a) && inImage(a - 1));
      if (image) v.setBigUint64(k, 0x59b1n << 48n, true);
      else if (inHeap(a) || inHeap(a - 1)) v.setBigUint64(k, 0x59b2n << 48n, true);
    }
  }
  return out;
}

/**
 * The buffer an address is in, or just past, and its offset there. One it is in comes first: the
 * buffers can be adjacent, and the end of one is then the start of the next.
 */
function within(p: bigint, bases: readonly number[]): { i: number; d: number } | undefined {
  for (const past of [false, true])
    for (let i = 0; i < bases.length; i++) {
      const d = p - BigInt(bases[i] as number);
      if (past ? d === BigInt(BUFFER) : d >= 0n && d < BigInt(BUFFER)) return { i, d: Number(d) };
    }
  return undefined;
}

function fnv(b: Uint8Array): string {
  // On two 32-bit halves: the prime is 2^40 + 0x1b3, so h * prime is (h << 40) + h * 0x1b3, every
  // partial product under 2^53.
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (const x of b) {
    lo = (lo ^ x) >>> 0;
    const low = lo * 0x1b3;
    // (`>>> 0` takes an integer under 2^53 modulo 2^32 exactly.)
    hi = (hi * 0x1b3 + ((low / 0x100000000) | 0) + ((lo << 8) >>> 0)) >>> 0;
    lo = low >>> 0;
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

/**
 * A signature as the function is called: a method (C++, not static) with its object's address
 * first, as the Itanium ABI passes it and its atom takes it (`__this`). Its object is a buffer.
 */
function asCalled(s: CSignature): CSignature {
  return s.method
    ? {
        ...s,
        params: ["ptr", ...s.params],
        ...(s.records !== undefined ? { records: [undefined, ...s.records] } : {}),
        ...(s.bools !== undefined || s.thisBools !== undefined
          ? { bools: [s.thisBools, ...(s.bools ?? s.params.map(() => undefined))] }
          : {}),
        ...(s.pointees !== undefined || s.thisPointee !== undefined
          ? { pointees: [s.thisPointee, ...(s.pointees ?? s.params.map(() => undefined))] }
          : {}),
        method: false,
      }
    : s;
}

/** A parameter's record, where it is one. */
function recordOf(s: CSignature, j: number): CRecordAbi | undefined {
  return s.params[j] === "rec" ? s.records?.[j] : undefined;
}

/**
 * The buffers a parameter takes: a pointer, one; a record, one for its bytes and one for each
 * pointer in it (what it points to); a scalar, none.
 */
function slotsOf(s: CSignature, j: number): number {
  if (s.params[j] === "ptr") return 1;
  const r = recordOf(s, j);
  return r === undefined ? 0 : 1 + (r.scalars ?? []).filter((x) => x.kind === "ptr").length;
}

function slotCount(s: CSignature): number {
  return s.params.reduce((n, _, j) => n + slotsOf(s, j), 0);
}

/**
 * Whether a call's integers are kept small (a length or an index inside a buffer): when it is
 * given a buffer, as a pointer or in a record.
 */
function smallOf(s: CSignature): boolean {
  return s.params.some((_, j) => slotsOf(s, j) > (s.params[j] === "rec" ? 1 : 0));
}

const SCALAR_BYTES: Readonly<Record<string, number>> = {
  bool: 1,
  i8: 1,
  u8: 1,
  i16: 2,
  u16: 2,
  i32: 4,
  u32: 4,
  i64: 8,
  u64: 8,
  f32: 4,
  f64: 8,
  ptr: 8,
};

/**
 * A record passed by value as the driver declares it, a C struct the SysV x86-64 ABI passes as it
 * passes the record (its body), or why there is none. Over 16 bytes, a copy on the stack: its bytes,
 * aligned alike. Up to 16, each eightbyte in a register of its class: SSE when it holds only
 * floats, INTEGER otherwise. One holding nothing (padding) or a scalar across eightbytes is not
 * declared: refused.
 */
function abiStruct(r: CRecordAbi): string | { refused: string } {
  const scalars = r.scalars ?? [];
  if (r.size > 16) return `unsigned char b[${r.size}] __attribute__((aligned(${r.align})));`;
  // (A C++ class of no data, a tag, takes no register: a struct of nothing, as GNU C has it.)
  if (scalars.length === 0) return "";
  const members: string[] = [];
  for (let e = 0; e * 8 < r.size; e++) {
    const rest = Math.min(8, r.size - e * 8);
    const inIt = scalars.filter((x) => x.offset >= e * 8 && x.offset < e * 8 + 8);
    if (inIt.length === 0) return { refused: "a record with an eightbyte of padding" };
    for (const x of inIt) {
      const n = SCALAR_BYTES[x.kind] ?? 8;
      if (x.offset % n !== 0 || x.offset + n > e * 8 + rest)
        return { refused: "a record with a scalar across eightbytes" };
    }
    const sse = inIt.every((x) => x.kind === "f32" || x.kind === "f64");
    if (sse && rest !== 8 && rest !== 4)
      return { refused: "a record of a partial float eightbyte" };
    members.push(
      sse
        ? `${rest === 8 ? "double" : "float"} e${e};`
        : rest === 8
          ? `uint64_t e${e};`
          : `unsigned char e${e}[${rest}];`,
    );
  }
  return members.join(" ");
}

/** Why a record parameter gets no vectors, or undefined when it does. */
function recordRefusal(r: CRecordAbi | undefined): string | undefined {
  if (r === undefined) return "a parameter of kind rec (no layout)";
  if (r.scalars === undefined)
    return "a record with a union that can hold a pointer or a bool, or a bit-field not of an integer";
  if (!r.byValue) return undefined;
  const body = abiStruct(r);
  return typeof body === "string" ? undefined : body.refused;
}

/** A 64-bit mix of a record's seed and a scalar's offset (splitmix64's finalizer). */
function mix(seed: bigint, k: number): bigint {
  const m = 0xffffffffffffffffn;
  let x = (seed + BigInt(k + 1) * 0x9e3779b97f4a7c15n) & m;
  x = ((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n) & m;
  x = ((x ^ (x >> 27n)) * 0x94d049bb133111ebn) & m;
  return x ^ (x >> 31n);
}

/**
 * A record argument made from its seed: its bytes are its buffer's (`fill(seed)`), then each pointer
 * in it is a buffer of its own (by its seed, in order), each bool 0 or 1, and each integer, when the
 * call's are kept small, from 0 to 256. A float keeps its random bytes.
 */
function recordInput(
  r: CRecordAbi,
  seed: bigint,
  small: boolean,
): {
  readonly pointers: readonly { readonly offset: number; readonly seed: bigint }[];
  readonly ints: readonly {
    readonly offset: number;
    readonly bytes: number;
    readonly value: bigint;
  }[];
} {
  const pointers: { offset: number; seed: bigint }[] = [];
  const ints: { offset: number; bytes: number; value: bigint }[] = [];
  for (const x of r.scalars ?? []) {
    const h = mix(seed, x.offset);
    if (x.kind === "ptr") pointers.push({ offset: x.offset, seed: h });
    else if (x.kind === "bool") ints.push({ offset: x.offset, bytes: 1, value: h & 1n });
    else if (small && x.kind !== "f32" && x.kind !== "f64") {
      const bytes = SCALAR_BYTES[x.kind] as number;
      const edges = [0n, 1n, 2n, 10n];
      const v =
        h % 3n === 0n
          ? (edges[Number((h >> 8n) % 4n)] as bigint)
          : (h >> 8n) % (bytes > 1 ? 257n : 128n);
      ints.push({ offset: x.offset, bytes, value: v });
    }
  }
  return { pointers, ints };
}

/** Why a function gets no vectors, or undefined when it does. */
export function vectorable(name: string, signature: CSignature | undefined): string | undefined {
  if (signature === undefined) return "no signature (a function written, not raised)";
  if (signature.bodyOnly === true)
    return "a destructor's body alone (its members' and bases' destructions are its caller's)";
  // (A stream's bytes are its C library's own: the original's library and the model's read a
  // buffer of random ones each its own way.)
  if (/\bFILE \*/.test(signature.spelled))
    return "a stream (FILE *), whose bytes are its C library's own";
  const s = asCalled(signature);
  for (let j = 0; j < s.params.length; j++) {
    const p = s.params[j] as string;
    if (p === "rec") {
      const why = recordRefusal(recordOf(s, j));
      if (why !== undefined) return why;
    } else if (SCALAR[p] === undefined && p !== "ptr") return `a parameter of kind ${p}`;
  }
  if (slotCount(s) > 8) return "more than 8 buffers (pointer parameters and records' pointers)";
  if (s.ret === "rec") {
    const r = s.result;
    if (r === undefined) return "a result of kind rec (C's, or no layout)";
    if (r.scalars === undefined)
      return "a result record with a union that can hold a pointer or a bool, or a bit-field not of an integer";
    if (r.scalars.length > 64) return "a result record of more than 64 scalars";
    if (r.byValue && r.size <= 16) {
      const body = abiStruct(r);
      if (typeof body !== "string") return body.refused;
    }
  } else if (s.ret !== "void" && s.ret !== "ptr" && SCALAR[s.ret] === undefined)
    return `a result of kind ${s.ret}`;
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
function valuesOf(kind: string, count: number, next: () => bigint, small = false): bigint[] {
  if (kind === "ptr") return Array.from({ length: count }, () => next());
  const k = SCALAR[kind] as (typeof SCALAR)[string];
  // (Beside a buffer, an integer is a length or an index: from 0 to 256, inside the buffer for an
  // element of up to 16 bytes.)
  if (small && k.float !== true && kind !== "bool")
    return [
      0n,
      1n,
      2n,
      10n,
      255n,
      ...(k.bits > 8 ? [256n] : []),
      ...Array.from({ length: count }, () => next() % (k.bits > 8 ? 257n : 128n)),
    ];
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

/** A pointer parameter `j` into parameter `from`'s buffer, `off` bytes in. */
interface Range {
  readonly j: number;
  readonly from: number;
  readonly off: number;
}

/**
 * How many elements a range's end is past its start: one, a few, many; within the first half of
 * the buffer, so a call that reads as many from the end as from the start stays in it. Not none:
 * two pointers alike are an empty range only where they are one (`first`, `last`); elsewhere
 * (`_Construct(p, std::move(*p))`, a destination and a source) an object built over itself.
 */
const RANGE = [1, 2, 3, 4, 7, 8, 16, 31, 64, 100, 128, 255, 256] as const;

/** A raw value as the text a vector records: an integer in decimal, a float's bits in hex. */
function text(kind: string, raw: bigint): string {
  if (kind === "ptr") return `buffer 0x${raw.toString(16)}`;
  if (kind === "rec") return `record 0x${raw.toString(16)}`;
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
    /** The C library the atoms are linked with (`linkRaised`'s), for what the unit calls. */
    readonly library?: CLibrary;
  } = {},
): { vectors: FunctionVectors[]; skipped: { name: string; reason: string }[] } {
  const count = options.count ?? 24;
  const only = new Set(options.only ?? result.roots);
  const skipped: { name: string; reason: string }[] = [];
  // (`objects`: the calls from that one on are on an object its class's default constructor made,
  // `maker` its symbol natively.)
  const chosen: {
    name: string;
    signature: CSignature;
    calls: bigint[][];
    /** For each call, the parameter whose pointer is into an earlier one's buffer (a range). */
    ranges: (Range | undefined)[];
    objects?: number;
    maker?: string;
  }[] = [];
  let seed = options.seed ?? 1652;
  const work = mkdtempSync(join(tmpdir(), "yakcc-evidence-"));
  try {
    const objects = buildOriginal(
      original,
      work,
      result.functions.map((f) => f.name),
    );
    // (What another object can call: the symbols the original defines globally.)
    const exported = new Set<string>();
    for (const o of objects)
      for (const line of execFileSync("nm", ["--defined-only", o], { encoding: "utf8" }).split(
        "\n",
      )) {
        const m = /^\S*\s+([TWV])\s+(\S+)$/.exec(line);
        if (m !== null) exported.add(m[2] as string);
      }
    // A file's static function, called through a global name its object is given for it.
    const statics =
      original.kind === "c"
        ? globalizeStatics(
            original.files,
            objects,
            result.functions.filter((f) => only.has(f.name)).map((f) => f.name),
          )
        : new Map<string, string>();
    // A C++ complete-object constructor or destructor (`C1`, `D1`) clang emits as the base-object
    // one (`C2`, `D2`) when the two are the same, a class with no virtual base: called by that.
    // One libstdc++ instantiates (`extern template`, std::string's) is the shared library's.
    const library = original.kind === "c" ? cxxLibrarySymbols(original.files) : new Set<string>();
    // (And each method's class's default constructor, which makes its objects.)
    const makers = new Set(
      result.functions.flatMap((f) =>
        only.has(f.name) && f.signature?.made !== undefined ? [f.signature.made] : [],
      ),
    );
    for (const f of result.functions) {
      if (!(only.has(f.name) || makers.has(f.name)) || exported.has(f.name) || statics.has(f.name))
        continue;
      if (library.has(f.name)) {
        statics.set(f.name, f.name);
        continue;
      }
      // (A C++ class's static member function, raised under its unit's name as a file's static
      // is (`char_traits<char>::length`, `name__unit`): of external linkage, its symbol is its
      // mangled name. A function of internal linkage mangles otherwise, `_ZL..`.)
      const member = /^(_Z.+)__\w+$/.exec(f.name)?.[1];
      if (member !== undefined && exported.has(member)) {
        statics.set(f.name, member);
        continue;
      }
      for (const m of f.name.matchAll(/[CD]1(?=[EI])/g)) {
        const base = `${f.name.slice(0, m.index)}${(m[0] as string)[0]}2${f.name.slice(m.index + 2)}`;
        if (exported.has(base)) {
          statics.set(f.name, base);
          break;
        }
      }
    }
    // (A function that reaches one nothing here defines has vectors all the same: a call that
    // gets there is outside the model, checkVectors's CUnlinked, and the rest are its vectors.)
    const outside = unresolved(result, options.library);
    for (const f of result.functions) {
      if (!only.has(f.name)) continue;
      const why =
        vectorable(f.name, f.signature) ??
        (exported.has(f.name) || statics.has(f.name)
          ? undefined
          : "internal linkage, and not defined in its file's object");
      if (why !== undefined) {
        skipped.push({ name: f.name, reason: why });
        continue;
      }
      const s = asCalled(f.signature as CSignature);
      const next = generator(seed++);
      const small = smallOf(s);
      const columns = s.params.map((p) => valuesOf(p === "rec" ? "ptr" : p, count, next, small));
      const n = Math.max(1, ...columns.map((c) => c.length));
      // (Each column's edges in turn against the others' samples: every edge value is used.)
      const plain = Array.from({ length: n }, (_, i) =>
        columns.map((c) => c[i % c.length] as bigint),
      );
      // (Two pointers one after the other, `first` and `last` of a range: calls again with the
      // second into the first's buffer, at each of RANGE's offsets. Apart, each its own buffer, a
      // loop from one to the other runs off the first's.)
      const ranges: (Range | undefined)[] = plain.map(() => undefined);
      const calls = [...plain];
      for (let j = 1; j < s.params.length; j++) {
        if (s.params[j] !== "ptr" || s.params[j - 1] !== "ptr") continue;
        // (Not from a method's object: `this` and an argument, a move's source, are two objects,
        // and the one in the other is no call a program makes.)
        if (j - 1 === 0 && f.signature?.method === true) continue;
        // (Of one size of element, each a whole number of them in: not two objects overlapping.)
        const size = s.pointees?.[j];
        if (size === undefined || s.pointees?.[j - 1] !== size) continue;
        for (const [k, n] of RANGE.entries()) {
          if (n * size > BUFFER / 2) break;
          calls.push(plain[k % plain.length] as bigint[]);
          ranges.push({ j, from: j - 1, off: n * size });
        }
      }
      // A method whose class has a default constructor the unit raised, natively callable, and
      // calling nothing outside: its calls again, each on an object that constructor made from
      // the buffer's bytes (as a program has them), not only on random bytes.
      const made = s.made;
      const maker =
        made !== undefined &&
        s.params[0] === "ptr" &&
        result.functions.some((g) => g.name === made) &&
        outside.get(made) === undefined &&
        (exported.has(made) || statics.has(made))
          ? (statics.get(made) ?? made)
          : undefined;
      chosen.push({
        name: f.name,
        signature: s,
        calls: maker === undefined ? calls : [...calls, ...calls],
        ranges: maker === undefined ? ranges : [...ranges, ...ranges],
        ...(maker !== undefined ? { objects: calls.length, maker } : {}),
      });
    }
    if (chosen.length === 0) return { vectors: [], skipped };
    const lit = (kind: string, raw: bigint, buffer: number): string => {
      if (kind === "ptr") return `__ykdrv_buf(${buffer}, 0x${raw.toString(16)}ULL)`;
      const k = SCALAR[kind] as (typeof SCALAR)[string];
      if (kind === "f64") return `__ykdrv_bits_f64(0x${raw.toString(16)}ULL)`;
      if (kind === "f32") return `__ykdrv_bits_f32(0x${raw.toString(16)}U)`;
      return k.signed
        ? `(${k.c})(int64_t)0x${BigInt.asUintN(64, BigInt.asIntN(k.bits, raw)).toString(16)}ULL`
        : `(${k.c})0x${raw.toString(16)}ULL`;
    };
    const print = (kind: string, e: string, buffers: number): string => {
      if (kind === "void") return `${e}; __ykdrv_put_void()`;
      if (kind === "ptr") return `__ykdrv_put_ptr(${e}, ${buffers})`;
      if (kind === "f64") return `__ykdrv_put_f64(${e})`;
      if (kind === "f32") return `__ykdrv_put_f32(${e})`;
      return (SCALAR[kind] as (typeof SCALAR)[string]).signed
        ? `__ykdrv_put_i(${e})`
        : `__ykdrv_put_u(${e})`;
    };
    // (The driver's own names are the implementation's, `__ykdrv_`: a function of the original's
    // is declared by its symbol, and one named as a helper of the driver would be that helper.)
    const driver = `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/prctl.h>
#endif
/* The byte the stack below main is filled with before each call (the run's argument), from main,
   so the frame the call is made in is: the driver runs twice with two, and glibc's
   MALLOC_PERTURB_ with two, so a call that reads memory nothing wrote (a temporary's padding,
   copied) gives two results, and is not a vector. */
static int __ykdrv_pattern;
/* The driver's own output, apart from the process's: a function that writes to standard output
   (the native runtime's print) or reads standard input does so on /dev/null, and its text is not
   taken for a result. */
static FILE *__ykdrv_out;
#define printf(...) fprintf(__ykdrv_out, __VA_ARGS__)
#define putchar(c) fputc((c), __ykdrv_out)
static void __attribute__((noinline)) __ykdrv_poison(void) {
  volatile unsigned char p[1 << 16];
  memset((void *)p, __ykdrv_pattern, sizeof p);
}
/* The call's allocations (its child's), each ending against an inaccessible page in the heap: a
   call that writes or reads past what it allocated (a lambda's length from a buffer's random
   bytes, past a string's) crashes, as one past its buffers does, and is not a vector, where
   glibc's heap would let it give a result the atom, which traps, need not share. Filled as
   glibc's MALLOC_PERTURB_ fills them; never reused. Before the call (the driver's own), glibc's. */
extern void *__libc_malloc(size_t), *__libc_calloc(size_t, size_t), *__libc_realloc(void *, size_t),
    *__libc_memalign(size_t, size_t);
extern void __libc_free(void *);
static int __ykdrv_fenced;
static uintptr_t __ykdrv_lo, __ykdrv_hi;
static void *__ykdrv_alloc(size_t n, size_t align) {
  if (align < 16) align = 16;
  size_t page = 4096, size = (n + 15) & ~(size_t)15;
  if (size == 0) size = 16;
  uintptr_t cur = (uintptr_t)sbrk(0);
  uintptr_t start = (cur + page - 1) & ~(uintptr_t)(page - 1);
  size_t body = (16 + size + align + page - 1) & ~(size_t)(page - 1);
  if (size > ((size_t)1 << 32) || sbrk((intptr_t)(start - cur + body + page)) == (void *)-1) return 0;
  uintptr_t end = start + body;
  if (mprotect((void *)end, page, PROT_NONE) != 0) _exit(3);
  uintptr_t q = (end - size) & ~(uintptr_t)(align - 1);
  ((size_t *)q)[-1] = n;
  if (__ykdrv_lo == 0) __ykdrv_lo = start;
  __ykdrv_hi = end + page;
  memset((void *)q, __ykdrv_pattern ^ 0xff, size);
  return (void *)q;
}
static int __ykdrv_ours(void *p) {
  return (uintptr_t)p >= __ykdrv_lo && (uintptr_t)p < __ykdrv_hi;
}
void *malloc(size_t n) { return __ykdrv_fenced ? __ykdrv_alloc(n, 16) : __libc_malloc(n); }
void free(void *p) {
  if (p == 0) return;
  if (__ykdrv_ours(p)) memset(p, __ykdrv_pattern, ((size_t *)p)[-1]);
  else __libc_free(p);
}
void *calloc(size_t k, size_t n) {
  if (!__ykdrv_fenced) return __libc_calloc(k, n);
  if (n != 0 && k > (size_t)-1 / n) return 0;
  void *p = __ykdrv_alloc(k * n, 16);
  if (p != 0) memset(p, 0, k * n);
  return p;
}
void *realloc(void *p, size_t n) {
  if (!__ykdrv_fenced) return __libc_realloc(p, n);
  void *q = __ykdrv_alloc(n, 16);
  if (p != 0 && q != 0) {
    size_t old = __ykdrv_ours(p) ? ((size_t *)p)[-1] : n;
    memcpy(q, p, old < n ? old : n);
    free(p);
  }
  return q;
}
void *memalign(size_t a, size_t n) { return __ykdrv_fenced ? __ykdrv_alloc(n, a) : __libc_memalign(a, n); }
void *aligned_alloc(size_t a, size_t n) { return memalign(a, n); }
int posix_memalign(void **out, size_t a, size_t n) {
  void *p = memalign(a, n);
  if (p == 0) return 12;
  *out = p;
  return 0;
}
/* A child that crashes leaves no core dump (#1896): a crash is an answer here, "!", and a system
   crash handler (apport, systemd-coredump) capturing a child that touched gigabytes holds that
   memory until it is done, which starved the nightly's runner. Not dumpable stops the kernel
   dumping at all, a dump to a pipe included; the limit is for systems without prctl. */
static void __ykdrv_nocore(void) {
  struct rlimit none = { 0, 0 };
  setrlimit(RLIMIT_CORE, &none);
#ifdef __linux__
  prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
#endif
}
/* Each call in a child of its own with an alarm: one that does not return (a loop outside the
   function's domain), crashes or ends the process itself (the function calls exit: the child's
   own end is status 77) prints "!" and is not a vector. */
static int __ykdrv_call(void) {
  fflush(__ykdrv_out);
  pid_t pid = fork();
  if (pid == 0) { __ykdrv_nocore(); alarm(1); __ykdrv_fenced = 1; return 1; }
  int st = 0;
  waitpid(pid, &st, 0);
  if (!WIFEXITED(st) || WEXITSTATUS(st) != 77) { printf("!\\n"); fflush(__ykdrv_out); }
  return 0;
}
#define YK_BUF ${BUFFER}
/* Each buffer mapped on its own, between inaccessible gaps: a call that reads or writes outside its
   buffers (undefined behaviour, an index read from a buffer's random bytes) crashes, rather than
   reaching another buffer or the driver's data and giving a result the atom need not share. The
   second run maps them in the reverse order: a result that depends on where two buffers are
   (std::distance of two pointers into different ones) differs, and is not a vector. */
#define YK_GAP (1 << 20)
static unsigned char *__ykdrv_b[8];
static void __ykdrv_map(void) {
  unsigned char *m = mmap(0, YK_GAP + 8 * (YK_BUF + YK_GAP), PROT_NONE,
                          MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  if (m == MAP_FAILED) _exit(3);
  for (int i = 0; i < 8; i++) {
    int slot = __ykdrv_pattern == 0xa5 ? 7 - i : i;
    __ykdrv_b[i] = m + YK_GAP + slot * (YK_BUF + YK_GAP);
    if (mprotect(__ykdrv_b[i], YK_BUF, PROT_READ | PROT_WRITE) != 0) _exit(3);
  }
}
static void *__ykdrv_buf(int i, uint64_t x) {
  x |= 1;
  for (int k = 0; k < YK_BUF; k++) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; __ykdrv_b[i][k] = (unsigned char)x; }
  __ykdrv_b[i][YK_BUF - 1] = 0;
  return __ykdrv_b[i];
}
/* Which buffer an address is in (or just past), its offset in *d; -1 if none. In one first. */
static int __ykdrv_in(uint64_t p, int n, uint64_t *d) {
  for (int past = 0; past < 2; past++)
    for (int i = 0; i < n; i++) {
      uint64_t b = (uint64_t)(uintptr_t)__ykdrv_b[i];
      if (p >= b && (past ? p - b == YK_BUF : p - b < YK_BUF)) { *d = p - b; return i; }
    }
  return -1;
}
static void __ykdrv_put_ptr(void *p, int n) {
  if (p == 0) { printf("null"); return; }
  uint64_t d;
  int i = __ykdrv_in((uint64_t)(uintptr_t)p, n, &d);
  if (i >= 0) printf("b%d+%llu", i, (unsigned long long)d);
  else printf("other");
}
static unsigned char __ykdrv_c[YK_BUF];
/* The program's image (its code and data), as the linker bounds it; its heap, from there to the
   break (glibc's allocations below its mmap threshold). */
extern char __executable_start[], _end[];
static void __ykdrv_done(int n) {
  for (int i = 0; i < n; i++) {
    memcpy(__ykdrv_c, __ykdrv_b[i], YK_BUF);
    for (int k = 0; k + 8 <= YK_BUF; k += 8) {
      uint64_t w, d; memcpy(&w, __ykdrv_c + k, 8);
      int j = __ykdrv_in(w, n, &d);
      if (j >= 0) { w = (0x59b0ULL << 48) | ((uint64_t)j << 32) | d; memcpy(__ykdrv_c + k, &w, 8); }
      else if (w >= (uint64_t)(uintptr_t)__executable_start && w < (uint64_t)(uintptr_t)_end) {
        w = 0x59b1ULL << 48; memcpy(__ykdrv_c + k, &w, 8);
      } else if (w >= (uint64_t)(uintptr_t)_end && w < (uint64_t)(uintptr_t)sbrk(0)) {
        w = 0x59b2ULL << 48; memcpy(__ykdrv_c + k, &w, 8);
      }
    }
    uint64_t h = 0xcbf29ce484222325ULL;
    for (int k = 0; k < YK_BUF; k++) { h ^= __ykdrv_c[k]; h *= 0x100000001b3ULL; }
    printf(" %016llx", (unsigned long long)h);
  }
  printf("\\n");
  fflush(__ykdrv_out);
  _exit(77);
}
static void __ykdrv_put_void(void) { printf("void"); }
static inline __attribute__((always_inline)) double __ykdrv_bits_f64(uint64_t b) { double x; memcpy(&x, &b, 8); return x; }
static inline __attribute__((always_inline)) float __ykdrv_bits_f32(uint32_t b) { float x; memcpy(&x, &b, 4); return x; }
static void __ykdrv_put_i(int64_t v) { printf("%lld", (long long)v); }
static void __ykdrv_put_u(uint64_t v) { printf("%llu", (unsigned long long)v); }
static void __ykdrv_put_f64(double v) { uint64_t b; memcpy(&b, &v, 8); printf("0x%016llx", (unsigned long long)b); }
static void __ykdrv_put_f32(float v) { uint32_t b; memcpy(&b, &v, 4); printf("0x%08x", b); }
static void __ykdrv_set(int i, int off, int n, uint64_t v) { memcpy(__ykdrv_b[i] + off, &v, n); }
static void __ykdrv_setp(int i, int off, void *p) { memcpy(__ykdrv_b[i] + off, &p, 8); }
/* A record returned: its bytes, each scalar read from them by its offset and size. */
static unsigned char __ykdrv_r[1 << 16] __attribute__((aligned(64)));
static uint64_t __ykdrv_ld(int off, int n) { uint64_t v = 0; memcpy(&v, __ykdrv_r + off, n); return v; }
${chosen
  .map((c, i) => {
    // (A record passed by value as a struct the ABI passes alike; one passed by reference, as
    // the address of its copy.)
    const params = c.signature.params.map((p, j) => {
      const r = recordOf(c.signature, j);
      if (p !== "rec" || r === undefined) return cType(p);
      return r.byValue ? `struct __ykdrv_r${i}_${j}` : "void *";
    });
    const structs = c.signature.params.flatMap((p, j) => {
      const r = recordOf(c.signature, j);
      if (p !== "rec" || r === undefined || !r.byValue) return [];
      return [`struct __ykdrv_r${i}_${j} { ${abiStruct(r) as string} };`];
    });
    // (A record returned by value as a struct the ABI returns alike; one returned by reference,
    // made in the slot the caller passes first.)
    const q = c.signature.ret === "rec" ? c.signature.result : undefined;
    let ret = cType(c.signature.ret === "rec" ? "void" : c.signature.ret);
    if (q?.byValue) {
      structs.push(`struct __ykdrv_q${i} { ${abiStruct(q) as string} };`);
      ret = `struct __ykdrv_q${i}`;
    } else if (q !== undefined) params.unshift("void *");
    return [
      ...structs,
      `${ret} __ykdrv_fn${i}(${params.join(", ") || "void"}) __asm__(${JSON.stringify(statics.get(c.name) ?? c.name)});`,
      ...(c.maker !== undefined
        ? [`void __ykdrv_mk${i}(void *) __asm__(${JSON.stringify(c.maker)});`]
        : []),
    ].join("\n");
  })
  .join("\n")}
int main(int argc, char **argv) {
  __ykdrv_pattern = argc > 1 ? (int)strtol(argv[1], 0, 0) : 0;
  __ykdrv_out = fdopen(dup(1), "w");
  if (__ykdrv_out == 0 || freopen("/dev/null", "w", stdout) == 0 || freopen("/dev/null", "r", stdin) == 0) return 3;
  __ykdrv_map();
${chosen
  .flatMap((c, i) =>
    c.calls.map((args, n) => {
      const s = c.signature;
      const object = c.objects !== undefined && n >= c.objects;
      const buffers = slotCount(s);
      const small = smallOf(s);
      const range = c.ranges[n];
      // (Each pointer parameter's buffer, by parameter.)
      const slotOf: number[] = [];
      let b = 0;
      const made: string[] = [];
      const q = s.ret === "rec" ? s.result : undefined;
      const call = `__ykdrv_fn${i}(${[
        q !== undefined && !q.byValue ? "(void *)__ykdrv_r" : undefined,
        ...args.map((a, j) => {
          const kind = s.params[j] as string;
          // (Each bool of what it points to, 0 or 1: its byte's low bit.)
          const bools = (s.bools?.[j] ?? []).map((o) => `__ykdrv_b[${b}][${o}] &= 1;`).join(" ");
          if (object && j === 0) {
            // (Its object: the buffer, then its class's default constructor on it.)
            slotOf[j] = b;
            made.push(
              `__ykdrv_buf(${b}, 0x${a.toString(16)}ULL); ${bools} __ykdrv_mk${i}(__ykdrv_b[${b}]);`,
            );
            return `(void *)__ykdrv_b[${b++}]`;
          }
          if (kind === "ptr") {
            // (Made before the call, as every argument is: the stack the call is made on is
            // filled last, __ykdrv_poison, and a helper called after would write over it.)
            made.push(`__ykdrv_buf(${b}, 0x${a.toString(16)}ULL); ${bools}`);
            slotOf[j] = b++;
            // (Its buffer made all the same, so the buffers are numbered as without the range.)
            if (range?.j === j)
              return `(void *)(__ykdrv_b[${slotOf[range.from] as number}] + ${range.off})`;
            return `(void *)__ykdrv_b[${slotOf[j]}]`;
          }
          if (kind !== "rec") return lit(kind, a, -1);
          // (A record: its bytes in a buffer, what it points to in the buffers after it.)
          const r = recordOf(s, j) as CRecordAbi;
          const at = b++;
          const input = recordInput(r, a, small);
          made.push(`__ykdrv_buf(${at}, 0x${a.toString(16)}ULL);`);
          for (const p of input.pointers)
            made.push(
              `__ykdrv_setp(${at}, ${p.offset}, __ykdrv_buf(${b++}, 0x${p.seed.toString(16)}ULL));`,
            );
          for (const x of input.ints)
            made.push(`__ykdrv_set(${at}, ${x.offset}, ${x.bytes}, 0x${x.value.toString(16)}ULL);`);
          return r.byValue
            ? `*(struct __ykdrv_r${i}_${j} *)__ykdrv_b[${at}]`
            : `(void *)__ykdrv_b[${at}]`;
        }),
      ]
        .filter((x) => x !== undefined)
        .join(", ")})`;
      if (q !== undefined) {
        // (Its scalars, as `{a,b,…}`: a register's bytes past a record's are not its.)
        const get = q.byValue
          ? `struct __ykdrv_q${i} __ykdrv_v = ${call}; memcpy(__ykdrv_r, &__ykdrv_v, ${q.size});`
          : `${call};`;
        const parts = (q.scalars ?? []).map((x, k) => {
          const n = SCALAR_BYTES[x.kind] as number;
          const sep = k === 0 ? "" : `putchar(','); `;
          if (x.kind === "ptr")
            return `${sep}__ykdrv_put_ptr((void *)(uintptr_t)__ykdrv_ld(${x.offset}, 8), ${buffers});`;
          if (x.kind === "f64")
            return `${sep}printf("0x%016llx", (unsigned long long)__ykdrv_ld(${x.offset}, 8));`;
          if (x.kind === "f32")
            return `${sep}printf("0x%08x", (unsigned)__ykdrv_ld(${x.offset}, 4));`;
          const k2 = SCALAR[x.kind] as (typeof SCALAR)[string];
          return k2.signed
            ? `${sep}__ykdrv_put_i((int64_t)(${k2.c})__ykdrv_ld(${x.offset}, ${n}));`
            : `${sep}__ykdrv_put_u(__ykdrv_ld(${x.offset}, ${n}));`;
        });
        return `  if (__ykdrv_call()) { ${made.join(" ")} __ykdrv_poison(); ${get} putchar('{'); ${parts.join(" ")} putchar('}'); __ykdrv_done(${buffers}); }`;
      }
      return `  if (__ykdrv_call()) { ${made.join(" ")} __ykdrv_poison(); ${print(s.ret, call, buffers)}; __ykdrv_done(${buffers}); }`;
    }),
  )
  .join("\n")}
  return 0;
}
`;
    const main = join(work, "driver.c");
    writeFileSync(main, driver);
    const exe = join(work, "original");
    const link = (more: readonly string[]): void => {
      execFileSync(
        "clang++",
        [
          "-x",
          "c",
          main,
          ...more,
          "-x",
          "none",
          ...objects,
          "-Wl,--gc-sections",
          "-o",
          exe,
          "-lm",
          "-lpthread",
          "-ldl",
        ],
        {
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
    };
    try {
      link([]);
    } catch (err) {
      // A function the unit calls that no object or library here defines (one its program
      // provides: the native runtime's `yk_leaf_free`, a leaf the lowering writes): a body that
      // traps, so a call that reaches it crashes and is not a vector, and the rest have theirs.
      // Only names the raised functions link to; anything else undefined fails as before.
      const text = String((err as { stderr?: unknown }).stderr ?? "");
      const external = new Set(result.externals);
      const missing = [
        ...new Set([...text.matchAll(/undefined reference to `([^']+)'/g)].map((m) => m[1] ?? "")),
      ];
      if (missing.length === 0 || !missing.every((n) => external.has(n))) throw err;
      const stubs = join(work, "undefined.c");
      writeFileSync(
        stubs,
        missing
          .map(
            (n, i) =>
              `void __ykdrv_undefined_${i}(void) __asm__(${JSON.stringify(n)});\nvoid __ykdrv_undefined_${i}(void) { __builtin_trap(); }`,
          )
          .join("\n"),
      );
      link([stubs]);
    }
    // (What a crashing call writes to stderr, glibc's "free(): invalid pointer", is not shown: the
    // driver records the crash, "!", and the vector is not one.)
    // (In its own directory, removed after: a function the driver calls can make files, as
    // SQLite's open given a generated name does through its table of system calls, #2130.)
    const run = (pattern: number): string[] =>
      execFileSync(exe, [String(pattern)], {
        cwd: work,
        encoding: "utf8",
        maxBuffer: 1 << 28,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, MALLOC_PERTURB_: String(pattern) },
      }).split("\n");
    // (Twice, over memory filled with two bytes, its buffers in two orders: a result that differs
    // read what nothing wrote, or depends on where its buffers are.)
    const first = run(0x5a);
    const second = run(0xa5);
    const lines = first.map((l, i) => (l.trim() === (second[i] ?? "").trim() ? l : "!"));
    let at = 0;
    const vectors = chosen.map((c) => {
      const out: Vector[] = [];
      let unreturned = 0;
      for (const [n, args] of c.calls.entries()) {
        const line = (lines[at++] as string).trim();
        const object = c.objects !== undefined && n >= c.objects;
        if (line === "!") unreturned++;
        else
          out.push({
            args: args.map((a, j) => {
              if (object && j === 0) return `object 0x${a.toString(16)}`;
              const r = c.ranges[n];
              const t = text(c.signature.params[j] as string, a);
              return r?.j === j ? `${t} in ${r.from}+${r.off}` : t;
            }),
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

/** The leaves' names: what an atom may call that no atom defines. */
function leafNames(): Set<string> {
  const memory = createCMemory();
  return new Set([
    ...Object.keys(C_LEAVES_JS),
    ...Object.keys(memory.leaves),
    ...Object.keys(createCSystem(memory).leaves),
  ]);
}

/** For each function, an external its closure reaches that is no leaf (one, by name). */
function unresolved(result: RaiseResult, library?: CLibrary): Map<string, string> {
  const leaves = leafNames();
  const links = new Map(result.functions.map((f) => [f.name, f.links]));
  const out = new Map<string, string>();
  for (const f of result.functions) {
    const seen = new Set<string>([f.name]);
    const todo = [f.name];
    while (todo.length > 0 && !out.has(f.name)) {
      for (const l of links.get(todo.pop() as string) ?? []) {
        if (seen.has(l)) continue;
        seen.add(l);
        if (links.has(l)) todo.push(l);
        // (The library's own atoms: an external named `toString` is none of them, #1667.)
        else if (
          !leaves.has(l) &&
          !result.statics.has(l) &&
          (library === undefined || !Object.hasOwn(library.atoms, l))
        ) {
          out.set(f.name, l);
          break;
        }
      }
    }
  }
  return out;
}

/** A kind as the driver declares it. */
function cType(kind: string): string {
  if (kind === "void") return "void";
  if (kind === "ptr") return "void *";
  return (SCALAR[kind] as (typeof SCALAR)[string]).c;
}

function buildOriginal(
  original: NativeOriginal,
  work: string,
  wanted: readonly string[] = [],
): string[] {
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
  if (original.kind === "rust") {
    // (A static library of it, as cargo's staticlib is: the crate type the only difference.)
    const lib = join(work, "librust.a");
    const args = RUSTC_FILE_ARGS.map((a) => (a === "lib" ? "staticlib" : a));
    execFileSync("rustc", [...args, "-o", lib, original.file], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return [lib];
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
  // A bool loaded from a byte other than 0 or 1 (a buffer's random bytes read as an object's
  // flag) is undefined: the original traps on it, so the call is unreturned and no vector, rather
  // than one whose result is whichever bit clang happens to test. So does an index past an array
  // of known size (an enum's random bytes indexing a table), and `__builtin_clz(0)`.
  return original.files.map((f, i) => {
    const args = typeof original.args === "function" ? original.args(f) : (original.args ?? []);
    const cxx = /\.(cc|cpp|cxx|C)$/.test(f);
    const o = join(work, `o${i}.o`);
    const compile = (
      src: string,
      more: readonly string[],
      noinline: readonly string[] = [],
    ): void => {
      // (The keep unit's functions that are forced inline, a C++20 allocator's constructor: through
      // LLVM IR, each made `noinline`, so a call keeps its body. The code is the same.)
      if (noinline.length > 0) {
        const ll = join(work, `k${i}.ll`);
        execFileSync(
          "clang++",
          [
            ...args,
            ...more,
            "-O0",
            "-Xclang",
            "-femit-all-decls",
            "-fsanitize=bool,array-bounds,builtin,float-cast-overflow",
            "-fsanitize-trap=bool,array-bounds,builtin,float-cast-overflow",
            // (Before the always-inliner, which clang runs even for IR at -O0.)
            "-Xclang",
            "-disable-llvm-passes",
            "-S",
            "-emit-llvm",
            src,
            "-o",
            ll,
          ],
          { stdio: ["ignore", "ignore", "pipe"] },
        );
        writeFileSync(ll, notInlined(readFileSync(ll, "utf8"), noinline));
        execFileSync(
          "clang++",
          ["-O0", "-ffunction-sections", "-fdata-sections", "-Wno-everything", "-c", ll, "-o", o],
          { stdio: ["ignore", "ignore", "pipe"] },
        );
        return;
      }
      execFileSync(
        cxx ? "clang++" : "clang",
        [
          ...args,
          ...more,
          "-O0",
          // (Every function the unit defines, an inline one nothing in it calls too, as raise() raises
          // it: each in a section of its own, and what the driver does not reach is dropped at link,
          // with what it calls.)
          "-Xclang",
          "-femit-all-decls",
          "-ffunction-sections",
          "-fsanitize=bool,array-bounds,builtin,float-cast-overflow",
          "-fsanitize-trap=bool,array-bounds,builtin,float-cast-overflow",
          "-c",
          src,
          "-o",
          o,
        ],
        {
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
    };
    // (A function the source forces inline, `__attribute__((always_inline))`, has no body of its
    // own in the object even so, and the driver none to call: ada's `ada_really_inline` helpers.
    // Inlining is not what a function computes, so the attribute spelled so is made `used`, which
    // keeps its body. (Not `__always_inline__`, libstdc++'s spelling: its string members would be
    // kept here as weak bodies that take over the shared library's at link.) A source that does
    // not compile so, `always_inline` a name of its own, is compiled as written.)
    let more: readonly string[] = ["-Dalways_inline=used"];
    try {
      compile(f, more);
    } catch {
      more = [];
      compile(f, more);
    }
    // (Each keeping variable in a section of its own: one the driver does not reach is dropped at
    // link, with the bodies it holds, as an unreached function is.)
    if (cxx)
      keepUnemitted(
        f,
        o,
        i,
        work,
        wanted,
        (src, noinline) =>
          compile(src, src === f ? more : [...more, "-fdata-sections"], src === f ? [] : noinline),
        [...args, ...more],
      );
    return o;
  });
}

/**
 * C++ functions a unit defines that clang emits no body for even so: a trivial member
 * (`optional<T>::operator=`), a template instance only constant evaluation used (`std::size` of a
 * table), one of libstdc++'s that it forces inline. Each is given one: the unit is compiled again,
 * included by a unit that takes each one's address (spelled from its demangled symbol), which
 * defines it as any odr-use does. A line that does not compile (a name not spelled so, a private
 * member) is dropped. A constructor or destructor has no address: a function calls it on storage
 * it is given, and one forced inline (C++20's `std::allocator`'s) is made `noinline` in the unit's
 * LLVM IR, so the call keeps its body. The functions' code is the unit's own.
 */
function keepUnemitted(
  file: string,
  object: string,
  index: number,
  work: string,
  wanted: readonly string[],
  compile: (src: string, noinline: readonly string[]) => void,
  args: readonly string[],
): void {
  const defined = new Set<string>();
  for (const line of execFileSync("nm", ["--defined-only", object], { encoding: "utf8" }).split(
    "\n",
  )) {
    const m = /^\S*\s+[TWV]\s+(\S+)$/.exec(line);
    if (m !== null) defined.add(m[1] as string);
  }
  // (A static member function is raised as `name__unit`: its symbol is the name.)
  const missing = [
    ...new Set(
      wanted
        // (Or a name of its own with `__` in it: both, and what does not demangle is passed over.)
        .flatMap((n) => [n, /^(_Z.+)__\w+$/.exec(n)?.[1] ?? n])
        // (A constructor or destructor, a complete or base object's: by a call, below; not a
        // deleting destructor, nor an allocating constructor.)
        .filter((n) => /^_Z/.test(n) && !defined.has(n) && !/[CD][03-5](?:E|I)/.test(n)),
    ),
  ];
  if (missing.length === 0) return;
  let demangled: string[];
  try {
    demangled = execFileSync("c++filt", [], { input: missing.join("\n"), encoding: "utf8" }).split(
      "\n",
    );
  } catch {
    return;
  }
  // (Each line with the symbol it is for. Not one the shared library defines, nor a member of a
  // class it declares `extern template` (`basic_string<char>`, `allocator<char>`): a body kept of
  // one would be weak here, and taken over the library's at link, with what it calls inline only.)
  const library = libstdcxxExports();
  let kept = demangled.flatMap((d, k) => {
    const symbol = missing[k] as string;
    const cls = instanceOfMember(d);
    if (library.has(symbol) || (cls !== undefined && EXTERN_TEMPLATE.test(cls))) return [];
    return addressTaken(d, k).map((text) => ({ symbol, text }));
  });
  if (kept.length === 0) return;
  const src = join(work, `keep${index}.cc`);
  // (The lines before the first kept one, as written last.)
  let header = 0;
  const write = (): void => {
    const lines = [
      `#include ${JSON.stringify(file)}`,
      "#include <utility>",
      // (Placement `new`, for a constructor's line.)
      ...(kept.some((l) => l.text.includes("::new (p)")) ? ["#include <new>"] : []),
    ];
    header = lines.length;
    writeFileSync(src, [...lines, ...kept.map((l) => l.text), ""].join("\n"));
  };
  // (The lines that do not compile, by clang's errors at them: dropped, twice at most.)
  for (let round = 0; round < 3; round++) {
    write();
    let errors = "";
    try {
      execFileSync(
        "clang++",
        [...args, "-fsyntax-only", "-ferror-limit=0", "-Wno-everything", src],
        { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" },
      );
      break;
    } catch (e) {
      errors = String((e as { stderr?: string }).stderr ?? "");
    }
    const at = new Set(
      [...errors.matchAll(/^[^\n:]*keep\d+\.cc:(\d+):\d+: error/gm)].map(
        (m) => Number(m[1]) - 1 - header,
      ),
    );
    if (at.size === 0) return;
    kept = kept.filter((_, k) => !at.has(k));
    if (kept.length === 0) return;
  }
  // (A C++ function the keep unit leaves undefined that libstdc++ does not export, or one a body
  // it gives calls: a member of a class libstdc++ declares `extern template` and compiles inline
  // only, `allocator<char>::allocate`. Its line is dropped; one not a line's, the unit's own
  // object, as it was.)
  const undefinedIn = (): Set<string> =>
    new Set(
      execFileSync("nm", ["--undefined-only", "--format=just-symbols", object], {
        encoding: "utf8",
      })
        .split("\n")
        .filter((l) => l !== ""),
    );
  const before = undefinedIn();
  for (let round = 0; round < 3; round++) {
    write();
    try {
      // (A constructor or destructor by its complete-object and base-object symbols both: the
      // one may be an alias of the other.)
      compile(
        src,
        kept.flatMap((l) => [
          l.symbol,
          l.symbol.replace(/([CD])([12])(?=[EI])/, (_, c, n) => `${c}${n === "1" ? 2 : 1}`),
        ]),
      );
    } catch {
      break;
    }
    // (A C++ one the shared library exports links; a C one is the C library's.)
    const added = [...undefinedIn()].filter(
      (u) => !before.has(u) && /^_Z/.test(u) && !library.has(u),
    );
    if (added.length === 0) return;
    const drop = new Set(added);
    const left = kept.filter((l) => !drop.has(l.symbol));
    if (left.length === kept.length || left.length === 0) break;
    kept = left;
  }
  compile(file, []);
}

/**
 * LLVM IR with each named function's definition `noinline` where it was `alwaysinline`: its
 * attribute group copied without it.
 */
export function notInlined(ir: string, names: readonly string[]): string {
  const wanted = new Set(names);
  const groups = new Map<string, string>();
  for (const m of ir.matchAll(/^attributes #(\d+) = \{ (.*) \}$/gm))
    groups.set(m[1] as string, m[2] as string);
  let next = Math.max(-1, ...[...groups.keys()].map(Number)) + 1;
  const made = new Map<string, string>();
  const out = ir.replace(
    /^(define [^@\n]*@(?:"([^"]+)"|([\w.$]+))\(.*\) [^#\n]*#)(\d+)\b/gm,
    (line, head: string, quoted: string | undefined, bare: string | undefined, n: string) => {
      const name = quoted ?? bare ?? "";
      const attrs = groups.get(n);
      if (!wanted.has(name) || attrs === undefined || !/\balwaysinline\b/.test(attrs)) return line;
      let g = made.get(n);
      if (g === undefined) {
        g = String(next++);
        made.set(n, g);
      }
      return `${head}${g}`;
    },
  );
  const added = [...made].map(
    ([n, g]) =>
      `attributes #${g} = { ${(groups.get(n) as string).replace(/\balwaysinline\b/, "noinline")} }`,
  );
  return added.length === 0 ? out : `${out}\n${added.join("\n")}\n`;
}

/** The class templates libstdc++ declares `extern template` for `char` and `wchar_t`. */
const EXTERN_TEMPLATE =
  /^std::(?:__cxx11::)?(?:basic_string|basic_[io]?stringstream|basic_stringbuf)<(?:char|wchar_t)\b|^std::allocator<(?:char|wchar_t)>$/;

/**
 * Lines that take a function's address, spelled from its demangled symbol: as a free function
 * (or a static member) and, for a member, as a member function; one of the two compiles.
 */
function addressTaken(demangled: string, k: number): string[] {
  // (The parameters: the first parenthesis at the top level, to its match.)
  let depth = 0;
  let open = -1;
  let close = -1;
  for (let i = 0; i < demangled.length && close < 0; i++) {
    const c = demangled[i];
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (c === "(") {
      if (depth === 0 && open < 0) open = i;
      depth++;
    } else if (c === ")") {
      depth--;
      if (depth === 0 && open >= 0) close = i;
    }
  }
  if (open < 0 || close < 0) return [];
  const head = demangled.slice(0, open);
  const params = demangled.slice(open + 1, close);
  const qualifiers = demangled.slice(close + 1).trim();
  // (A template instance's return type before its name: to the last space at the top level.)
  depth = 0;
  let space = -1;
  let scope = -1;
  for (let i = 0; i < head.length; i++) {
    const c = head[i];
    if (c === "<" || c === "(") depth++;
    else if (c === ">" || c === ")") depth--;
    else if (c === " " && depth === 0 && !/operator\S*$/.test(head.slice(0, i))) space = i;
  }
  const name = head.slice(space + 1);
  depth = 0;
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (c === ":" && name[i + 1] === ":" && depth === 0) scope = i;
  }
  const list = params === "void" ? "" : params;
  const each: string[] = [];
  depth = 0;
  let cur = "";
  for (const c of list) {
    if ("<([".includes(c)) depth++;
    else if (">)]".includes(c)) depth--;
    if (c === "," && depth === 0) {
      each.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim() !== "") each.push(cur.trim());
  const args = each.map((t) => `std::declval<${t}>()`).join(", ");
  // (A constructor or destructor has no address to take: a function that calls it, on storage it
  // is given, makes clang emit it. `T(T&&)` from an rvalue, `T(const T&)` from an lvalue.)
  if (scope > 0) {
    const cls = name.slice(0, scope);
    const last = name.slice(scope + 2);
    const bare = (x: string): string => {
      const at = x.indexOf("<");
      const t = at < 0 ? x : x.slice(0, at);
      return t.slice(t.lastIndexOf("::") + 1).replace(/^:/, "");
    };
    if (last.startsWith("~") && list === "")
      return [`[[gnu::used]] static void __yk_keep_${k}_d(${cls} *p) { p->${last}(); }`];
    if (!last.startsWith("~") && !last.startsWith("operator") && bare(last) === bare(cls)) {
      const ps = each.map((t, j) => `std::remove_reference_t<${t}> *a${j}`);
      const as = each.map((t, j) => `static_cast<${t}${/&$/.test(t) ? "" : "&&"}>(*a${j})`);
      return [
        `[[gnu::used]] static void __yk_keep_${k}_c(void *p${ps.map((x) => `, ${x}`).join("")}) { ::new (p) ${cls}(${as.join(", ")}); }`,
      ];
    }
  }
  const out = [
    `[[gnu::used]] static auto __yk_keep_${k}_f = static_cast<decltype(${name}(${args})) (*)(${list})>(&${name});`,
  ];
  if (scope > 0) {
    const cls = name.slice(0, scope);
    const object = `std::declval<${cls} ${/\bconst\b/.test(qualifiers) ? "const " : ""}&>()`;
    out.push(
      `[[gnu::used]] static auto __yk_keep_${k}_m = static_cast<decltype(${object}.${name.slice(scope + 2)}(${args})) (${cls}::*)(${list}) ${qualifiers}>(&${name});`,
    );
  }
  return out;
}

/**
 * A file's static function (internal linkage) is raised as `name__unit`, the unit its file's base
 * name. The driver calls it through a global name: in its file's object, its symbol is renamed to
 * one no other object defines, and made global. The machine code is the same; only the symbol
 * table changes. A static clang did not emit (one nothing in its file uses), or one of a unit two
 * files share the name of, is not given one. The names given, by atom name.
 */
/** The C++ standard library's exported functions, when the files are C++ (libstdc++'s). */
function cxxLibrarySymbols(files: readonly string[]): ReadonlySet<string> {
  if (!files.some((f) => /\.(cc|cpp|cxx|C)$/.test(f))) return new Set();
  return libstdcxxExports();
}

function globalizeStatics(
  files: readonly string[],
  objects: readonly string[],
  names: readonly string[],
): Map<string, string> {
  const units = files.map((f) =>
    basename(f)
      .replace(/\.[^.]*$/, "")
      .replace(/\W/g, "_"),
  );
  const locals = objects.map((o) => {
    const found = new Set<string>();
    for (const line of execFileSync("nm", ["--defined-only", o], { encoding: "utf8" }).split(
      "\n",
    )) {
      const m = /^\S*\s+t\s+(\S+)$/.exec(line);
      if (m !== null) found.add(m[1] as string);
    }
    return found;
  });
  // Each name's object and its symbol there: `name__unit` in that unit's (a unit two files share
  // the name of is neither's), or a name the raiser kept bare in the one object defining it.
  const renames = new Map<number, [string, string, string][]>();
  for (const name of names) {
    let at: [number, string] | undefined;
    units.forEach((unit, i) => {
      if (at !== undefined || !name.endsWith(`__${unit}`)) return;
      if (units.indexOf(unit) !== units.lastIndexOf(unit)) return;
      const local = name.slice(0, -(unit.length + 2));
      if (locals[i]?.has(local) === true) at = [i, local];
    });
    if (at === undefined) {
      const defining = locals.flatMap((l, i) => (l.has(name) ? [i] : []));
      if (defining.length === 1) at = [defining[0] as number, name];
    }
    if (at === undefined) continue;
    const [i, local] = at;
    renames.set(i, [...(renames.get(i) ?? []), [name, local, `__yk_static_${i}_${local}`]]);
  }
  const given = new Map<string, string>();
  for (const [i, list] of renames) {
    const o = objects[i] as string;
    execFileSync(
      "objcopy",
      [...list.flatMap(([, local, global]) => ["--redefine-sym", `${local}=${global}`]), o],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    execFileSync(
      "objcopy",
      [...list.flatMap(([, , global]) => ["--globalize-symbol", global]), o],
      {
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    for (const [name, , global] of list) given.set(name, global);
  }
  return given;
}

/**
 * A C library the raised atoms are linked with, for what the unit calls and does not define
 * (`memcmp`, `malloc`): its atoms by name, their statics, and the initializers its startup runs.
 * `C_LIBRARY` is musl's (`atoms/libc.ts`).
 */
export interface CLibrary {
  readonly atoms: Readonly<Record<string, { readonly source: string }>>;
  readonly statics: Readonly<Record<string, StaticDef>>;
  readonly init: readonly string[];
}

/** musl's C library (`atoms/libc.ts`, shaved): string.h, the allocator, abort and assert, qsort,
 * ctype, strtol, with what they reach; its startup sets the page size and the thread's locale. */
export const C_LIBRARY: CLibrary = {
  atoms: LIBC_ATOM_SOURCES,
  statics: LIBC_STATICS,
  init: ["yk_musl_init"],
};

/**
 * A call the linked atoms cannot make: a function the unit calls that nothing raised defines (its
 * program's, the system's) or one that was refused. The native original has it; the model does
 * not, so a vector whose call reaches one is outside the model (checkVectors).
 */
export class CUnlinked extends Error {
  constructor(
    readonly callee: string,
    why: string,
  ) {
    super(`calls ${callee}, ${why}`);
  }
}

/**
 * A vector's call that made more calls of atoms and leaves than its budget: the original returned
 * within a second, so one the model has not finished by then is waiting on what only the model
 * has (its library's lock, read from a record of random bytes), and is outside the model.
 */
export class CBudget extends Error {
  constructor(limit: number) {
    super(`more than ${limit} calls of atoms and leaves`);
  }
}
/** A vector's budget: about the second the original has, at the model's speed. */
const CALL_BUDGET = 50_000_000;

/**
 * A raised result's atoms as functions over one memory, calling one another by name; with a
 * library, what the unit calls and does not define is the library's (its startup run first).
 */
export function linkRaised(
  result: RaiseResult,
  library?: CLibrary,
): {
  readonly call: (name: string, ...args: unknown[]) => unknown;
  readonly memory: ReturnType<typeof createCMemory>;
  /** The initializers that could not run (one calling a refused function), with the reason. */
  readonly uninitialized: readonly { readonly name: string; readonly reason: string }[];
  /**
   * How many 64-bit integers have been made numbers that do not hold them exactly, or numbers
   * past 2^53 made integers (see checkVectors): a count that only grows.
   */
  readonly inexact: () => number;
  /** From now, at most `calls` calls of atoms and leaves: the next one throws a CBudget. */
  readonly budget: (calls: number) => void;
} {
  type Fn = (...a: unknown[]) => unknown;
  const memory = createCMemory();
  const system = createCSystem(memory);
  const leaves: Record<string, Fn> = {
    ...(C_LEAVES_JS as unknown as Record<string, Fn>),
    ...(memory.leaves as unknown as Record<string, Fn>),
    ...(system.leaves as unknown as Record<string, Fn>),
  };
  // (A 64-bit integer made a number that does not hold it, or a number past 2^53 made an integer
  // again, whose low bits arithmetic on it may have lost.)
  let inexact = 0;
  const toNumber = leaves.__ykBigToF64 as Fn;
  leaves.__ykBigToF64 = (v) => {
    const n = toNumber(v);
    if (typeof v === "bigint" && typeof n === "number" && Number.isFinite(n) && BigInt(n) !== v)
      inexact++;
    return n;
  };
  const toBig = leaves.__ykNumToBig as Fn;
  leaves.__ykNumToBig = (n) => {
    if (typeof n === "number" && Math.abs(n) >= 2 ** 53) inexact++;
    return toBig(n);
  };
  const env: Record<string, Fn> = { ...leaves };
  const own = new Set(result.functions.map((f) => f.name));
  const libAtoms = Object.entries(library?.atoms ?? {}).filter(
    ([n]) => !own.has(n) && !(n in leaves),
  );
  const names = [...Object.keys(leaves), ...own, ...libAtoms.map(([n]) => n)];
  const missing =
    (n: string): Fn =>
    () => {
      throw new Error(`no atom or leaf for ${n}`);
    };
  // (Every call of an atom or a leaf counted against the vector's budget: see CBudget.)
  let calls = 0;
  let limit = Number.POSITIVE_INFINITY;
  const fns = new Map<string, Fn>(
    names.map((n) => [
      n,
      (...x: unknown[]) => {
        if (++calls > limit) throw new CBudget(limit);
        return (env[n] ?? missing(n))(...x);
      },
    ]),
  );
  const unlinked =
    (n: string, why: string): Fn =>
    () => {
      throw new CUnlinked(n, why);
    };
  for (const n of result.externals)
    if (!fns.has(n)) fns.set(n, unlinked(n, "which nothing raised here defines"));
  // (A refused function an atom calls, an initializer's constructor: it throws when called.)
  for (const r of result.refused)
    if (/^[A-Za-z_$][\w$]*$/.test(r.name) && !fns.has(r.name))
      fns.set(r.name, unlinked(r.name, "which was refused"));
  const all = [...fns.keys()];
  const define = (name: string, source: string): void => {
    const js = ts
      .transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
      .outputText.replace(/^export /m, "");
    env[name] = new Function(...all, `${js}; return f;`)(...all.map((n) => fns.get(n))) as Fn;
  };
  for (const f of result.functions) define(f.name, f.typescript);
  for (const [n, a] of libAtoms) define(n, a.source);
  for (const [k, d] of result.statics) memory.defineStatic(k, d);
  for (const [k, d] of Object.entries(library?.statics ?? {}))
    if (!result.statics.has(k)) memory.defineStatic(k, d);
  memory.resolveFunctions((name) => fns.get(name));
  // (The library's startup first, as the C runtime's runs before the program's constructors.)
  for (const init of library?.init ?? []) (env[init] as Fn)();
  // (The units' globals constructed at startup, before any call, as the native program's are.)
  // One that cannot run leaves what it constructs as the memory has it; a function reading that
  // then differs from its original, and its evidence says so.
  const uninitialized: { name: string; reason: string }[] = [];
  for (const init of result.initializers ?? [])
    try {
      (env[init] as Fn)();
    } catch (err) {
      uninitialized.push({ name: init, reason: err instanceof Error ? err.message : String(err) });
    }
  // (The statics as the program starts, which checkVectors puts back before each vector.)
  memory.snapshot();
  return {
    call: (name, ...args) => (env[name] as Fn)(...args),
    memory,
    uninitialized,
    inexact: () => inexact,
    budget: (n) => {
      calls = 0;
      limit = n;
    },
  };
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

/**
 * The result with each function's vectors on it (`{ inputs, output }`): what shave stores as the
 * atom's evidence.
 */
export function attachVectors(
  result: RaiseResult,
  vectors: readonly FunctionVectors[],
): RaiseResult {
  const by = new Map(vectors.map((v) => [v.name, v]));
  return {
    ...result,
    functions: result.functions.map((f) => {
      const v = by.get(f.name);
      return v === undefined
        ? f
        : { ...f, vectors: v.vectors.map((x) => ({ inputs: x.args, output: x.result })) };
    }),
  };
}

/** A record an atom made, as the driver prints one: `{a,b,…}`, each scalar as a result is. */
function recordResult(q: CRecordAbi, bytes: Uint8Array, buffers: readonly number[]): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = (q.scalars ?? []).map((x) => {
    const n = SCALAR_BYTES[x.kind] as number;
    let v = 0n;
    for (let k = n - 1; k >= 0; k--) v = (v << 8n) | BigInt(bytes[x.offset + k] as number);
    if (x.kind === "ptr") return pointerOf(Number(view.getBigUint64(x.offset, true)), buffers);
    if (x.kind === "f64") return `0x${v.toString(16).padStart(16, "0")}`;
    if (x.kind === "f32") return `0x${v.toString(16).padStart(8, "0")}`;
    const k = SCALAR[x.kind] as (typeof SCALAR)[string];
    return k.signed ? String(BigInt.asIntN(n * 8, v)) : String(v);
  });
  return `{${parts.join(",")}}`;
}

/** A pointer an atom returned, as the driver prints one: into which buffer, `null` or `other`. */
function pointerOf(p: number, buffers: readonly number[]): string {
  if (p === 0) return "null";
  const at = within(BigInt(p), buffers);
  return at === undefined ? "other" : `b${at.i}+${at.d}`;
}

/** Each vector's call of the atom, compared: the vectors it does not reproduce. */
export function checkVectors(
  linked: ReturnType<typeof linkRaised>,
  fv: FunctionVectors,
): { passed: number; failures: string[]; outside: number; reproduced: Vector[] } {
  const failures: string[] = [];
  const reproduced: Vector[] = [];
  let outside = 0;
  for (const v of fv.vectors) {
    let got: string;
    let gotAsNumbers: string | undefined;
    const inexactBefore = linked.inexact();
    // (Each call from the statics as the program starts: each native call is a process of its
    // own, forked before any other call, and a static one wrote is not the next one's.)
    linked.memory.restore();
    linked.budget(CALL_BUDGET);
    // (The heap a native call has is its process's startup's and its own: not the regions earlier
    // vectors made, which a word of random bytes can fall in once they are many.)
    const since = linked.memory.mark();
    try {
      const buffers: number[] = [];
      // (What each buffer was filled with, before anything made in it or the call wrote it.)
      const inputs = new Map<number, Uint8Array>();
      // (Each pointer parameter's buffer, by parameter.)
      const pointers: number[] = [];
      const small = smallOf(fv.signature);
      const args = v.args.map((a, i) => {
        const kind = fv.signature.params[i] as string;
        if (kind === "rec") {
          // (Made as the driver makes it, in the same buffers in the same order; passed by value,
          // a copy of it, as the call's own.)
          const r = recordOf(fv.signature, i) as CRecordAbi;
          const seed = BigInt(a.slice("record ".length));
          const bytes = fill(seed);
          const filledWith = bytes.slice();
          const slot = buffers.length;
          buffers.push(0);
          const input = recordInput(r, seed, small);
          const view = new DataView(bytes.buffer);
          for (const p of input.pointers) {
            const into = fill(p.seed);
            const target = linked.memory.put(into);
            inputs.set(target, into);
            buffers.push(target);
            view.setBigUint64(p.offset, BigInt(target), true);
          }
          for (const x of input.ints)
            for (let k = 0; k < x.bytes; k++)
              bytes[x.offset + k] = Number((x.value >> BigInt(8 * k)) & 0xffn);
          const at = linked.memory.put(bytes);
          inputs.set(at, filledWith);
          buffers[slot] = at;
          return r.byValue
            ? linked.memory.put(linked.memory.get(at, r.size), Math.max(16, r.align))
            : at;
        }
        if (kind !== "ptr") return argOf(kind, a);
        // (Each bool of what it points to, 0 or 1, as the driver makes it.)
        const filled = (seed: bigint): Uint8Array => {
          const bytes = fill(seed);
          for (const o of fv.signature.bools?.[i] ?? []) bytes[o] = (bytes[o] as number) & 1;
          return bytes;
        };
        if (a.startsWith("object ")) {
          // (An object its class's default constructor made in the buffer, as the driver makes it.)
          const into = filled(BigInt(a.slice("object ".length)));
          const at = linked.memory.put(into);
          inputs.set(at, into);
          buffers.push(at);
          pointers[i] = at;
          linked.call(fv.signature.made as string, at);
          return at;
        }
        // (A range's end: its own buffer made all the same, the pointer into an earlier one's.)
        const m = /^buffer (0x[0-9a-f]+)(?: in (\d+)\+(\d+))?$/.exec(a);
        if (m === null) throw new Error(`a pointer argument ${a}`);
        const into = filled(BigInt(m[1] as string));
        const at = linked.memory.put(into);
        inputs.set(at, into);
        buffers.push(at);
        pointers[i] = at;
        if (m[2] !== undefined) return (pointers[Number(m[2])] as number) + Number(m[3]);
        return at;
      });
      const q = fv.signature.ret === "rec" ? fv.signature.result : undefined;
      // (A record returned: made in a slot of its own, first, its scalars read as the driver does.)
      const slot =
        q === undefined
          ? undefined
          : linked.memory.put(new Uint8Array(q.size), Math.max(16, q.align));
      const r = linked.call(fv.name, ...(slot !== undefined ? [slot] : []), ...args);
      got =
        q !== undefined
          ? recordResult(q, linked.memory.get(slot as number, q.size), buffers)
          : fv.signature.ret === "ptr"
            ? pointerOf(Number(r), buffers)
            : resultOf(fv.signature.ret, r);
      const head = got;
      for (const at of buffers)
        got += ` ${fnv(
          canonical(
            linked.memory.get(at, BUFFER),
            buffers,
            (a) => linked.memory.inImage(a),
            (a) => linked.memory.inHeap(a, since),
            inputs.get(at),
          ),
        )}`;
      // The buffers again with no word read as an address (of a buffer, the image or the heap).
      // The model's addresses are small numbers (its memory starts at 0x10000), so a number the
      // function stored can be one by value: a 64-bit product of 65536, taken for a pointer here
      // and for the number it is natively, where no address is that small. Read as numbers, the
      // bytes are the native ones exactly or they are not; a buffer that holds a real pointer
      // does not compare equal this way, since natively that word is written as its place.
      gotAsNumbers = head;
      for (const at of buffers)
        gotAsNumbers += ` ${fnv(
          canonical(
            linked.memory.get(at, BUFFER),
            [],
            () => false,
            () => false,
            inputs.get(at),
          ),
        )}`;
    } catch (e) {
      // A pointer read from a buffer's bytes is a 64-bit pattern, not an address: a native
      // process has none at or past 2^47, nor does the memory model. A call that dereferences one
      // is outside the model, and neither reproduces nor fails its vector.
      if (e instanceof CMemoryTrap && wild(e.message)) {
        outside++;
        continue;
      }
      // A static no raised unit defines (the C library's `stderr`, a table its program provides:
      // the native runtime's `yk_frame_count`) is the native process's, from what it links, and
      // not the model's: a call that reads one is outside it too.
      if (
        e instanceof CMemoryTrap &&
        /^memory trap: no definition of the static /.test(e.message)
      ) {
        outside++;
        continue;
      }
      // A function nothing raised here defines, or a refused one: the native call ran it, the
      // model has none, so the vector is outside it.
      // (And a call the model does not finish within its budget, where the original returned
      // within its second: a lock in a record of random bytes that the model's library waits on.)
      if (e instanceof CUnlinked || e instanceof CBudget) {
        outside++;
        continue;
      }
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
    // (The result, then each buffer's hash.)
    const [g, ...gRest] = got.split(" ");
    const [n, ...nRest] = v.result.split(" ");
    if (
      got === v.result ||
      gotAsNumbers === v.result ||
      (nan(g as string) && nan(n as string) && gRest.join(" ") === nRest.join(" "))
    )
      reproduced.push(v);
    // A pointer read from a buffer's bytes past 2^53 (a 64-bit pattern, not an address) is a number
    // the model cannot hold exactly, where the native process holds its bits: a call that differs
    // having read one (C++'s `end - begin` of a vector made of random bytes) is outside the model
    // too. An exact conversion gives the same either way, and a real `(double)` of a 64-bit
    // integer rounds alike, so neither makes a difference to excuse.
    else if (linked.inexact() > inexactBefore) outside++;
    else failures.push(`${fv.name}(${v.args.join(", ")}): atom ${got}, native ${v.result}`);
  }
  return { passed: reproduced.length, failures, outside, reproduced };
}

/** Whether a memory trap is at an address no process has (see checkVectors). */
function wild(message: string): boolean {
  const m = /^memory trap: (?:load|store) of \d+ at 0x(-?)([0-9a-f]+)$/.exec(message);
  return m !== null && BigInt(`0x${m[2]}`) >= 1n << 47n;
}
