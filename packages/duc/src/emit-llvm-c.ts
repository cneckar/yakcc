// SPDX-License-Identifier: Apache-2.0
/**
 * Raised C, lowered freestanding (#2153, DEC-DUC-TYPED-NATIVE-001 "Freestanding"): the atoms
 * `raise-c` shaves, each value at its machine type, with no call into the native runtime. The native
 * runtime's own atoms (`yk.c` shaved) lower this way: the boxed lowering (emit-llvm-boxed.ts) is code
 * that calls the runtime, and the runtime cannot run on itself.
 *
 * Raised C has a regular shape, and every value of it has a type a machine has:
 * - a number is a `double` (C's integers are numbers kept in range by `| 0`, `>>> 0`, the leaves);
 * - a BigInt is an `i128`: C's 64-bit integers, which `__ykU64` / `__ykI64` wrap. A BigInt operation
 *   whose result may not fit 127 bits keeps its low bits only (`+`, `-`, `*`, `<<`, `&`, `|`, `^`
 *   are exact modulo 2^128), and a use that needs the whole value (a comparison, `>>`, `/`, `%`,
 *   `Number`, a call's argument, the result) of such a value is refused;
 * - a boolean is an `i1`; `undefined` (a void function's result, a variable read before C wrote
 *   it) is no value.
 * The leaves are machine operations on real memory: `__ykLoad*` / `__ykStore*` are loads and stores
 * at the address, `__ykAlloc` / `__ykFree` a function's frame (its locals whose address is taken),
 * `__ykData` constant data, `__ykStatic` a global. A call of another atom is a direct call.
 *
 * Anything else is refused, with the reason (`CLoweringError`), and so is every atom that calls a
 * refused one: there is no boxed value to fall back on. Each atom is also exported under its C
 * name with the C calling convention of its signature (`CSignature`), as the compiled C exports it.
 */
import { liftAtom } from "./lift.js";
import { bodyPathOf, joinOwners, sidePath } from "./line-form.js";
import { ecmaScriptView } from "./ops.js";
import { loweringView } from "./ordering.js";
import { paramIndex } from "./params.js";
import type { CCalls, CSignature, StaticDef } from "./raise-c.js";
import { type ScopeItem, scopePlanner } from "./scopes.js";
import type { DucBranch, DucGraph, DucLoop, DucNode, ValueId } from "./types.js";

export class CLoweringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CLoweringError";
  }
}

/**
 * Every function's attributes: it does not unwind, and it is freestanding (clang's `-ffreestanding`,
 * `"no-builtins"`): the module defines the C library's functions itself, so LLVM must not turn a
 * loop in `memcpy` into a call to `memcpy` (#2153). And it keeps its frame pointer, as clang's
 * `-fno-omit-frame-pointer` makes the compiled runtime's and llc's `-frame-pointer=all` every other
 * object's: an error's stack walks the frame-pointer chain from the runtime out to the program's
 * frames, and one function without it ends the walk (#2153 Step B). An attribute, since clang
 * compiling the module's bitcode does not apply its own flag to functions already made.
 */
const FREESTANDING = 'nounwind "no-builtins" "frame-pointer"="all"';
/** A C function's inline request as LLVM's attribute (what clang gives the same declaration). */
const INLINE: Readonly<Record<string, string>> = {
  always: " alwaysinline",
  hint: " inlinehint",
  never: " noinline",
};

/** A raised C function: its TypeScript over the memory leaves, and its C signature. */
export interface RaisedCAtom {
  readonly source: string;
  readonly signature?: CSignature;
  /** The C signatures of what it calls that no atom defines: externals, and calls through a
   * pointer in its text's order (raise's `calls`). */
  readonly calls?: CCalls;
  /**
   * Which of its `__ykBigToF64(` conversions, in its text's order, convert a C pointer (raise's
   * `pointerConversions`): those numbers are addresses, carried as integers.
   */
  readonly pointerConversions?: readonly boolean[];
  /**
   * Its C declarations' inline request (raise's `inline`): `always_inline`, the `inline` keyword,
   * or `noinline`. Carried to the function's attributes, as clang carries it.
   */
  readonly inline?: "always" | "hint" | "never";
}

export interface FreestandingModule {
  /** The module's text (`.ll`): the lowered atoms, their C entry points, statics and data. */
  readonly ir: string;
  /** The atoms lowered, by name, each exported under its C name where it has a signature. */
  readonly lowered: readonly string[];
  /** The atoms refused, with the reason: their own, or the refused atom they call. */
  readonly refused: ReadonlyMap<string, string>;
}

/** An element of constant data: a number, or the address of a symbol (another datum, a static,
 * a function's C entry point). */
type DataValue = number | bigint | { readonly ref: string };

/** One atom lowered: its function, and what it needs of the module. */
interface Lowered {
  readonly text: string;
  readonly calls: ReadonlySet<string>;
  readonly addresses: ReadonlySet<string>;
  readonly statics: ReadonlySet<string>;
}

/** A value's machine type; `undef` is `undefined`, which has none. */
type T = "double" | "i128" | "i1" | "undef";
/** A table of integer constants: its elements, their machine type, and how a read widens one. */
interface IntTable {
  readonly items: readonly bigint[];
  readonly ty: "i32" | "i64";
  readonly ext: "zext" | "sext" | undefined;
}

/** An atom's own signature, as its TypeScript declares it. */
interface Header {
  readonly params: readonly T[];
  readonly result: T;
}

/** The bits a value of a C kind needs, as a signed integer; 1024 for a double (not known). */
const KIND_BITS: Readonly<Record<string, number>> = {
  i8: 8,
  u8: 9,
  i16: 16,
  u16: 17,
  i32: 32,
  u32: 33,
  i64: 64,
  u64: 65,
  // An address: below 2^53, as a number holds it exactly; as an integer, a u64.
  ptr: 65,
};
const UNKNOWN = 1024;

/** One of the machine's externals a raised function may call, which no atom defines: the system
 * call (the system module's `yk_sys`, `native-system.ts`) and what LLVM's intrinsics are. */
interface MachineExternal {
  readonly result: [T, number];
}
const MACHINE: Readonly<Record<string, MachineExternal>> = {
  yk_sys: { result: ["i128", 64] },
  copysign: { result: ["double", UNKNOWN] },
  __builtin_frame_address: { result: ["double", KIND_BITS.ptr as number] },
  // x86-64's SSE control and status register, as `stmxcsr` stores it (nolibc.h's makecontext).
  __builtin_ia32_stmxcsr: { result: ["double", KIND_BITS.u32 as number] },
  // The machine's own control, as nolibc.h declares it (each architecture's assembly).
  setjmp: { result: ["double", 32] },
  longjmp: { result: ["undef", 0] },
  yk_switch: { result: ["undef", 0] },
  yk_resume: { result: ["undef", 0] },
};

/** What a call at the C calling convention calls: an external, or a function pointer's address. */
interface CCallee {
  readonly sig: CSignature;
  readonly name?: string;
  readonly addr?: ValueId;
}

/** A C result's value in raised C: a 64-bit integer is a BigInt, any other value a number. */
function cResult(kind: string): [T, number] {
  if (kind === "void") return ["undef", 0];
  if (kind === "i64" || kind === "u64") return ["i128", KIND_BITS[kind] as number];
  if (kind === "f64" || kind === "f32") return ["double", UNKNOWN];
  return ["double", KIND_BITS[kind] ?? UNKNOWN];
}

/**
 * The C library's variadic functions and the forms of them that take a `va_list` (ISO C, POSIX),
 * which the same arguments' list gives the same result. A raised call of a variadic function passes
 * its variable arguments as a list in the target's layout (raise-c's packVariadic), as a raised
 * variadic body reads them; the C library's function is called as its `va_list` form, with that list.
 */
const C_VA_LIST_FORMS: Readonly<Record<string, string>> = {
  printf: "vprintf",
  fprintf: "vfprintf",
  dprintf: "vdprintf",
  sprintf: "vsprintf",
  snprintf: "vsnprintf",
  scanf: "vscanf",
  fscanf: "vfscanf",
  sscanf: "vsscanf",
};

/**
 * The C library's variadic functions whose variable arguments one fixed argument counts, by its index
 * (POSIX's makecontext reads `argc` int arguments). Called with a count of 0, such a function is
 * given its fixed arguments alone: the list holds none it reads.
 */
const C_VA_COUNTED: Readonly<Record<string, number>> = { makecontext: 2 };

/** The machine types of a C kind at the C calling convention, and its extension attribute. */
const C_ABI: Readonly<Record<string, { readonly ty: string; readonly ext: string }>> = {
  i8: { ty: "i8", ext: "signext" },
  u8: { ty: "i8", ext: "zeroext" },
  i16: { ty: "i16", ext: "signext" },
  u16: { ty: "i16", ext: "zeroext" },
  i32: { ty: "i32", ext: "" },
  u32: { ty: "i32", ext: "" },
  i64: { ty: "i64", ext: "" },
  u64: { ty: "i64", ext: "" },
  ptr: { ty: "ptr", ext: "" },
  f64: { ty: "double", ext: "" },
  f32: { ty: "float", ext: "" },
};

/** The load and store leaves: the bytes, and how a value of it is read. */
const LOADS: Readonly<Record<string, { readonly ty: string; readonly as: "u" | "i64" | "f" }>> = {
  __ykLoad8: { ty: "i8", as: "u" },
  __ykLoad16: { ty: "i16", as: "u" },
  __ykLoad32: { ty: "i32", as: "u" },
  __ykLoad64: { ty: "i64", as: "i64" },
  __ykLoadF64: { ty: "double", as: "f" },
  __ykLoadF32: { ty: "float", as: "f" },
};
const STORES: Readonly<Record<string, { readonly ty: string; readonly as: "int" | "i64" | "f" }>> =
  {
    __ykStore8: { ty: "i8", as: "int" },
    __ykStore16: { ty: "i16", as: "int" },
    __ykStore32: { ty: "i32", as: "int" },
    __ykStore64: { ty: "i64", as: "i64" },
    __ykStoreF64: { ty: "double", as: "f" },
    __ykStoreF32: { ty: "float", as: "f" },
  };
/** The other leaves this lowering takes (the memory model's and the conversions'). */
const LEAVES = new Set([
  ...Object.keys(LOADS),
  ...Object.keys(STORES),
  "__ykU64",
  "__ykI64",
  "__ykNumToBig",
  "__ykBigToF64",
  // (`__ykBigToF64` at a site the raise marks a pointer's conversion: named so in lowerAtom.)
  "__ykBigToAddr",
  "__ykBigToU32",
  "__ykBigToI32",
  "__ykI32Mul",
  "__ykF64ToI64",
  "__ykF32",
  "__ykF64Bits",
  "__ykF64FromBits",
  "__ykAlloc",
  "__ykFree",
  "__ykData",
  "__ykStatic",
  "__ykFnAddr",
]);
/** The bytes and machine type of an element of constant data, by its kind. */
const DATA_KINDS: Readonly<Record<string, string>> = {
  i8: "i8",
  u8: "i8",
  i16: "i16",
  u16: "i16",
  i32: "i32",
  u32: "i32",
  i64: "i64",
  u64: "i64",
  f64: "double",
  f32: "float",
};

const COMPARE_F: Readonly<Record<string, string>> = {
  "<": "olt",
  ">": "ogt",
  "<=": "ole",
  ">=": "oge",
  "===": "oeq",
  "==": "oeq",
  "!==": "une",
  "!=": "une",
};
const COMPARE_I: Readonly<Record<string, string>> = {
  "<": "slt",
  ">": "sgt",
  "<=": "sle",
  ">=": "sge",
  "===": "eq",
  "==": "eq",
  "!==": "ne",
  "!=": "ne",
};
const ARITH_F: Readonly<Record<string, string>> = {
  "+": "fadd",
  "-": "fsub",
  "*": "fmul",
  "/": "fdiv",
};

/** A double as LLVM writes it exactly: its IEEE bits in hexadecimal. */
function doubleConstant(x: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  return `0x${view.getBigUint64(0).toString(16).toUpperCase().padStart(16, "0")}`;
}

/** A float (C's `float`) as LLVM writes it: the double it widens to, exactly. */
const floatConstant = (x: number): string => doubleConstant(Math.fround(x));

/** The signed bits an integer needs. */
function bitsOf(x: bigint): number {
  const m = x < 0n ? -x - 1n : x;
  return m.toString(2).length + 1;
}

/** The atom's internal symbol, and its C entry point's. */
const internal = (name: string): string => `@"c.${name}"`;
const external = (name: string): string => `@"${name}"`;
/** A static's symbol: a unit's own (`unit:name`) is the module's; a C global of external linkage
 * (a key with no unit) is its C name, which other objects link. */
const staticSymbol = (key: string): string => (key.includes(":") ? `@"s.${key}"` : `@"${key}"`);

/** An atom's own parameter and result types, from its TypeScript's declaration. */
function headerOf(source: string): Header {
  const m = /export function f\(([^)]*)\)\s*:\s*(\w+)/.exec(source);
  if (m === null) throw new CLoweringError("its declaration is not a raised function's");
  const of = (t: string): T => {
    if (t === "number") return "double";
    if (t === "bigint") return "i128";
    if (t === "boolean") return "i1";
    if (t === "void" || t === "undefined") return "undef";
    throw new CLoweringError(`a ${t} has no machine type`);
  };
  const params = (m[1] as string)
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "")
    .map((p) => of(p.split(":")[1]?.trim() ?? ""));
  return { params, result: of(m[2] as string) };
}

/**
 * The raised atoms lowered freestanding, as one module. `exports` names the atoms to export under
 * their C names (by default every atom lowered that has a signature).
 */
export function emitFreestandingC(
  atoms: ReadonlyMap<string, RaisedCAtom>,
  statics: ReadonlyMap<string, StaticDef> = new Map(),
  options: {
    readonly exports?: ReadonlySet<string>;
    /** The units' file-scope assembly, line by line (raise's `moduleAsm`), kept as the module's. */
    readonly moduleAsm?: readonly string[];
    /** The statics the units declare weak and none defines (raise's `weak`): null where none is. */
    readonly weak?: ReadonlySet<string>;
    /**
     * Every external variable the statics define is defined, used or not, as the compiled C defines
     * it (raise's `interface`: another object reads it, a program's `stdin`).
     */
    readonly interface?: boolean;
    /**
     * The target's address width in bytes: 8, or an ILP32 target's 4 (32-bit arm), where the units
     * were raised for it. An address the units hold in a width that is not this is refused.
     */
    readonly pointerBytes?: 4 | 8;
    /**
     * How the units' target gives a C function its `va_list` argument, where they were raised for
     * one (#2153): the list's address (x86-64 System V's `__va_list_tag[1]`, AArch64's 32-byte record
     * passed by reference to a copy) or its cursor (riscv64, whose `va_list` is a pointer to the
     * slots). With neither, a call of the C library's variadic functions is refused
     * (native-system's vaListArgumentOf).
     */
    readonly vaListArgument?: "address" | "cursor";
  } = {},
): FreestandingModule {
  const headers = new Map<string, Header>();
  const refused = new Map<string, string>();
  for (const [name, a] of atoms) {
    try {
      headers.set(name, headerOf(a.source));
    } catch (e) {
      refused.set(name, (e as Error).message);
    }
  }
  const shared = new Shared(
    atoms,
    headers,
    statics,
    options.weak ?? new Set(),
    options.pointerBytes ?? 8,
    options.vaListArgument,
  );
  const bodies = new Map<string, Lowered>();
  for (const [name, a] of atoms) {
    if (refused.has(name)) continue;
    try {
      bodies.set(name, lowerAtom(name, a, shared));
    } catch (e) {
      if (!(e instanceof CLoweringError)) throw e;
      refused.set(name, e.message);
    }
  }
  const entered = (n: string): boolean =>
    cEntry(n, atoms.get(n)?.signature, headers.get(n) as Header) !== undefined;
  /** Why a function's address cannot be taken: its C entry point is not there. */
  const unaddressable = (f: string): string | undefined =>
    refused.has(f)
      ? `${f}, which is refused`
      : !bodies.has(f)
        ? `${f}, not here`
        : entered(f)
          ? undefined
          : `${f}, which has no C entry point`;
  /** Why a static cannot be made: its initializer's, or a static or function it points to. */
  const staticProblem = (key: string, seen: Set<string>): string | undefined => {
    if (seen.has(key)) return undefined;
    seen.add(key);
    const def = statics.get(key);
    if (def === undefined) return undefined;
    if (def.at !== undefined) return `${key} is placed by a link at ${def.at}`;
    for (const it of def.init) {
      if ("kind" in it && DATA_KINDS[it.kind] === undefined) return `${key} holds a ${it.kind}`;
      if ("data" in it && DATA_KINDS[it.data.kind] === undefined)
        return `${key} points to data of kind ${it.data.kind}`;
      if ("fn" in it) {
        const why = unaddressable(it.fn);
        if (why !== undefined) return `${key} points to ${why}`;
      }
      if ("static" in it) {
        const why = staticProblem(it.static, seen);
        if (why !== undefined) return why;
      }
    }
    return undefined;
  };
  // An atom that calls a refused one (or one not here), takes the address of one, or uses a static
  // that cannot be made, is refused: there is nothing else to call.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, b] of bodies) {
      if (refused.has(name)) continue;
      const bad = [...b.calls].find((c) => refused.has(c) || !bodies.has(c));
      const why =
        bad !== undefined
          ? refused.has(bad)
            ? `it calls ${bad}, which is refused`
            : `it calls ${bad}, not here`
          : [...b.addresses].map((f) => unaddressable(f)).find((w) => w !== undefined) !== undefined
            ? `it takes the address of ${[...b.addresses].map((f) => unaddressable(f)).find((w) => w !== undefined)}`
            : [...b.statics].map((k) => staticProblem(k, new Set())).find((w) => w !== undefined);
      if (why === undefined) continue;
      refused.set(name, why.startsWith("it ") ? why : `the static ${why}`);
      changed = true;
    }
  }
  const lowered = [...bodies.keys()].filter((n) => !refused.has(n));
  const { lines: globals, addressed } = shared.globals(
    new Set([
      ...lowered.flatMap((n) => [...(bodies.get(n) as Lowered).statics]),
      // (An external variable's key is its name; a unit's own has its unit's.)
      ...(options.interface === true ? [...statics.keys()].filter((k) => !k.includes(":")) : []),
    ]),
  );
  for (const n of lowered) for (const f of (bodies.get(n) as Lowered).addresses) addressed.add(f);
  const exported = lowered.filter(
    (n) =>
      (options.exports === undefined || options.exports.has(n) || addressed.has(n)) && entered(n),
  );
  const texts = lowered.map((n) => (bodies.get(n) as Lowered).text);
  // (Only the data the lowered functions and the statics name: a refused function's may name
  // what is not here.)
  const data = shared.dataNamedBy([...globals, ...texts].join("\n"));
  const lines = [
    "; yakcc freestanding lowering of raised C (#2153)",
    'source_filename = "raised-c"',
    "",
    ...(options.moduleAsm ?? []).map((l) => `module asm "${asmString(l)}"`),
    ...globals,
    ...data,
    "",
    HELPERS,
    "",
    ...texts,
    ...exported.map((n) => cEntry(n, atoms.get(n)?.signature, headers.get(n) as Header) as string),
    // (A variadic definition's entry point makes its va_list: #2225.)
    ...(exported.some((n) => {
      const s = atoms.get(n)?.signature;
      return s !== undefined && variadicSig(s);
    })
      ? ["declare void @llvm.va_start(ptr)", "declare void @llvm.va_end(ptr)"]
      : []),
    // (The helpers declare their own intrinsics.)
    ...[...shared.declarations].filter((d) => !HELPERS.includes(d)).sort(),
    "",
  ];
  return { ir: lines.join("\n"), lowered, refused };
}

/** A line of assembly as an LLVM string's text: a quote, a backslash and what is not printable escaped. */
function asmString(line: string): string {
  let out = "";
  for (const b of Buffer.from(line, "utf8")) {
    out +=
      b < 0x20 || b >= 0x7f || b === 0x22 || b === 0x5c
        ? `\\${b.toString(16).toUpperCase().padStart(2, "0")}`
        : String.fromCharCode(b);
  }
  return out;
}

/** The module's state its atoms share: statics, constant data, the intrinsics they declare. */
class Shared {
  readonly declarations = new Set<string>();
  private readonly data = new Map<string, string>();
  constructor(
    readonly atoms: ReadonlyMap<string, RaisedCAtom>,
    readonly headers: ReadonlyMap<string, Header>,
    readonly statics: ReadonlyMap<string, StaticDef>,
    readonly weak: ReadonlySet<string>,
    readonly pointerBytes: 4 | 8,
    readonly vaListArgument: "address" | "cursor" | undefined,
  ) {}

  private readonly records = new Map<string, { size: number; align: number } | string>();
  /**
   * The block an atom returns its C record in (`ret` kind `rec`): the one block of its frame it
   * does not free, which C's caller holds. Lowered as C's: a slot of the caller's frame, at each
   * call, passed first (`%ret`), so the record outlives the call as long as the caller's frame.
   */
  recordOf(name: string): { size: number; align: number } | undefined {
    if (this.atoms.get(name)?.signature?.ret !== "rec") return undefined;
    let r = this.records.get(name);
    if (r === undefined) {
      const source = this.atoms.get(name)?.source ?? "";
      const blocks = [
        ...source.matchAll(/(?:const (\w+) = |\((\w+) = )__ykAlloc\((\d+), (\d+)\)/g),
      ];
      const kept = blocks.filter((m) => !source.includes(`__ykFree(${m[1] ?? m[2]})`));
      r =
        kept.length === 1
          ? {
              size: Number((kept[0] as RegExpMatchArray)[3]),
              align: Number((kept[0] as RegExpMatchArray)[4]),
            }
          : `its record result is made in ${kept.length} blocks it does not free, not one`;
      this.records.set(name, r);
    }
    if (typeof r === "string") throw new CLoweringError(r);
    return r;
  }

  /** Constant data of a kind: one global per distinct content. */
  dataOf(kind: string, values: readonly DataValue[]): string {
    const ty = DATA_KINDS[kind];
    if (ty === undefined) throw new CLoweringError(`constant data of kind ${kind}`);
    const show = (v: DataValue): string => (typeof v === "object" ? v.ref : String(v));
    const key = `${kind}:${values.map(show).join(",")}`;
    let name = this.data.get(key);
    if (name === undefined) {
      name = `@"d.${this.data.size}"`;
      this.data.set(key, name);
      const refs = values.some((v) => typeof v === "object");
      // (An address in the data: a word, the symbol's, which only a kind of the target's address
      // width holds.)
      if (refs && elementSize(ty) !== this.pointerBytes)
        throw new CLoweringError(`an address in constant data of kind ${kind}`);
      const items = values.map((v) =>
        typeof v === "object" ? `ptr ${v.ref}` : `${ty} ${elementConstant(ty, v)}`,
      );
      const declared = refs
        ? `${name} = private unnamed_addr constant <{ ${values.map((v) => (typeof v === "object" ? "ptr" : ty)).join(", ")} }> <{ ${items.join(", ")} }>, align ${this.pointerBytes}`
        : `${name} = private unnamed_addr constant [${values.length} x ${ty}] [${items.join(", ")}], align ${elementSize(ty)}`;
      this.data.set(`\0${name}`, declared);
    }
    return name;
  }

  /**
   * A table of constants nothing writes (C's `static const` array, raised as a local table of
   * literals): one constant global per distinct content, where a stack array would be filled again
   * at every call.
   */
  constantTable(ty: string, items: readonly string[]): string {
    const key = `table:${ty}:${items.join(",")}`;
    let name = this.data.get(key);
    if (name === undefined) {
      name = `@"d.${this.data.size}"`;
      this.data.set(key, name);
      const align = ty === "i128" ? 16 : ty === "double" || ty === "i64" ? 8 : ty === "i32" ? 4 : 1;
      this.data.set(
        `\0${name}`,
        `${name} = private unnamed_addr constant [${items.length} x ${ty}] [${items.map((x) => `${ty} ${x}`).join(", ")}], align ${align}`,
      );
    }
    return name;
  }

  /** The globals: each static used (and those its initializer points to), each constant datum. */
  globals(used: ReadonlySet<string>): { lines: string[]; addressed: Set<string> } {
    const out: string[] = [];
    const addressed = new Set<string>();
    const done = new Set<string>();
    const pending = [...used];
    while (pending.length > 0) {
      const key = pending.pop() as string;
      if (done.has(key)) continue;
      done.add(key);
      const def = this.statics.get(key);
      if (def === undefined) {
        // Another unit's: the linker's. (Weak, where the units declare it weak: null if no unit
        // defines it, as the linker makes it, `__ehdr_start` in a program without one.)
        out.push(
          `${staticSymbol(key)} = ${this.weak.has(key) ? "extern_weak" : "external"} global i8`,
        );
        continue;
      }
      if (def.at !== undefined)
        throw new CLoweringError(`the static ${key} is placed by a link at ${def.at}`);
      const fields: string[] = [];
      let at = 0;
      // An address is a `ptr`, the target's width: the raise gives it as 8 bytes or, for an ILP32
      // target's unit, as 4 (`width`), and only the target's own is lowered.
      const addressAt = (it: { readonly offset: number; readonly width?: 4 }): number => {
        const w = it.width ?? 8;
        if (w !== this.pointerBytes)
          throw new CLoweringError(
            `the static ${key} holds a ${w}-byte address, and the target's are ${this.pointerBytes}`,
          );
        return it.offset + w;
      };
      const items = [...def.init].sort((a, b) => a.offset - b.offset);
      for (const it of items) {
        if (it.offset < at) throw new CLoweringError(`the static ${key}'s initializer overlaps`);
        if (it.offset > at) fields.push(`[${it.offset - at} x i8] zeroinitializer`);
        if ("kind" in it) {
          const ty = DATA_KINDS[it.kind];
          if (ty === undefined) throw new CLoweringError(`a static of kind ${it.kind}`);
          fields.push(`${ty} ${elementConstant(ty, it.value)}`);
          at = it.offset + elementSize(ty);
        } else if ("static" in it) {
          pending.push(it.static);
          fields.push(`ptr getelementptr (i8, ptr ${staticSymbol(it.static)}, i64 ${it.addend})`);
          at = addressAt(it);
        } else if ("fn" in it) {
          addressed.add(it.fn);
          fields.push(`ptr ${external(it.fn)}`);
          at = addressAt(it);
        } else {
          fields.push(`ptr ${this.dataOf(it.data.kind, it.data.values)}`);
          at = addressAt(it);
        }
      }
      if (def.size > at) fields.push(`[${def.size - at} x i8] zeroinitializer`);
      const body = fields.length === 0 ? "zeroinitializer" : `<{ ${fields.join(", ")} }>`;
      const ty =
        fields.length === 0 ? `[${def.size} x i8]` : `<{ ${fields.map(typeOfField).join(", ")} }>`;
      const linkage = key.includes(":") ? "internal global" : "global";
      out.push(`${staticSymbol(key)} = ${linkage} ${ty} ${body}, align ${def.align}`);
    }
    return { lines: out, addressed };
  }

  /** The constant data that `text` names, and that data names in turn. */
  dataNamedBy(text: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const pending = [...text.matchAll(/@"d\.\d+"/g)].map((m) => m[0]);
    while (pending.length > 0) {
      const name = pending.pop() as string;
      if (seen.has(name)) continue;
      seen.add(name);
      const declared = this.data.get(`\0${name}`);
      if (declared === undefined) continue;
      out.push(declared);
      for (const m of declared.slice(name.length).matchAll(/@"d\.\d+"/g)) pending.push(m[0]);
    }
    return out.sort();
  }
}

/** A field's type, from its typed constant (`i32 7`, `ptr @x`, `[4 x i8] zeroinitializer`). */
function typeOfField(field: string): string {
  if (field.startsWith("[")) return field.slice(0, field.indexOf("]") + 1);
  return field.slice(0, field.indexOf(" "));
}

function elementSize(ty: string): number {
  return { i8: 1, i16: 2, i32: 4, i64: 8, float: 4, double: 8 }[ty] ?? 8;
}

/** A constant of an element type: an integer by its two's complement bits, a float exactly. */
function elementConstant(ty: string, v: number | bigint): string {
  if (ty === "double") return doubleConstant(Number(v));
  if (ty === "float") return floatConstant(Number(v));
  const bits = BigInt(elementSize(ty) * 8);
  return BigInt.asIntN(Number(bits), BigInt(v)).toString();
}

/** An atom's C entry point: its C signature's arguments to the atom's, its result back. */
/**
 * The atoms' own calling convention passes a C pointer (and the address of a record returned) as an
 * `i64`, as the atom holds it: a double copy of an address made for a call would be what a later
 * call reuses, live where the collector cannot see it (#2153).
 */
function addressParam(sig: CSignature | undefined, h: Header, i: number): boolean {
  return sig?.params[i] === "ptr" && h.params[i] === "double";
}
function addressResult(sig: CSignature | undefined, h: Header): boolean {
  return (sig?.ret === "ptr" || sig?.ret === "rec") && h.result === "double";
}
/** An atom's own result type: its header's, an address's `i64`. */
/**
 * A C integer of a kind a double holds exactly (`i8` … `u32`), as a parameter or a result: the
 * atoms' own calling convention passes it as an `i64`, its value, as C converts it to the kind,
 * so neither side makes a double of it and the callee holds its parameter as the integer it is.
 */
function intKind(k: string | undefined): k is keyof typeof INT_KIND_WIDTH {
  return k !== undefined && Object.hasOwn(INT_KIND_WIDTH, k);
}
const INT_KIND_WIDTH = { i8: 8, u8: 8, i16: 16, u16: 16, i32: 32, u32: 32 } as const;
function intParam(sig: CSignature | undefined, h: Header, i: number): boolean {
  return intKind(sig?.params[i]) && h.params[i] === "double";
}
function intResult(sig: CSignature | undefined, h: Header): boolean {
  return intKind(sig?.ret) && h.result === "double";
}
/**
 * A 64-bit C integer, a BigInt to the atom: passed and returned as its `i64`, extended by its kind
 * at the other side, as C converts an argument or a result to its type (#2153). The callee then
 * knows its high bits, which an `i128` passed whole hides from the optimizer.
 */
function bigKind(k: string | undefined): k is "i64" | "u64" {
  return k === "i64" || k === "u64";
}
function bigParam(sig: CSignature | undefined, h: Header, i: number): boolean {
  return bigKind(sig?.params[i]) && h.params[i] === "i128";
}
function bigResult(sig: CSignature | undefined, h: Header): boolean {
  return bigKind(sig?.ret) && h.result === "i128";
}
const bigExt = (k: string | undefined): string => (k === "i64" ? "sext" : "zext");
/** An atom's own parameter type: its header's, an address's or an integer's `i64`. */
function internalParam(sig: CSignature | undefined, h: Header, i: number): string {
  const t = h.params[i] as T;
  return addressParam(sig, h, i) || intParam(sig, h, i) || bigParam(sig, h, i)
    ? "i64"
    : t === "undef"
      ? "i1"
      : t;
}
function internalResult(sig: CSignature | undefined, h: Header): string {
  return h.result === "undef"
    ? "void"
    : addressResult(sig, h) || intResult(sig, h) || bigResult(sig, h)
      ? "i64"
      : h.result;
}

/** Whether a C signature is variadic (`int (const char *, ...)`): its atom takes `__va` last. */
function variadicSig(sig: CSignature): boolean {
  return /\.\.\.\)\s*$/.test(sig.spelled.replace(/\s+(?:noexcept|const|&&?)\s*$/, ""));
}

/**
 * The C entry point of an atom: its C signature, converting each argument to what the atom takes
 * and its result back. A variadic definition's makes its own `va_list` with `va_start` in its
 * frame and gives the atom its address, `__va`, which the raise reads in the target's layout
 * (#2225): 32 bytes aligned to 16 hold every target's list.
 */
function cEntry(name: string, sig: CSignature | undefined, h: Header): string | undefined {
  if (sig === undefined) return undefined;
  const variadic = variadicSig(sig);
  if (sig.params.length + (variadic ? 1 : 0) !== h.params.length) return undefined;
  if (variadic && h.params[sig.params.length] !== "double") return undefined;
  const abi = (k: string): { ty: string; ext: string } | undefined => C_ABI[k];
  const params = sig.params.map(abi);
  const ret = sig.ret === "void" ? { ty: "void", ext: "" } : abi(sig.ret);
  if (ret === undefined || params.some((p) => p === undefined)) return undefined;
  const body: string[] = [];
  let t = 0;
  const fresh = (): string => `%t${t++}`;
  const op = (text: string): string => {
    const r = fresh();
    body.push(`  ${r} = ${text}`);
    return r;
  };
  const args = sig.params.map((k, i) => {
    const want = h.params[i] as T;
    const p = `%p${i}`;
    const ty = (params[i] as { ty: string }).ty;
    if (want === "i128") {
      if (ty !== "i64") return undefined;
      if (bigParam(sig, h, i)) return `i64 ${p}`;
      return `i128 ${op(`${k === "i64" ? "sext" : "zext"} i64 ${p} to i128`)}`;
    }
    if (want !== "double") return undefined;
    if (ty === "double") return `double ${p}`;
    if (ty === "float") return `double ${op(`fpext float ${p} to double`)}`;
    if (ty === "ptr")
      return addressParam(sig, h, i)
        ? `i64 ${op(`ptrtoint ptr ${p} to i64`)}`
        : `double ${op(`uitofp i64 ${op(`ptrtoint ptr ${p} to i64`)} to double`)}`;
    const signed = k.startsWith("i");
    if (intParam(sig, h, i)) return `i64 ${op(`${signed ? "sext" : "zext"} ${ty} ${p} to i64`)}`;
    return `double ${op(`${signed ? "sitofp" : "uitofp"} ${ty} ${p} to double`)}`;
  });
  if (args.some((a) => a === undefined)) return undefined;
  if (variadic) {
    body.unshift("  %va = alloca [32 x i8], align 16", "  call void @llvm.va_start(ptr %va)");
    args.push(`double ${op(`uitofp i64 ${op("ptrtoint ptr %va to i64")} to double`)}`);
  }
  const call = `call ${internalResult(sig, h)} ${internal(name)}(${args.join(", ")})`;
  if (ret.ty === "void") {
    body.push(`  ${call}`);
    body.push("  ret void");
  } else {
    if (h.result === "undef") return undefined;
    const r = op(call);
    if (h.result === "i128") {
      if (ret.ty !== "i64") return undefined;
      body.push(`  ret i64 ${bigResult(sig, h) ? r : op(`trunc i128 ${r} to i64`)}`);
    } else if (h.result === "double") {
      if (ret.ty === "double") body.push(`  ret double ${r}`);
      else if (ret.ty === "float") body.push(`  ret float ${op(`fptrunc double ${r} to float`)}`);
      else if (ret.ty === "ptr") body.push(`  ret ptr ${op(`inttoptr i64 ${r} to ptr`)}`);
      else if (intResult(sig, h))
        // (Converted to its kind by the atom: its low bits.)
        body.push(`  ret ${ret.ty} ${op(`trunc i64 ${r} to ${ret.ty}`)}`);
      else {
        // An integer result is in its kind's range (the atom wraps it): ToInt32, then its width.
        const i = op(`call i32 @__ykc_toint32(double ${r})`);
        body.push(
          ret.ty === "i32"
            ? `  ret i32 ${i}`
            : `  ret ${ret.ty} ${op(`trunc i32 ${i} to ${ret.ty}`)}`,
        );
      }
    } else return undefined;
  }
  if (variadic) {
    const ret = body.findIndex((l) => l.startsWith("  ret "));
    body.splice(ret, 0, "  call void @llvm.va_end(ptr %va)");
  }
  const head = [
    ...sig.params.map((_, i) => {
      const p = params[i] as { ty: string; ext: string };
      return `${p.ty}${p.ext === "" ? "" : ` ${p.ext}`} %p${i}`;
    }),
    ...(variadic ? ["..."] : []),
  ].join(", ");
  return [
    `define ${ret.ext === "" ? "" : `${ret.ext} `}${ret.ty} ${external(name)}(${head}) ${FREESTANDING} {`,
    ...body,
    "}",
    "",
  ].join("\n");
}

/**
 * The integer helpers, written out: a native libm is no part of a freestanding program (`frem`,
 * `llvm.trunc` and `llvm.floor` can be calls of it).
 * - `__ykc_toint64`: a double's integer part modulo 2^64 (NaN and the infinities 0), from its bits
 *   where it is 2^63 or more, a branch to that from the conversion (not both computed and one
 *   selected: `(int32_t)d` of a number below 2^31, raised as `d | 0`, is the conversion alone);
 * - `__ykc_toint32`: ToInt32 (ECMA-262 7.1.6), the same modulo 2^32;
 * - `__ykc_trunc`, `__ykc_floor`: Math.trunc and Math.floor, -0 and NaN kept.
 */
const HELPERS = [
  "define internal i64 @__ykc_toint64(double %x) alwaysinline nounwind {",
  "  %a = call double @llvm.fabs.f64(double %x)",
  "  %small = fcmp olt double %a, 0x43E0000000000000",
  "  br i1 %small, label %fast, label %slow",
  "fast:",
  "  %s = fptosi double %x to i64",
  "  br label %done",
  "slow:",
  "  %b = bitcast double %x to i64",
  "  %e0 = lshr i64 %b, 52",
  "  %e = and i64 %e0, 2047",
  "  %m0 = and i64 %b, 4503599627370495",
  "  %m = or i64 %m0, 4503599627370496",
  "  %sh = sub i64 %e, 1075",
  "  %over = icmp uge i64 %sh, 64",
  "  %shc = and i64 %sh, 63",
  "  %v0 = shl i64 %m, %shc",
  "  %v = select i1 %over, i64 0, i64 %v0",
  "  %neg = icmp slt i64 %b, 0",
  "  %nv = sub i64 0, %v",
  "  %l = select i1 %neg, i64 %nv, i64 %v",
  "  br label %done",
  "done:",
  "  %r = phi i64 [ %s, %fast ], [ %l, %slow ]",
  "  ret i64 %r",
  "}",
  "define internal i32 @__ykc_toint32(double %x) alwaysinline nounwind {",
  "  %w = call i64 @__ykc_toint64(double %x)",
  "  %t = trunc i64 %w to i32",
  "  ret i32 %t",
  "}",
  "define internal double @__ykc_trunc(double %x) alwaysinline nounwind {",
  "  %a = call double @llvm.fabs.f64(double %x)",
  "  %int = fcmp olt double %a, 0x4330000000000000",
  "  %i = fptosi double %x to i64",
  "  %f = sitofp i64 %i to double",
  "  %z = call double @llvm.copysign.f64(double %f, double %x)",
  "  %r = select i1 %int, double %z, double %x",
  "  ret double %r",
  "}",
  "define internal double @__ykc_floor(double %x) alwaysinline nounwind {",
  "  %t = call double @__ykc_trunc(double %x)",
  "  %up = fcmp ogt double %t, %x",
  "  %d = fsub double %t, 1.0",
  "  %r = select i1 %up, double %d, double %t",
  "  ret double %r",
  "}",
  // BigInt(x): an integer below 2^127 as is; a wider one as its low 128 bits, which is all a
  // wider BigInt keeps here; anything else throws (a RangeError in JavaScript).
  "define internal i128 @__ykc_numtobig(double %x) nounwind {",
  "entry:",
  "  %t = call double @__ykc_trunc(double %x)",
  "  %int = fcmp oeq double %t, %x",
  "  %a = call double @llvm.fabs.f64(double %x)",
  "  %fin = fcmp one double %a, 0x7FF0000000000000",
  "  %ok = and i1 %int, %fin",
  "  br i1 %ok, label %go, label %bad",
  "bad:",
  "  call void @llvm.trap()",
  "  unreachable",
  "go:",
  "  %small = fcmp olt double %a, 0x43E0000000000000",
  "  %s0 = fptosi double %x to i64",
  "  %s = sext i64 %s0 to i128",
  "  %b = bitcast double %x to i64",
  "  %e0 = lshr i64 %b, 52",
  "  %e = and i64 %e0, 2047",
  "  %m0 = and i64 %b, 4503599627370495",
  "  %m1 = or i64 %m0, 4503599627370496",
  "  %m = zext i64 %m1 to i128",
  "  %sh = sub i64 %e, 1075",
  "  %over = icmp uge i64 %sh, 128",
  "  %shc0 = and i64 %sh, 127",
  "  %shc = zext i64 %shc0 to i128",
  "  %v0 = shl i128 %m, %shc",
  "  %v = select i1 %over, i128 0, i128 %v0",
  "  %neg = icmp slt i64 %b, 0",
  "  %nv = sub i128 0, %v",
  "  %l = select i1 %neg, i128 %nv, i128 %v",
  "  %r = select i1 %small, i128 %s, i128 %l",
  "  ret i128 %r",
  "}",
  // Number(x) of a BigInt: one that fits 64 bits by a conversion; a wider one by its top 64
  // bits, the rest folded into the lowest so that it rounds as the whole value does, scaled.
  "define internal double @__ykc_bigtof64(i128 %x) nounwind {",
  "  %lo = trunc i128 %x to i64",
  "  %sx = sext i64 %lo to i128",
  "  %fits = icmp eq i128 %sx, %x",
  "  %small = sitofp i64 %lo to double",
  "  %neg = icmp slt i128 %x, 0",
  "  %nx = sub i128 0, %x",
  "  %u = select i1 %neg, i128 %nx, i128 %x",
  "  %lz = call i128 @llvm.ctlz.i128(i128 %u, i1 false)",
  "  %n = shl i128 %u, %lz",
  "  %h0 = lshr i128 %n, 64",
  "  %h = trunc i128 %h0 to i64",
  "  %l = trunc i128 %n to i64",
  "  %st = icmp ne i64 %l, 0",
  "  %stz = zext i1 %st to i64",
  "  %top = or i64 %h, %stz",
  "  %f = uitofp i64 %top to double",
  "  %lz64 = trunc i128 %lz to i64",
  "  %k = sub i64 1087, %lz64",
  "  %pb = shl i64 %k, 52",
  "  %p = bitcast i64 %pb to double",
  "  %m = fmul double %f, %p",
  "  %ng = fneg double %m",
  "  %big = select i1 %neg, double %ng, double %m",
  "  %r = select i1 %fits, double %small, double %big",
  "  ret double %r",
  "}",
  "declare i128 @llvm.ctlz.i128(i128, i1)",
  "declare void @llvm.trap()",
  "declare double @llvm.fabs.f64(double)",
  "declare double @llvm.copysign.f64(double, double)",
].join("\n");

/** One atom lowered: its function's text, and the atoms it calls. */
function lowerAtom(name: string, atom: RaisedCAtom, shared: Shared): Lowered {
  const header = shared.headers.get(name) as Header;
  // Each call through a pointer is named by its place in the text (`__ykFnAt_<k>`), which is
  // the order of its signature in `calls.indirect`.
  let site = 0;
  // A pointer read from memory is a 64-bit word made a number (`__ykBigToF64`), which the raise
  // marks by its place in the text: such a number is an address, as a pointer parameter's is.
  let conversion = 0;
  const sited = atom.source
    .replace(/\b__ykFnAt\(/g, () => `__ykFnAt_${site++}(`)
    .replace(/\b__ykBigToF64\(/g, () =>
      atom.pointerConversions?.[conversion++] === true ? "__ykBigToAddr(" : "__ykBigToF64(",
    );
  let lifted: DucGraph;
  try {
    lifted = liftAtom(sited);
  } catch (e) {
    throw new CLoweringError(`it does not lift: ${(e as Error).message}`);
  }
  const source = ecmaScriptView(lifted);
  if (source.mode !== undefined) throw new CLoweringError(`an ${source.mode} function`);
  // A function has one result or none: a void function, or one whose end is never reached (a
  // C function that ends by calling exit; that its end were reached is C's undefined behavior).
  if (source.obs.length > 1) throw new CLoweringError("a function has one result");
  const { graph: g, after } = loweringView(source);
  const owners = joinOwners(g);
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const alias = new Map<ValueId, ValueId>();
  for (const loop of g.nodes.filter((n) => n.kind === "loop")) {
    const rec = loop.loop;
    if (rec === undefined) throw new CLoweringError(`the opaque loop ${loop.label ?? ""}`);
    if (rec.iterate !== undefined) throw new CLoweringError("an iteration");
    if (rec.cond === undefined) throw new CLoweringError("a loop with no condition");
    rec.invariant.forEach((v, j) => alias.set(v, loop.inputs[rec.carry.length + j] as ValueId));
  }
  const resolve = (v: ValueId): ValueId => {
    const a = alias.get(v);
    return a === undefined ? v : resolve(a);
  };
  const planner = scopePlanner(g, owners, resolve, (m) => new CLoweringError(m), after);
  const record = shared.recordOf(name);

  // What each free name is: a leaf, another atom, Math's or Number's member, a constant.
  const machine = new Map<ValueId, string>();
  const leafOf = new Map<ValueId, string>();
  const atomOf = new Map<ValueId, string>();
  const platform = new Map<ValueId, string>();
  const fnAtOf = new Map<ValueId, CSignature>();
  const externOf = new Map<ValueId, { name: string; sig: CSignature }>();
  for (const n of g.nodes) {
    if (n.kind !== "diamond-source") continue;
    const sym = n.diamond?.symbol ?? "";
    const v = n.outputs[0] as ValueId;
    if (n.diamond?.reason === "free-identifier" && LEAVES.has(sym)) leafOf.set(v, sym);
    else if (n.diamond?.reason === "free-identifier" && /^__ykFnAt_\d+$/.test(sym)) {
      const sig = atom.calls?.indirect?.[Number(sym.slice("__ykFnAt_".length))];
      if (sig === undefined)
        throw new CLoweringError("a call through a function pointer of a type not known");
      fnAtOf.set(v, sig);
    } else if (n.diamond?.reason === "free-identifier" && sym === "__ykFnAt")
      throw new CLoweringError("a function pointer not called");
    else if (n.diamond?.reason === "free-identifier" && sym.startsWith("__yk"))
      throw new CLoweringError(`the leaf ${sym} is not lowered freestanding`);
    else if (n.diamond?.reason === "free-identifier" && shared.atoms.has(sym)) atomOf.set(v, sym);
    else if (
      n.diamond?.reason === "platform-primitive" &&
      ["Math", "Number", "Infinity", "NaN", "Error"].includes(sym)
    )
      platform.set(v, sym);
    // (Its own entries: a C function named `constructor` is no machine external, #1667.)
    else if (n.diamond?.reason === "free-identifier" && Object.hasOwn(MACHINE, sym))
      machine.set(v, sym);
    else if (n.diamond?.reason === "free-identifier" && atom.calls?.externals?.[sym] !== undefined)
      externOf.set(v, { name: sym, sig: atom.calls.externals[sym] as CSignature });
    else if (n.diamond?.reason === "free-identifier")
      throw new CLoweringError(`it calls ${sym}, which nothing raised defines`);
    else throw new CLoweringError(`"${sym}" is not raised C's`);
  }
  const memberOf = (v: ValueId): { of: string; name: string } | undefined => {
    const p = producer.get(resolve(v));
    if (p?.kind !== "op" || !/^\.\w+$/.test(p.label ?? "")) return undefined;
    const of = platform.get(resolve(p.inputs[0] as ValueId));
    return of === undefined ? undefined : { of, name: (p.label as string).slice(1) };
  };
  const calleeOf = (n: DucNode): ValueId => resolve(n.inputs[0] as ValueId);
  /** What a call at the C calling convention calls: an external by its name, or the address a
   * function pointer (`__ykFnAt_<k>(addr)`) holds. */
  const cCallee = (callee: ValueId): CCallee | undefined => {
    const e = externOf.get(callee);
    if (e !== undefined) return e;
    const p = producer.get(resolve(callee));
    if (p?.label !== "CallExpression") return undefined;
    const sig = fnAtOf.get(resolve(p.inputs[0] as ValueId));
    const addr = p.inputs[1];
    if (sig === undefined || addr === undefined) return undefined;
    return { sig, addr: resolve(addr) };
  };
  const literalOf = (v: ValueId): string | undefined => {
    const p = producer.get(resolve(v));
    return p?.kind === "literal-source" ? p.label : undefined;
  };
  const isUndefinedLiteral = (l: string | undefined): boolean =>
    l === "undefined" || l === "Uninitialized";
  const numberLiteral = (l: string): number | undefined => {
    if (/^-?(0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|[\d_]*\.?[\d_]+([eE][+-]?\d+)?)$/.test(l))
      return Number(l.replace(/_/g, ""));
    return undefined;
  };
  const bigintLiteral = (l: string): bigint | undefined =>
    /^-?(0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|[\d_]+)n$/.test(l)
      ? BigInt(l.slice(0, -1).replace(/_/g, ""))
      : undefined;

  // ---- Local tables (`const t = [..]; t[i]`): an array is one block of the frame, whatever
  // version of it (`[]=` makes one, a loop carries one) a read or write names. ----
  const loopOfCarry = new Map<ValueId, { node: DucNode; i: number }>();
  const loopOfOutput = new Map<ValueId, { node: DucNode; i: number }>();
  for (const n of g.nodes)
    if (n.kind === "loop")
      (n.loop as DucLoop).carry.forEach((c, i) => {
        loopOfCarry.set(c, { node: n, i });
        loopOfOutput.set(n.outputs[i] as ValueId, { node: n, i });
      });
  const roots = new Map<ValueId, ValueId | null>();
  /** The array literal an array value is a version of; null when it is none, or several. */
  const rootOf = (v0: ValueId): ValueId | null => {
    const v = resolve(v0);
    if (roots.has(v)) return roots.get(v) as ValueId | null;
    roots.set(v, null);
    const p = producer.get(v);
    const both = (a: ValueId, b: ValueId): ValueId | null => {
      const ra = rootOf(a);
      const rb = rootOf(b);
      if (ra === null) return rb;
      if (rb === null || ra === rb) return ra;
      throw new CLoweringError("an array value that is one of two tables");
    };
    let r: ValueId | null = null;
    if (p?.label === "ArrayLiteral") r = v;
    else if (p?.label === "[]=") r = rootOf(p.inputs[0] as ValueId);
    else if (p?.kind === "sel") r = both(p.inputs[1] as ValueId, p.inputs[2] as ValueId);
    else if (loopOfCarry.has(v) || loopOfOutput.has(v)) {
      const { node, i } = (loopOfCarry.get(v) ?? loopOfOutput.get(v)) as {
        node: DucNode;
        i: number;
      };
      r = both(node.inputs[i] as ValueId, (node.loop as DucLoop).next[i] as ValueId);
    }
    roots.set(v, r);
    return r;
  };
  /** The tables a `[]=` writes. */
  let writtenTables: Set<ValueId | null> | undefined;
  const isWritten = (root: ValueId): boolean => {
    writtenTables ??= new Set(
      g.nodes.filter((n) => n.label === "[]=").map((n) => rootOf(n.inputs[0] as ValueId)),
    );
    return writtenTables.has(root);
  };
  /**
   * A written table's local array, its elements a number each (C's `yk *pieces[17]`, never
   * constant data nor a grid's row): what may be in it, its literal's and every `[]=`'s values.
   * An element read of it is an address where each of those is (or the null pointer), and an
   * integer where each is, as a variable is. Null where a table is not one.
   */
  let tableValues: Map<ValueId, ValueId[]> | undefined;
  const localTableAt = (array: ValueId): ValueId[] | null => {
    if (tableValues === undefined) {
      tableValues = new Map();
      for (const n of g.nodes) {
        if (n.label === "ArrayLiteral" && n.outputs[0] !== undefined) {
          const root = resolve(n.outputs[0] as ValueId);
          const vs = tableValues.get(root) ?? [];
          vs.push(...(n.inputs as ValueId[]).map(resolve));
          tableValues.set(root, vs);
        } else if (n.label === "[]=") {
          const root = rootOf(n.inputs[0] as ValueId);
          if (root === null) continue;
          const vs = tableValues.get(root) ?? [];
          vs.push(resolve(n.inputs[2] as ValueId));
          tableValues.set(root, vs);
        }
      }
    }
    if (rowOf(array) !== null) return null;
    const root = rootOf(array);
    if (root === null || !isWritten(root) || gridOf(root) !== null) return null;
    if (producer.get(root)?.label !== "ArrayLiteral") return null;
    return tableValues.get(root) ?? null;
  };
  /**
   * A table of tables (`[[a, b], [c, d]]`), read only: its rows' roots, each an array literal of
   * one length, never written. Null where it is not one.
   */
  const grids = new Map<ValueId, { rows: ValueId[]; length: number } | null>();
  const gridOf = (root: ValueId): { rows: ValueId[]; length: number } | null => {
    if (grids.has(root)) return grids.get(root) as { rows: ValueId[]; length: number } | null;
    const p = producer.get(root);
    let grid: { rows: ValueId[]; length: number } | null = null;
    if (p?.label === "ArrayLiteral" && p.inputs.length > 0 && !isWritten(root)) {
      const rows = (p.inputs as ValueId[]).map((v) => resolve(v));
      const lits = rows.map((v) => producer.get(v));
      const length = lits[0]?.inputs.length ?? 0;
      if (
        length > 0 &&
        lits.every((l) => l?.label === "ArrayLiteral" && l.inputs.length === length) &&
        rows.every((v) => rootOf(v) === v && !isWritten(v))
      )
        grid = { rows, length };
    }
    grids.set(root, grid);
    return grid;
  };
  /** A row of a grid read by index (`grid[s]`): the grid's root and the index. */
  const rowOf = (v: ValueId): { grid: ValueId; index: ValueId } | null => {
    const p = producer.get(resolve(v));
    if (p?.label !== "ElementAccess") return null;
    const root = rootOf(p.inputs[0] as ValueId);
    return root !== null && gridOf(root) !== null
      ? { grid: root, index: p.inputs[1] as ValueId }
      : null;
  };
  /** A grid's element type and bits: its rows' (one type for all). */
  const gridElems = (grid: ValueId): { t: T | undefined; bits: number } => {
    let t: T | undefined;
    let bits = 0;
    for (const r of (gridOf(grid) as { rows: ValueId[] }).rows) {
      const e = elems.get(r);
      if (e?.t === undefined) return { t: undefined, bits: 0 };
      t = join(t, e.t, "a table's rows");
      bits = Math.max(bits, e.bits);
    }
    return { t, bits };
  };
  const elems = new Map<ValueId, { t: T | undefined; bits: number }>();

  // ---- Types, and each BigInt's (and integral number's) bits: to a fixed point. ----
  const types = new Map<ValueId, T>();
  const bits = new Map<ValueId, number>();
  const paramKinds = atom.signature?.params;
  const params = g.nodes
    .filter((n) => n.kind === "param-source")
    .sort((a, b) => paramIndex(a.label) - paramIndex(b.label));
  if (params.length !== header.params.length)
    throw new CLoweringError("its declaration and its graph have different parameter counts");
  const join = (a: T | undefined, b: T | undefined, what: string): T | undefined => {
    if (a === undefined || a === "undef") return b ?? a;
    if (b === undefined || b === "undef") return a;
    if (a !== b) throw new CLoweringError(`${what} is a ${a} on one path and a ${b} on another`);
    return a;
  };
  const typeOfValue = (v: ValueId): T | undefined => {
    const r = resolve(v);
    const l = literalOf(r);
    if (l !== undefined) {
      if (l === "true" || l === "false") return "i1";
      if (isUndefinedLiteral(l)) return "undef";
      if (bigintLiteral(l) !== undefined) return "i128";
      if (numberLiteral(l) !== undefined) return "double";
      return undefined; // a string: only a leaf's argument
    }
    const p = platform.get(r);
    if (p === "Infinity" || p === "NaN") return "double";
    return types.get(r);
  };
  const bitsOfValue = (v: ValueId): number => {
    const r = resolve(v);
    const l = literalOf(r);
    if (l !== undefined) {
      const b = bigintLiteral(l);
      if (b !== undefined) return bitsOf(b);
      const n = numberLiteral(l);
      if (n !== undefined && Number.isInteger(n) && Math.abs(n) < 2 ** 53) return bitsOf(BigInt(n));
      if (l === "true" || l === "false") return 1;
      if (isUndefinedLiteral(l)) return 0;
      return UNKNOWN;
    }
    return bits.get(r) ?? 0;
  };
  const leafResult: Readonly<Record<string, [T, number]>> = {
    __ykU64: ["i128", 65],
    __ykI64: ["i128", 64],
    __ykNumToBig: ["i128", 0],
    __ykBigToF64: ["double", UNKNOWN],
    __ykBigToAddr: ["double", 65],
    __ykBigToU32: ["double", 33],
    __ykBigToI32: ["double", 32],
    __ykI32Mul: ["double", 32],
    __ykF64ToI64: ["i128", 64],
    __ykF32: ["double", UNKNOWN],
    __ykF64Bits: ["i128", 65],
    __ykF64FromBits: ["double", UNKNOWN],
    __ykLoad8: ["double", 9],
    __ykLoad16: ["double", 17],
    __ykLoad32: ["double", 33],
    __ykLoad64: ["i128", 65],
    __ykLoadF64: ["double", UNKNOWN],
    __ykLoadF32: ["double", UNKNOWN],
    __ykAlloc: ["double", 65],
    __ykFree: ["undef", 0],
    __ykData: ["double", 65],
    __ykStatic: ["double", 65],
    __ykFnAddr: ["double", 65],
  };
  const resultOf = (n: DucNode): [T | undefined, number] => {
    const lbl = n.label ?? "";
    const ins = (n.inputs as ValueId[]).map(resolve);
    const t = (i: number): T | undefined => typeOfValue(ins[i] as ValueId);
    const b = (i: number): number => bitsOfValue(ins[i] as ValueId);
    if (n.kind === "sel") {
      const ty = join(t(1), t(2), "a select's value");
      return [ty, Math.max(b(1), b(2))];
    }
    if (lbl === "CallExpression") {
      const callee = ins[0] as ValueId;
      const leaf = leafOf.get(callee);
      if (leaf !== undefined) {
        // A store's value is the value stored.
        if (STORES[leaf] !== undefined) return [t(2), b(2)];
        if (leaf === "__ykNumToBig") return ["i128", b(1)];
        return leafResult[leaf] ?? [undefined, 0];
      }
      const mach = machine.get(callee);
      // An ILP32 target's `yk_sys` takes and gives a 32-bit long: a number in raised C.
      if (mach === "yk_sys" && shared.pointerBytes === 4) return ["double", 32];
      if (mach !== undefined) return (MACHINE[mach] as MachineExternal).result;
      // A function pointer is no value: only the call of it is.
      if (fnAtOf.has(callee)) return ["undef", 0];
      const sig = cCallee(callee)?.sig;
      if (sig !== undefined) return cResult(sig.ret);
      const target = atomOf.get(callee);
      if (target !== undefined) {
        const h = shared.headers.get(target);
        if (h === undefined) return ["undef", 0];
        const k = shared.atoms.get(target)?.signature?.ret;
        return [h.result, KIND_BITS[k ?? ""] ?? (h.result === "i128" ? 128 : UNKNOWN)];
      }
      const m = memberOf(callee);
      if (m?.of === "Math" && m.name === "clz32") return ["double", 7];
      if (m?.of === "Number" && m.name === "isFinite") return ["i1", 1];
      if (m?.of === "Math") return ["double", UNKNOWN];
      return [undefined, 0];
    }
    if (lbl === "NewExpression" || lbl === "throw") return ["undef", 0];
    if (/^\.\w+$/.test(lbl)) return ["undef", 0];
    if (lbl === ",") return [t(ins.length - 1), b(ins.length - 1)];
    if (lbl === "ArrayLiteral" || lbl === "[]=") {
      const out = n.outputs[0] as ValueId;
      const root = rootOf(out);
      if (root !== null) {
        const e = elems.get(root) ?? { t: undefined, bits: 0 };
        const written = lbl === "[]=" ? [ins[2] as ValueId] : ins;
        let t2 = e.t;
        let b2 = e.bits;
        for (const w of written) {
          t2 = join(t2, typeOfValue(w), "a table's element");
          b2 = Math.max(b2, bitsOfValue(w));
        }
        elems.set(root, { t: t2, bits: b2 });
      }
      return ["undef", 0];
    }
    if (lbl === "ElementAccess") {
      const row = rowOf(ins[0] as ValueId);
      if (row !== null) {
        const e = gridElems(row.grid);
        return [e.t, e.bits];
      }
      const root = rootOf(ins[0] as ValueId);
      if (root === null) throw new CLoweringError("an element of a value not a local table");
      // (A row of a grid: no value of its own; its elements are read through it.)
      if (gridOf(root) !== null) return ["undef", 0];
      const e = elems.get(root);
      return [e?.t, e?.bits ?? 0];
    }
    if (ins.length === 2 && COMPARE_F[lbl] !== undefined) return ["i1", 1];
    if (lbl === "!") return ["i1", 1];
    if (lbl === "&&" || lbl === "||") return [join(t(0), t(1), `"${lbl}"`), Math.max(b(0), b(1))];
    const ta = t(0);
    // (An operand whose type is not known yet: the next round.)
    if (ta === undefined || (ins.length > 1 && t(1) === undefined)) return [undefined, 0];
    if (ta === "i128" || t(1) === "i128") {
      const [x, y] = [b(0), b(1)];
      switch (ins.length === 1 ? `u${lbl}` : lbl) {
        case "+":
        case "-":
          return ["i128", Math.max(x, y) + 1];
        case "*":
          return ["i128", x + y];
        case "<<": {
          const k = literalShift(ins[1] as ValueId);
          return ["i128", k === undefined ? UNKNOWN : x + k];
        }
        case "&":
        case "|":
        case "^":
        case ">>":
        case "/":
        case "%":
          return ["i128", Math.max(x, y)];
        case "u-":
          return ["i128", x + 1];
        case "u~":
          return ["i128", x];
        default:
          return [undefined, 0];
      }
    }
    // Numbers: the integer operators' results are 32-bit, `>>>`'s unsigned.
    switch (ins.length === 1 ? `u${lbl}` : lbl) {
      case "|":
      case "&":
      case "^":
      case "<<":
      case ">>":
      case "u~":
        return ["double", 32];
      case ">>>":
        return ["double", 33];
      case "+":
      case "-":
        return ["double", Math.max(b(0), b(1)) + 1];
      case "*":
        return ["double", b(0) + b(1)];
      case "u-":
      case "u+":
        return ["double", b(0) + 1];
      default:
        return ["double", UNKNOWN];
    }
  };
  /** A BigInt shift's amount, where it is a literal (or a literal number made a BigInt). */
  const literalShift = (v: ValueId): number | undefined => {
    const l = literalOf(v);
    const b = l === undefined ? undefined : bigintLiteral(l);
    if (b !== undefined) return Number(b);
    const p = producer.get(resolve(v));
    if (
      p?.label === "CallExpression" &&
      leafOf.get(resolve(p.inputs[0] as ValueId)) === "__ykNumToBig"
    ) {
      const a = literalOf(p.inputs[1] as ValueId);
      const n = a === undefined ? undefined : numberLiteral(a);
      if (n !== undefined && Number.isInteger(n)) return n;
    }
    return undefined;
  };
  params.forEach((p, i) => {
    const v = p.outputs[0] as ValueId;
    types.set(v, header.params[i] as T);
    const k = paramKinds?.[i];
    bits.set(v, KIND_BITS[k ?? ""] ?? (header.params[i] === "i128" ? 128 : UNKNOWN));
  });
  const growths = new Map<ValueId, number>();
  for (let round = 0, changed = true; changed; round++) {
    if (round > 256) throw new CLoweringError("its types do not settle");
    changed = false;
    const update = (v: ValueId, t: T | undefined, b: number): void => {
      if (t === undefined) return;
      const was = types.get(v);
      const now = join(was, t, `value ${v}`) as T;
      const old = bits.get(v) ?? 0;
      // (A width a loop grows each time round is not known: one that has grown many times is
      // widened at once.)
      const grown = b > old ? (growths.get(v) ?? 0) + 1 : (growths.get(v) ?? 0);
      growths.set(v, grown);
      const nb = grown > 8 && b > old ? UNKNOWN : Math.min(Math.max(old, b), UNKNOWN);
      if (now !== was || nb !== old) {
        types.set(v, now);
        bits.set(v, nb);
        changed = true;
      }
    };
    for (const n of g.nodes) {
      if (n.kind === "op" || n.kind === "sel") {
        const [t, b] = resultOf(n);
        if (n.outputs[0] !== undefined) update(n.outputs[0] as ValueId, t, b);
      }
      // A branch's joins: either side's value.
      const owner = owners.get(n.id);
      if (owner !== undefined && n.kind !== "sel") {
        const ins = n.inputs as ValueId[];
        const t = join(typeOfValue(ins[1] as ValueId), typeOfValue(ins[2] as ValueId), "a join");
        update(
          n.outputs[0] as ValueId,
          t,
          Math.max(bitsOfValue(ins[1] as ValueId), bitsOfValue(ins[2] as ValueId)),
        );
      }
      if (n.kind === "loop") {
        const rec = n.loop as DucLoop;
        rec.carry.forEach((c, i) => {
          const init = n.inputs[i] as ValueId;
          const next = rec.next[i] as ValueId;
          const t = join(typeOfValue(init), typeOfValue(next), "a loop's variable");
          const b = Math.max(bitsOfValue(init), bitsOfValue(next));
          update(c, t, b);
          update(n.outputs[i] as ValueId, t, b);
        });
      }
    }
  }

  // ---- Addresses: the numbers that are C's pointers, carried as integers (#2153). ----
  // A number is a double, and an address in one is exact; but the native runtime's collector finds
  // what is live by the words on the stack and in registers that are heap addresses, and a double's
  // bits are not its value's. So a number known to be an address lives as an `i64` (its value,
  // signed: an address is below 2^63), and is a double only where a use reads it as a number.
  // Known: a frame, constant data, a static, a function's address, a parameter or a call's result
  // whose C type is a pointer (or a record, its address); an address plus or minus a number, which
  // is C's pointer arithmetic, by an integer; and a variable, a join or a select every source of
  // which is one (or the null pointer, 0).
  const seeds = new Set<ValueId>();
  /** Where an address may come from: its sources, and how they make it. */
  const derived = new Map<ValueId, { how: "+" | "-" | "all"; from: ValueId[] }>();
  params.forEach((p, i) => {
    if (paramKinds?.[i] === "ptr") seeds.add(p.outputs[0] as ValueId);
  });
  const ADDRESS_LEAVES = new Set([
    "__ykAlloc",
    "__ykData",
    "__ykStatic",
    "__ykFnAddr",
    "__ykBigToAddr",
  ]);
  for (const n of g.nodes) {
    // (A loop's carries, each by its own type: its first output's need not be a number.)
    if (n.kind === "loop") {
      const rec = n.loop as DucLoop;
      rec.carry.forEach((c, i) => {
        const from = [resolve(n.inputs[i] as ValueId), resolve(rec.next[i] as ValueId)];
        if (types.get(c) === "double") derived.set(c, { how: "all", from });
        const o = n.outputs[i] as ValueId;
        if (types.get(o) === "double") derived.set(o, { how: "all", from: [c] });
      });
      continue;
    }
    const out = n.outputs[0] as ValueId | undefined;
    if (out === undefined || types.get(out) !== "double") continue;
    const ins = (n.inputs as ValueId[]).map(resolve);
    const lbl = n.label ?? "";
    if (n.kind === "sel") derived.set(out, { how: "all", from: [ins[1], ins[2]] as ValueId[] });
    else if (owners.get(n.id) !== undefined)
      derived.set(out, { how: "all", from: [ins[1], ins[2]] as ValueId[] });
    else if (n.kind === "op" && lbl === "CallExpression") {
      const callee = ins[0] as ValueId;
      const leaf = leafOf.get(callee);
      const target = atomOf.get(callee);
      if (
        (leaf !== undefined && ADDRESS_LEAVES.has(leaf)) ||
        machine.get(callee) === "__builtin_frame_address" ||
        (leaf === undefined && cCallee(callee)?.sig.ret === "ptr") ||
        (target !== undefined &&
          ["ptr", "rec"].includes(shared.atoms.get(target)?.signature?.ret ?? ""))
      )
        seeds.add(out);
    } else if (n.kind === "op" && (lbl === "+" || lbl === "-") && ins.length === 2)
      derived.set(out, { how: lbl, from: ins });
    else if (n.kind === "op" && lbl === ",")
      derived.set(out, { how: "all", from: [ins[ins.length - 1] as ValueId] });
    else if (n.kind === "op" && lbl === "ElementAccess") {
      const from = localTableAt(ins[0] as ValueId);
      if (from !== null) derived.set(out, { how: "all", from });
    }
  }
  /** The numbers that are addresses: those a seed reaches, less those a source of is not one. */
  const addrs = new Set<ValueId>(seeds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [v, d] of derived)
      if (!addrs.has(v) && d.from.some((x) => addrs.has(x))) {
        addrs.add(v);
        grew = true;
      }
  }
  const nullPointer = (v: ValueId): boolean => {
    const l = literalOf(v);
    return (l !== undefined && numberLiteral(l) === 0) || typeOfValue(v) === "undef";
  };
  for (let shrank = true; shrank; ) {
    shrank = false;
    for (const v of [...addrs]) {
      const d = derived.get(v);
      if (seeds.has(v) || d === undefined) continue;
      const [a, b] = d.from as [ValueId, ValueId];
      // (An address plus or minus a number is C's pointer arithmetic: the number is an integer.)
      const ok =
        d.how === "+"
          ? addrs.has(a) !== addrs.has(b)
          : d.how === "-"
            ? addrs.has(a) && !addrs.has(b)
            : d.from.every((x) => addrs.has(x) || nullPointer(x));
      if (!ok) {
        addrs.delete(v);
        shrank = true;
      }
    }
  }

  /** A number the graph makes of literals alone by JavaScript's integer operators, `+` and `-`, or none. */
  const foldedNumber = (v0: ValueId, depth = 0): number | undefined => {
    const v = resolve(v0);
    const l = literalOf(v);
    if (l !== undefined) return numberLiteral(l);
    const p = producer.get(v);
    if (p === undefined || p.kind !== "op" || depth > 8) return undefined;
    const xs = (p.inputs as ValueId[]).map((x) => foldedNumber(x, depth + 1));
    if (xs.some((x) => x === undefined)) return undefined;
    const [a, b] = xs as [number, number];
    switch (xs.length === 1 ? `u${p.label}` : p.label) {
      case "+":
        return a + b;
      case "-":
        return a - b;
      case ">>>":
        return a >>> b;
      case ">>":
        return a >> b;
      case "<<":
        return a << b;
      case "|":
        return a | b;
      case "&":
        return a & b;
      case "^":
        return a ^ b;
      case "u~":
        return ~a;
      default:
        return undefined;
    }
  };
  // ---- Integers: the numbers that are C's integers, carried as integers (#2153). ----
  // Raised C keeps an `int` in range by `| 0`, `>>> 0` and `__ykI32Mul`, so most of its numbers
  // are integers: as doubles, each bitwise operation is a ToInt32 of both operands and a
  // conversion back, and a loop's counter is compared as a double. A number the graph proves an
  // integer lives as an `i64` (its value), as an address does, and is a double only where a use
  // reads it as a number. Proven: a bitwise operation's result, `__ykI32Mul`'s, a narrow load's;
  // the sum or difference of two such, below 2^53 by its bits (exact in 64 bits, and never -0); and
  // a variable, a join, a select or a sequence every source of which is one or an integer literal.
  // a product of one such by a positive integer literal (never -0). Not another product, a negation
  // (both can be -0), a quotient, a parameter or another call's result.
  /**
   * A table of integer constants nothing writes (C's `static const` array of an integer kind,
   * raised as a local table of `(16 >>> 0)`s): its elements, and the machine type that holds them
   * (`i32`, extended as its values have it, where they fit; else `i64`). Null where a table is not
   * one. Its element is an integer, read as one.
   */
  const intTables = new Map<ValueId, IntTable | null>();
  const intTableOf = (root: ValueId): IntTable | null => {
    if (intTables.has(root)) return intTables.get(root) as IntTable | null;
    const p = producer.get(root);
    let r: IntTable | null = null;
    if (
      p?.label === "ArrayLiteral" &&
      p.inputs.length > 0 &&
      !isWritten(root) &&
      gridOf(root) === null &&
      elems.get(root)?.t === "double"
    ) {
      const items = (p.inputs as ValueId[]).map((v) => {
        const n = foldedNumber(v);
        return n !== undefined && Number.isInteger(n) && Math.abs(n) < 2 ** 53 && !Object.is(n, -0)
          ? BigInt(n)
          : undefined;
      });
      if (items.every((x) => x !== undefined)) {
        const xs = items as bigint[];
        const within = (lo: bigint, hi: bigint): boolean => xs.every((x) => x >= lo && x < hi);
        r = within(0n, 2n ** 32n)
          ? { items: xs, ty: "i32", ext: "zext" }
          : within(-(2n ** 31n), 2n ** 31n)
            ? { items: xs, ty: "i32", ext: "sext" }
            : { items: xs, ty: "i64", ext: undefined };
      }
    }
    intTables.set(root, r);
    return r;
  };
  /** The integer table an element is read from, or null. */
  const intTableAt = (array: ValueId): IntTable | null => {
    if (rowOf(array) !== null) return null;
    const root = rootOf(array);
    return root === null ? null : intTableOf(root);
  };
  const INT_LEAVES = new Set(["__ykI32Mul", "__ykBigToU32", "__ykBigToI32"]);
  const INT_OPS = new Set(["|", "&", "^", "<<", ">>", ">>>", "~"]);
  const intLiteral = (v: ValueId): bigint | undefined => {
    const n = numberLiteral(literalOf(resolve(v)) ?? "");
    return n !== undefined && Number.isInteger(n) && Math.abs(n) < 2 ** 53 && !Object.is(n, -0)
      ? BigInt(n)
      : undefined;
  };
  const intSeeds = new Set<ValueId>();
  const intDerived = new Map<ValueId, ValueId[]>();
  for (const n of g.nodes) {
    const out = n.outputs[0] as ValueId | undefined;
    const ins = (n.inputs as ValueId[]).map(resolve);
    const lbl = n.label ?? "";
    if (n.kind === "loop") {
      const rec = n.loop as DucLoop;
      rec.carry.forEach((c, i) => {
        if (types.get(c) === "double")
          intDerived.set(c, [resolve(n.inputs[i] as ValueId), resolve(rec.next[i] as ValueId)]);
        const o = n.outputs[i] as ValueId;
        if (types.get(o) === "double") intDerived.set(o, [c]);
      });
      continue;
    }
    if (out === undefined || types.get(out) !== "double" || addrs.has(out)) continue;
    if (n.kind === "sel" || owners.get(n.id) !== undefined)
      intDerived.set(out, [ins[1], ins[2]] as ValueId[]);
    else if (n.kind === "op" && lbl === "CallExpression") {
      const leaf = leafOf.get(ins[0] as ValueId);
      const m = memberOf(ins[0] as ValueId);
      if (leaf !== undefined && (INT_LEAVES.has(leaf) || LOADS[leaf]?.as === "u"))
        intSeeds.add(out);
      else if (m?.of === "Math" && m.name === "clz32") intSeeds.add(out);
    } else if (n.kind === "op" && INT_OPS.has(lbl)) intSeeds.add(out);
    else if (n.kind === "op" && lbl === "-" && ins.length === 2 && ins.every((x) => addrs.has(x)))
      // An address less an address: C's pointer difference, the integer its `i64`s give (the
      // numbers' difference, exact where an address is below 2^53).
      intSeeds.add(out);
    else if (n.kind === "op" && lbl === "ElementAccess" && intTableAt(ins[0] as ValueId) !== null)
      intSeeds.add(out);
    else if (n.kind === "op" && lbl === "ElementAccess" && localTableAt(ins[0] as ValueId) !== null)
      intDerived.set(out, localTableAt(ins[0] as ValueId) as ValueId[]);
    else if (n.kind === "op" && (lbl === "+" || lbl === "-") && ins.length === 2) {
      if (bitsOfValue(out) <= 53) intDerived.set(out, ins);
    } else if (n.kind === "op" && lbl === "*" && ins.length === 2) {
      // (By a positive integer literal: never -0, as an integer is not.)
      const k = ins.map((x) => intLiteral(x));
      if (bitsOfValue(out) <= 53 && k.some((x) => x !== undefined && x > 0n))
        intDerived.set(out, ins);
    } else if (n.kind === "op" && lbl === ",")
      intDerived.set(out, [ins[ins.length - 1] as ValueId]);
  }
  // A parameter or a call's result of a C integer kind: an integer, as the convention passes it.
  params.forEach((p, i) => {
    if (intParam(atom.signature, header, i)) intSeeds.add(p.outputs[0] as ValueId);
  });
  for (const n of g.nodes) {
    if (n.kind !== "op" || n.label !== "CallExpression") continue;
    const out = n.outputs[0] as ValueId | undefined;
    const target = atomOf.get(resolve(n.inputs[0] as ValueId));
    const h = target === undefined ? undefined : shared.headers.get(target);
    if (out === undefined || h === undefined || types.get(out) !== "double") continue;
    if (intResult(shared.atoms.get(target as string)?.signature, h)) intSeeds.add(out);
  }
  /**
   * The numbers that are integers: the greatest set closed under the rules, so a counter that starts
   * at a literal and steps by one is one, as is a join of literals: every candidate, less those a
   * source of is neither one nor an integer literal, until none is taken out. `undefined` (a
   * function's result not yet returned, carried by the loop it returns from) is one: the lowering
   * makes it its slot's zero, the same number as an integer as a double.
   */
  const ints = new Set<ValueId>(intSeeds);
  for (const v of intDerived.keys()) if (!addrs.has(v)) ints.add(v);
  for (let shrank = true; shrank; ) {
    shrank = false;
    for (const v of [...ints]) {
      const from = intDerived.get(v);
      if (intSeeds.has(v) || from === undefined) continue;
      if (
        !from.every(
          (x) => ints.has(x) || intLiteral(x) !== undefined || isUndefinedLiteral(literalOf(x)),
        )
      ) {
        ints.delete(v);
        shrank = true;
      }
    }
  }
  /** The numbers that live as an `i64`: the addresses and the integers. */
  const wide = (v: ValueId): boolean => addrs.has(v) || ints.has(v);
  /**
   * The local tables held as `i64`s: those every element read of which is an address or an
   * integer, as every value put in them is. An element is then a word, as C's array's, not a double
   * made of one at each store and an address made of it at each read.
   */
  const wideTables = new Set<ValueId>();
  {
    const narrow = new Set<ValueId>();
    for (const n of g.nodes) {
      if (n.kind !== "op" || n.label !== "ElementAccess") continue;
      const a = n.inputs[0] as ValueId;
      if (localTableAt(a) === null) continue;
      const root = rootOf(a) as ValueId;
      const out = n.outputs[0] as ValueId | undefined;
      if (out !== undefined && wide(out)) wideTables.add(root);
      else narrow.add(root);
    }
    for (const r of narrow) wideTables.delete(r);
  }
  /**
   * The 64-bit loads of a pointer (a load `__ykBigToAddr` makes an address): loaded as a `ptr`, as
   * clang loads a C pointer, not as an integer made one. The optimizer then knows the address came
   * from memory, so a static whose address is never taken is not where it points: `gc_free[c]` in
   * a loop writing through such a pointer stays in a register (an `inttoptr` could be anything).
   */
  const pointerLoads = new Set<ValueId>();
  const leafCallOf = (v: ValueId): { leaf: string | undefined; arg: ValueId } | undefined => {
    const from = producer.get(v);
    if (from?.kind !== "op" || from.label !== "CallExpression") return undefined;
    const ins = (from.inputs as ValueId[]).map(resolve);
    return { leaf: leafOf.get(ins[0] as ValueId), arg: ins[1] as ValueId };
  };
  for (const n of g.nodes) {
    const ins = (n.inputs as ValueId[]).map(resolve);
    if (
      n.kind !== "op" ||
      n.label !== "CallExpression" ||
      leafOf.get(ins[0] as ValueId) !== "__ykBigToAddr"
    )
      continue;
    // (Through the 64-bit kinds' conversions, which change no bits: `(char *)*(uint64_t *)p`.)
    let x = ins[1] as ValueId;
    for (let c = leafCallOf(x); c?.leaf === "__ykI64" || c?.leaf === "__ykU64"; c = leafCallOf(x))
      x = c.arg;
    if (leafCallOf(x)?.leaf === "__ykLoad64") pointerLoads.add(x);
  }

  // ---- 64-bit BigInts: a C `uint64_t` or `int64_t`, held as its `i64` (#2153). ----
  // A BigInt the graph proves in a 64-bit kind's range (`__ykU64`'s, `__ykI64`'s, a 64-bit load's,
  // a 64-bit parameter's or result's, and a variable, a join, a select, a sequence or a loop's carry
  // every source of which is one of the same kind or a literal in its range) lives in an `i64`,
  // extended by its kind where it is read. Exact, as it is in the range; and a loop's counter is a
  // 64-bit phi, not a 128-bit one the optimizer does not narrow (`i < n` an `icmp` of `i128`s).
  type Ext = "zext" | "sext";
  const bigSeeds = new Map<ValueId, Ext>();
  const bigDerived = new Map<ValueId, ValueId[]>();
  for (const n of g.nodes) {
    const out = n.outputs[0] as ValueId | undefined;
    const ins = (n.inputs as ValueId[]).map(resolve);
    const lbl = n.label ?? "";
    if (n.kind === "loop") {
      const rec = n.loop as DucLoop;
      rec.carry.forEach((c, i) => {
        if (types.get(c) === "i128")
          bigDerived.set(c, [resolve(n.inputs[i] as ValueId), resolve(rec.next[i] as ValueId)]);
        const o = n.outputs[i] as ValueId;
        if (types.get(o) === "i128") bigDerived.set(o, [c]);
      });
      continue;
    }
    if (out === undefined || types.get(out) !== "i128") continue;
    if (n.kind === "sel" || owners.get(n.id) !== undefined)
      bigDerived.set(out, [ins[1], ins[2]] as ValueId[]);
    else if (n.kind === "op" && lbl === "CallExpression") {
      const leaf = leafOf.get(ins[0] as ValueId);
      if (leaf === "__ykU64" || leaf === "__ykLoad64") bigSeeds.set(out, "zext");
      else if (leaf === "__ykI64") bigSeeds.set(out, "sext");
      else {
        const target = atomOf.get(ins[0] as ValueId);
        const h = target === undefined ? undefined : shared.headers.get(target);
        const k = shared.atoms.get(target as string)?.signature?.ret;
        if (h !== undefined && bigResult(shared.atoms.get(target as string)?.signature, h))
          bigSeeds.set(out, bigExt(k) as Ext);
      }
    } else if (n.kind === "op" && lbl === ",")
      bigDerived.set(out, [ins[ins.length - 1] as ValueId]);
    else if (n.kind === "op" && lbl === "ElementAccess") {
      // (An element of a local array of 64-bit integers of a kind: one of the kind.)
      const from = localTableAt(ins[0] as ValueId);
      if (from !== null) bigDerived.set(out, from);
    } else if (n.kind === "op" && (lbl === "&" || lbl === "|" || lbl === "^") && ins.length === 2)
      // (Of two of a kind, or one and a literal in its range: in the range, as C's operator.)
      bigDerived.set(out, ins);
    else if (n.kind === "op" && lbl === ">>" && ins.length === 2) {
      // (Shifted right by an amount not below zero, a literal or a `uint64_t`: nearer zero, in
      // the range it was in.)
      const amount = leafCallOf(ins[1] as ValueId);
      const k =
        bigintLiteral(literalOf(ins[1] as ValueId) ?? "") ??
        (amount?.leaf === "__ykNumToBig" ? intLiteral(amount.arg) : undefined);
      if ((k !== undefined && k >= 0n) || amount?.leaf === "__ykU64")
        bigDerived.set(out, [ins[0] as ValueId]);
    }
  }
  params.forEach((p, i) => {
    if (bigParam(atom.signature, header, i))
      bigSeeds.set(p.outputs[0] as ValueId, bigExt(atom.signature?.params[i]) as Ext);
  });
  /** A BigInt literal's value, or `BigInt(n)`'s of an integer literal `n`. */
  const bigLiteral = (x0: ValueId): bigint | undefined => {
    const x = resolve(x0);
    const b = bigintLiteral(literalOf(x) ?? "");
    if (b !== undefined) return b;
    const p = producer.get(x);
    return p?.kind === "op" &&
      p.label === "CallExpression" &&
      leafOf.get(resolve(p.inputs[0] as ValueId)) === "__ykNumToBig"
      ? intLiteral(p.inputs[1] as ValueId)
      : undefined;
  };
  for (const n of g.nodes) {
    const out = n.outputs[0] as ValueId | undefined;
    if (out === undefined || types.get(out) !== "i128" || bigSeeds.has(out)) continue;
    const b = n.kind === "op" ? bigLiteral(out) : undefined;
    if (b !== undefined && BigInt.asIntN(64, b) === b) bigSeeds.set(out, "sext");
  }
  const inRange = (x: ValueId, e: Ext): boolean => {
    const b = bigLiteral(x);
    return (
      b !== undefined && (e === "zext" ? b >= 0n && b < 2n ** 64n : BigInt.asIntN(64, b) === b)
    );
  };
  /** The greatest set closed under the rules, each with the one kind all its sources have. */
  const bigs = new Map<ValueId, Ext | undefined>(bigSeeds);
  for (const v of bigDerived.keys()) if (!bigs.has(v)) bigs.set(v, undefined);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [v, e0] of [...bigs]) {
      const from = bigDerived.get(v);
      if (bigSeeds.has(v) || from === undefined) continue;
      // (A literal's kind is none: it is in a range, or not.)
      const kinds = new Set(
        from
          .filter((x) => bigLiteral(x) === undefined)
          .map((x) => bigs.get(x))
          .filter((x) => x !== undefined),
      );
      const e = kinds.size === 1 ? [...kinds][0] : undefined;
      const ok =
        kinds.size <= 1 &&
        from.every((x) =>
          bigLiteral(x) === undefined
            ? bigs.has(x)
            : e !== undefined
              ? inRange(x, e)
              : inRange(x, "zext") && inRange(x, "sext"),
        );
      if (!ok) {
        bigs.delete(v);
        changed = true;
      } else if (e !== e0) {
        bigs.set(v, e);
        changed = true;
      }
    }
  }
  /** A BigInt held as its `i64`, and how it is extended: none where it is held whole. */
  const narrowOf = (v: ValueId): Ext | undefined => bigs.get(v);
  /** The local tables of BigInts held as `i64`s: those every element read of which is held so. */
  const narrowTables = new Set<ValueId>();
  {
    const whole = new Set<ValueId>();
    for (const n of g.nodes) {
      if (n.kind !== "op" || n.label !== "ElementAccess") continue;
      const a = n.inputs[0] as ValueId;
      if (localTableAt(a) === null) continue;
      const root = rootOf(a) as ValueId;
      const out = n.outputs[0] as ValueId | undefined;
      if (out !== undefined && narrowOf(out) !== undefined) narrowTables.add(root);
      else whole.add(root);
    }
    for (const r of whole) narrowTables.delete(r);
  }

  /** The blocks the function frees (its frame's): every other is the record it returns. */
  let freedBlocks: Set<ValueId> | undefined;
  const freed = (): Set<ValueId> => {
    if (freedBlocks === undefined) {
      freedBlocks = new Set();
      for (const n of g.nodes)
        if (
          n.label === "CallExpression" &&
          leafOf.get(resolve(n.inputs[0] as ValueId)) === "__ykFree"
        )
          freedBlocks.add(resolve(n.inputs[1] as ValueId));
    }
    return freedBlocks;
  };
  let recordMade = false;

  // ---- Emission: every value in a stack slot, which LLVM promotes to a register. ----
  const body: string[] = [];
  const entry: string[] = [];
  const slots = new Map<ValueId, string>();
  const calls = new Set<string>();
  const addresses = new Set<string>();
  const usedStatics = new Set<string>();
  let temp = 0;
  let label = 0;
  const fresh = (): string => `%t${temp++}`;
  const freshLabel = (what: string): string => `${what}${label++}`;
  const emit = (line: string): void => void body.push(`  ${line}`);
  const op = (text: string): string => {
    const r = fresh();
    emit(`${r} = ${text}`);
    return r;
  };
  const declare = (text: string): void => void shared.declarations.add(text);
  const typeOf = (v: ValueId): T => {
    const t = typeOfValue(v);
    if (t === undefined) throw new CLoweringError(`value ${v} has no machine type`);
    return t;
  };
  const slotOf = (v: ValueId, t: T | "i64"): string => {
    const s = slots.get(v);
    if (s !== undefined) return s;
    const name = `%s${slots.size}`;
    slots.set(v, name);
    entry.push(`  ${name} = alloca ${t}`);
    return name;
  };
  const tables = new Map<ValueId, string>();
  const tableOf = (root: ValueId, t: T | "i64", length: number): string => {
    let name = tables.get(root);
    if (name === undefined) {
      name = `%a${tables.size}`;
      tables.set(root, name);
      entry.push(`  ${name} = alloca [${length} x ${t}]`);
    }
    return name;
  };
  const gridTable = (root: ValueId, ty: string): string => {
    let name = tables.get(root);
    if (name === undefined) {
      name = `%a${tables.size}`;
      tables.set(root, name);
      entry.push(`  ${name} = alloca ${ty}`);
    }
    return name;
  };
  const zero = (t: T): string => (t === "double" ? "0.0" : t === "i1" ? "false" : "0");
  /** A value as an operand of type `want` (its own, by default): a constant, or its slot's. */
  const operand = (v0: ValueId, want?: T): string => {
    const v = resolve(v0);
    const t = typeOf(v);
    if (want !== undefined && t !== want) {
      if (t === "undef") return zero(want);
      throw new CLoweringError(`a ${t} where a ${want} is wanted`);
    }
    const l = literalOf(v);
    if (l !== undefined) {
      if (l === "true" || l === "false") return l;
      if (isUndefinedLiteral(l)) return zero(want ?? "i1");
      const b = bigintLiteral(l);
      if (b !== undefined) return b.toString();
      const n = numberLiteral(l);
      if (n !== undefined) return doubleConstant(n);
      throw new CLoweringError(`the literal ${l} is not a value here`);
    }
    const p = platform.get(v);
    if (p === "Infinity") return doubleConstant(Number.POSITIVE_INFINITY);
    if (p === "NaN") return doubleConstant(Number.NaN);
    if (t === "undef") return zero(want ?? "i1");
    if (wide(v)) return op(`sitofp i64 ${addressBits(v)} to double`);
    const ext = t === "i128" ? narrowOf(v) : undefined;
    if (ext !== undefined)
      return op(`${ext} i64 ${op(`load i64, ptr ${slotOf(v, "i64")}`)} to i128`);
    const r = fresh();
    emit(`${r} = load ${t}, ptr ${slotOf(v, t)}`);
    return r;
  };
  /** An address's value as an `i64`: its own, a literal's, or a number's made one. */
  const addressBits = (v0: ValueId): string => {
    const v = resolve(v0);
    if (wide(v)) return op(`load i64, ptr ${slotOf(v, "i64")}`);
    const n = numberLiteral(literalOf(v) ?? "");
    if (n !== undefined && Number.isInteger(n)) return BigInt(n).toString();
    return op(`fptosi double ${operand(v, "double")} to i64`);
  };
  /**
   * An address's offset as an `i64`. One that is a C integer made a number (`__ykBigToF64` of a
   * 64-bit one), or such a one times a positive integer literal (an element's size), is that
   * integer, or its product in 64 bits, as C's pointer arithmetic has it: the number differs from
   * it only past 2^53, where neither sum is an address.
   */
  const offsetBits = (v0: ValueId): string => {
    const v = resolve(v0);
    const integer = (x: ValueId): string | undefined => {
      const from = wide(x) ? undefined : producer.get(x);
      const ins = (from?.inputs as ValueId[] | undefined)?.map(resolve) ?? [];
      return from?.kind === "op" &&
        from.label === "CallExpression" &&
        leafOf.get(ins[0] as ValueId) === "__ykBigToF64"
        ? op(`trunc i128 ${operand(ins[1] as ValueId, "i128")} to i64`)
        : undefined;
    };
    const big = integer(v);
    if (big !== undefined) return big;
    const from = wide(v) ? undefined : producer.get(v);
    if (from?.kind === "op" && from.label === "*" && from.inputs.length === 2) {
      const [a, b] = (from.inputs as ValueId[]).map(resolve) as [ValueId, ValueId];
      const [x, k] = intLiteral(b) !== undefined ? [a, intLiteral(b)] : [b, intLiteral(a)];
      const xBits = integer(x);
      if (k !== undefined && k > 0n && xBits !== undefined) return op(`mul i64 ${xBits}, ${k}`);
    }
    return addressBits(v);
  };
  const set = (v: ValueId, r: string): void => {
    const t = types.get(v);
    if (t === undefined || t === "undef") return;
    if (wide(v)) {
      setBits(v, op(`fptosi double ${r} to i64`));
      return;
    }
    if (t === "i128" && narrowOf(v) !== undefined) {
      // (In its kind's range: its low 64 bits are the whole of it.)
      emit(`store i64 ${op(`trunc i128 ${r} to i64`)}, ptr ${slotOf(v, "i64")}`);
      return;
    }
    emit(`store ${t} ${r}, ptr ${slotOf(v, t)}`);
  };
  /** A number made from an address's `i64` (as it is, where the number is one). */
  const setBits = (v: ValueId, r: string): void => {
    if (wide(v)) emit(`store i64 ${r}, ptr ${slotOf(v, "i64")}`);
    else set(v, op(`sitofp i64 ${r} to double`));
  };
  const setAddress = (v: ValueId, p: string): void => setBits(v, op(`ptrtoint ptr ${p} to i64`));
  /** One value's copied to another (a join's, a variable's): an address as one. */
  const copy = (dst: ValueId, src: ValueId, t: T): void => {
    if (wide(dst)) setBits(dst, addressBits(src));
    else set(dst, operand(src, t));
  };
  /** A BigInt operand whose whole value a use needs: refused where it may not fit 127 bits. */
  const exact = (v: ValueId, what: string): string => {
    if (bitsOfValue(v) > 127)
      throw new CLoweringError(`${what} needs a BigInt's whole value, which may exceed 127 bits`);
    return operand(v, "i128");
  };
  const truthy = (v: ValueId): string => {
    const t = typeOf(v);
    if (t === "i1") return operand(v);
    if (t === "double" && ints.has(resolve(v))) return op(`icmp ne i64 ${addressBits(v)}, 0`);
    if (t === "double") return op(`fcmp one double ${operand(v)}, 0.0`);
    if (t === "i128") return op(`icmp ne i128 ${operand(v)}, 0`);
    return "false";
  };
  const toInt32 = (x: string): string => op(`call i32 @__ykc_toint32(double ${x})`);
  /**
   * An index's `i64` where the number is known an integer: one carried as an `i64`, a literal, or
   * a C integer of 64 bits made a number (`__ykBigToF64(__ykI64(i))`), whose number is the integer
   * wherever it is below a table's length. Then an element is there where the `i64` is below the
   * length, unsigned: no test of the number's being whole. Undefined where it is none of these.
   */
  const indexBits = (v0: ValueId): string | undefined => {
    const v = resolve(v0);
    if (integral(v)) return addressBits(v);
    const from = wide(v) ? undefined : producer.get(v);
    const ins = (from?.inputs as ValueId[] | undefined)?.map(resolve) ?? [];
    if (
      from?.kind === "op" &&
      from.label === "CallExpression" &&
      leafOf.get(ins[0] as ValueId) === "__ykBigToF64" &&
      (bitsOfValue(ins[1] as ValueId) <= 64 || narrowOf(ins[1] as ValueId) === "zext")
    )
      return op(`trunc i128 ${operand(ins[1] as ValueId, "i128")} to i64`);
    return undefined;
  };
  /** A number known an integer (one carried as an `i64`, or an integer literal). */
  const integral = (v: ValueId): boolean => ints.has(resolve(v)) || intLiteral(v) !== undefined;
  /** ToInt32 of a number: of an integer, its low 32 bits, which is the same modulo 2^32. */
  const int32Of = (v: ValueId): string => {
    const l = intLiteral(v);
    if (l !== undefined) return BigInt.asIntN(32, l).toString();
    if (wide(resolve(v))) return op(`trunc i64 ${addressBits(v)} to i32`);
    const q = quotient32(v);
    if (q !== undefined) return q;
    return toInt32(operand(v, "double"));
  };
  /**
   * How a number is a 32-bit integer by what makes it: `>>>`'s result (or `__ykBigToU32`'s, a
   * literal in [0, 2^32), a parameter of an unsigned kind of 32 bits or fewer) unsigned; another
   * bitwise operation's (or `__ykI32Mul`'s, `__ykBigToI32`'s, a literal in [-2^31, 0), a parameter
   * of a signed kind) signed; else neither.
   */
  const paramKind32 = new Map<ValueId, "u" | "s">();
  params.forEach((p, i) => {
    const k = paramKinds?.[i];
    if (k === "u8" || k === "u16" || k === "u32") paramKind32.set(p.outputs[0] as ValueId, "u");
    if (k === "i8" || k === "i16" || k === "i32") paramKind32.set(p.outputs[0] as ValueId, "s");
  });
  const kind32 = (v0: ValueId): "u" | "s" | undefined => {
    const v = resolve(v0);
    const l = intLiteral(v);
    if (l !== undefined)
      return l >= 0n && l < 2n ** 32n ? "u" : l >= -(2n ** 31n) && l < 0n ? "s" : undefined;
    const k = paramKind32.get(v);
    if (k !== undefined) return k;
    const p = producer.get(v);
    if (p?.kind !== "op") return undefined;
    if (p.label === ">>>" && p.inputs.length === 2) return "u";
    if (INT_OPS.has(p.label ?? "")) return "s";
    if (p.label === "CallExpression") {
      const leaf = leafOf.get(resolve(p.inputs[0] as ValueId));
      if (leaf === "__ykBigToU32") return "u";
      if (leaf === "__ykI32Mul" || leaf === "__ykBigToI32") return "s";
    }
    return undefined;
  };
  /**
   * ToInt32 of a quotient or remainder of two 32-bit integers, as integer division: C's `/` and `%`
   * of `int`s, raised as `((a >>> 0) / (b >>> 0)) >>> 0`. Exact: the quotient of two integers
   * below 2^32 is never within a double's rounding of an integer it is not, so its truncation is the
   * integer quotient, and a remainder is exact; by zero, JavaScript's is Infinity or NaN, ToInt32 0.
   * In 64 bits, so the most negative `int` over -1 does not overflow. Undefined for another number.
   */
  const quotient32 = (v0: ValueId): string | undefined => {
    const v = resolve(v0);
    const p = producer.get(v);
    if (p?.kind !== "op" || (p.label !== "/" && p.label !== "%") || p.inputs.length !== 2)
      return undefined;
    const [a, b] = p.inputs as [ValueId, ValueId];
    const [ka, kb] = [kind32(a), kind32(b)];
    if (ka === undefined || kb === undefined) return undefined;
    const [x, y] = [int32Of(a), int32Of(b)];
    const zero = op(`icmp eq i32 ${y}, 0`);
    let r: string;
    if (ka === "u" && kb === "u") {
      const d = op(`select i1 ${zero}, i32 1, i32 ${y}`);
      r = op(`${p.label === "/" ? "udiv" : "urem"} i32 ${x}, ${d}`);
    } else {
      const x64 = op(`${ka === "u" ? "zext" : "sext"} i32 ${x} to i64`);
      const y64 = op(`${kb === "u" ? "zext" : "sext"} i32 ${y} to i64`);
      const d = op(`select i1 ${zero}, i64 1, i64 ${y64}`);
      r = op(`trunc i64 ${op(`${p.label === "/" ? "sdiv" : "srem"} i64 ${x64}, ${d}`)} to i32`);
    }
    return op(`select i1 ${zero}, i32 0, i32 ${r}`);
  };
  /**
   * Whether one of a condition's conjuncts (`a && b`: the select of `b` where `a` holds, else `a`),
   * each through C's truth (`(x ? 1 : 0) !== 0`), is a comparison `a <label> b` that `test` accepts.
   */
  const holdsConjunct = (
    t0: ValueId,
    test: (label: string, a: ValueId, b: ValueId) => boolean,
    depth: number,
  ): boolean => {
    const t = resolve(t0);
    const q = producer.get(t);
    if (q === undefined || depth > 8) return false;
    const qs = (q.inputs as ValueId[]).map(resolve);
    if (q.kind === "sel" && qs.length === 3) {
      const [a, b, e] = qs as [ValueId, ValueId, ValueId];
      if (a === e) return holdsConjunct(a, test, depth + 1) || holdsConjunct(b, test, depth + 1);
      return intLiteral(b) === 1n && intLiteral(e) === 0n && holdsConjunct(a, test, depth + 1);
    }
    if (q.kind !== "op" || qs.length !== 2) return false;
    if (q.label === "&&")
      return (
        holdsConjunct(qs[0] as ValueId, test, depth + 1) ||
        holdsConjunct(qs[1] as ValueId, test, depth + 1)
      );
    // (Either side of `!== 0`: the graph orders a comparison's operands.)
    if (q.label === "!==" && intLiteral(qs[1] as ValueId) === 0n)
      return holdsConjunct(qs[0] as ValueId, test, depth + 1);
    if (q.label === "!==" && intLiteral(qs[0] as ValueId) === 0n)
      return holdsConjunct(qs[1] as ValueId, test, depth + 1);
    return test(q.label ?? "", qs[0] as ValueId, qs[1] as ValueId);
  };
  /**
   * The counter a loop's next value `(c + 1) >>> 0` counts up, where the loop's condition holds
   * `c < n` for an `n` below 2^32 (an unsigned 32-bit value: `for (uint32_t i = 0; i < len; i++)`)
   * and `c` starts as one: then `c + 1` is at most 2^32 - 1, and `>>> 0` leaves it as it is. Its
   * sum is an `add nuw` of the counter, with no mask, as clang's `i++` of a `uint32_t` is, so the
   * optimizer sees the induction variable and its trip count (a scan of an object's few keys
   * unrolled, a loop's address multiplied out of it). Undefined for any other value.
   */
  const countedUp = (v: ValueId): ValueId | undefined => {
    const p = producer.get(v);
    if (p?.kind !== "op" || p.label !== ">>>" || p.inputs.length !== 2) return undefined;
    if (constantNumber(p.inputs[1] as ValueId) !== 0) return undefined;
    const sum = producer.get(resolve(p.inputs[0] as ValueId));
    if (sum?.kind !== "op" || sum.label !== "+" || sum.inputs.length !== 2) return undefined;
    const [x, y] = (sum.inputs as ValueId[]).map(resolve) as [ValueId, ValueId];
    const c = intLiteral(y) === 1n ? x : intLiteral(x) === 1n ? y : undefined;
    const at = c === undefined ? undefined : loopOfCarry.get(c);
    if (c === undefined || at === undefined || !ints.has(c)) return undefined;
    const rec = at.node.loop as DucLoop;
    // (Its next value is the sum, or a join of it and the counter: a loop left by a `return` in
    // its body carries the counter it had.)
    const arms = (x0: ValueId, depth: number): boolean => {
      const x = resolve(x0);
      if (x === v || x === c) return true;
      const q = producer.get(x);
      return (
        depth < 8 &&
        q?.kind === "sel" &&
        q.inputs.length === 3 &&
        arms(q.inputs[1] as ValueId, depth + 1) &&
        arms(q.inputs[2] as ValueId, depth + 1)
      );
    };
    if (resolve(rec.next[at.i] as ValueId) === c || !arms(rec.next[at.i] as ValueId, 0))
      return undefined;
    if (kind32(at.node.inputs[at.i] as ValueId) !== "u") return undefined;
    const below32 = (n: ValueId): boolean => {
      if (kind32(n) === "u") return true;
      const q = producer.get(resolve(n));
      const leaf =
        q?.kind === "op" && q.label === "CallExpression"
          ? leafOf.get(resolve(q.inputs[0] as ValueId))
          : undefined;
      return leaf === "__ykLoad8" || leaf === "__ykLoad16" || leaf === "__ykLoad32";
    };
    return rec.cond !== undefined &&
      holdsConjunct(rec.cond, (l, a, b) => l === "<" && a === c && below32(b), 0)
      ? c
      : undefined;
  };
  /**
   * The counter a loop's next value `(c - 1) >>> 0` counts down (`for (uint32_t b = n; b-- > 0;)`),
   * where `c` starts as an unsigned 32-bit value and every next value is the difference or the
   * counter itself. Its difference is `c - 1` where `c` is not zero and 2^32 - 1 where it is, as
   * a select of the two: the same number as the mask's, and an induction variable the optimizer
   * follows (a heap page's free list threaded with one pointer stepped by the block's size, not a
   * multiplication each round). Undefined for any other value.
   */
  const countedDown = (v: ValueId): ValueId | undefined => {
    const p = producer.get(v);
    if (p?.kind !== "op" || p.label !== ">>>" || p.inputs.length !== 2) return undefined;
    if (constantNumber(p.inputs[1] as ValueId) !== 0) return undefined;
    const diff = producer.get(resolve(p.inputs[0] as ValueId));
    if (diff?.kind !== "op" || diff.label !== "-" || diff.inputs.length !== 2) return undefined;
    const [c, one] = (diff.inputs as ValueId[]).map(resolve) as [ValueId, ValueId];
    const at = loopOfCarry.get(c);
    if (intLiteral(one) !== 1n || at === undefined || !ints.has(c)) return undefined;
    // (It starts as an unsigned 32-bit value: one by its kind, or a load of 32 bits or fewer.)
    const init = resolve(at.node.inputs[at.i] as ValueId);
    const load = leafCallOf(init)?.leaf;
    if (
      kind32(init) !== "u" &&
      load !== "__ykLoad8" &&
      load !== "__ykLoad16" &&
      load !== "__ykLoad32"
    )
      return undefined;
    const arms = (x0: ValueId, depth: number): boolean => {
      const x = resolve(x0);
      if (x === v || x === c) return true;
      const q = producer.get(x);
      return (
        depth < 8 &&
        q?.kind === "sel" &&
        q.inputs.length === 3 &&
        arms(q.inputs[1] as ValueId, depth + 1) &&
        arms(q.inputs[2] as ValueId, depth + 1)
      );
    };
    const rec = at.node.loop as DucLoop;
    return arms(rec.next[at.i] as ValueId, 0) ? c : undefined;
  };
  /**
   * Whether a value is a signed 32-bit integer whatever path made it: by its kind, a literal in
   * [-2^31, 2^31), a select of two such, or a loop's carry or output whose start and every next
   * value are such (the carry itself counts as one within its own next values: by induction over
   * the rounds).
   */
  const alwaysInt32 = (v0: ValueId, seen: Set<ValueId>, depth: number): boolean => {
    const v = resolve(v0);
    if (seen.has(v)) return true;
    const l = intLiteral(v);
    if (l !== undefined) return l >= -(2n ** 31n) && l < 2n ** 31n;
    if (kind32(v) === "s") return true;
    if (depth > 16) return false;
    const p = producer.get(v);
    if (p?.kind === "sel" && p.inputs.length === 3)
      return (
        alwaysInt32(p.inputs[1] as ValueId, seen, depth + 1) &&
        alwaysInt32(p.inputs[2] as ValueId, seen, depth + 1)
      );
    const at = loopOfCarry.get(v) ?? loopOfOutput.get(v);
    if (at === undefined) return false;
    const rec = at.node.loop as DucLoop;
    const inner = new Set(seen).add(rec.carry[at.i] as ValueId).add(v);
    return (
      alwaysInt32(at.node.inputs[at.i] as ValueId, inner, depth + 1) &&
      alwaysInt32(rec.next[at.i] as ValueId, inner, depth + 1)
    );
  };
  /**
   * A loop's signed 32-bit counter stepped by one, `(c - 1) | 0` or `(c + 1) | 0` (C's `ex--` or
   * `i++` of an `int`), where `c` is a carry that is always a signed 32-bit integer and the loop's
   * condition holds `c > d` (for `- 1`) or `c < d` (for `+ 1`) of a `d` that is one too: then the
   * step stays in the range and ToInt32 leaves it as it is. The counter, and the step's sign, else
   * undefined. Its sum is an `add nsw` of the counter, as clang's `ex--` of an `int` is, so the
   * optimizer sees the induction variable, not a sign extension of the truncated sum.
   */
  const steppedInt32 = (v: ValueId): { c: ValueId; step: 1 | -1 } | undefined => {
    const p = producer.get(v);
    if (p?.kind !== "op" || p.label !== "|" || p.inputs.length !== 2) return undefined;
    if (intLiteral(resolve(p.inputs[1] as ValueId)) !== 0n) return undefined;
    const s = producer.get(resolve(p.inputs[0] as ValueId));
    if (s?.kind !== "op" || (s.label !== "-" && s.label !== "+") || s.inputs.length !== 2)
      return undefined;
    const [x, y] = (s.inputs as ValueId[]).map(resolve) as [ValueId, ValueId];
    const c = intLiteral(y) === 1n ? x : s.label === "+" && intLiteral(x) === 1n ? y : undefined;
    const at = c === undefined ? undefined : loopOfCarry.get(c);
    if (c === undefined || at === undefined || !ints.has(c)) return undefined;
    const rec = at.node.loop as DucLoop;
    const [below, above] = s.label === "-" ? [">", "<"] : ["<", ">"];
    const int32 = (n: ValueId): boolean => alwaysInt32(n, new Set(), 0);
    const bounded =
      rec.cond !== undefined &&
      holdsConjunct(
        rec.cond,
        (l, a, b) => (l === below && a === c && int32(b)) || (l === above && b === c && int32(a)),
        0,
      );
    return bounded && int32(c) ? { c, step: s.label === "-" ? -1 : 1 } : undefined;
  };
  /** A 32-bit result as the number it is: its integer where the value is carried as one. */
  const setInt32 = (v: ValueId, r: string, unsigned = false): void => {
    if (ints.has(v)) setBits(v, op(`${unsigned ? "zext" : "sext"} i32 ${r} to i64`));
    else set(v, op(`${unsigned ? "uitofp" : "sitofp"} i32 ${r} to double`));
  };
  /** A number as C converts it to an integer kind (ToInt32, then the kind's width), as an `i64`. */
  const intOfKind = (v: ValueId, kind: keyof typeof INT_KIND_WIDTH): string => {
    const w = INT_KIND_WIDTH[kind];
    const ext = kind.startsWith("i") ? "sext" : "zext";
    const x = int32Of(v);
    return op(`${ext} i${w} ${w === 32 ? x : op(`trunc i32 ${x} to i${w}`)} to i64`);
  };
  /**
   * An address as a pointer. An address and an offset are a `getelementptr` of the address's
   * pointer, not the pointer of their sum: the optimizer then knows what the memory is (a load from
   * constant data at a constant offset is a constant, so `strlen` of a literal inlined into its
   * caller counts nothing at run time), where an integer made a pointer names nothing it can follow.
   * The same address: a `getelementptr` with no `inbounds` is the sum, wrapping as it does. An
   * address that is itself one and an offset is its `getelementptr` in turn (`base + b * size`, with
   * `base` a heap page's: the heap's pointer, loaded as one, and two offsets), to a depth of four.
   */
  const address = (v0: ValueId, depth = 0): string => {
    const v = resolve(v0);
    const p = producer.get(v);
    if (
      depth < 4 &&
      addrs.has(v) &&
      p?.kind === "op" &&
      (p.label === "+" || p.label === "-") &&
      p.inputs.length === 2
    ) {
      const [a, b] = (p.inputs as ValueId[]).map(resolve) as [ValueId, ValueId];
      const [base, k] = addrs.has(a) ? [a, b] : [b, a];
      const off = offsetBits(k);
      return op(
        `getelementptr i8, ptr ${address(base, depth + 1)}, i64 ${p.label === "-" ? op(`sub i64 0, ${off}`) : off}`,
      );
    }
    return op(`inttoptr i64 ${addressBits(v)} to ptr`);
  };
  const intrinsic = (decl: string, call: string): string => {
    declare(decl);
    return op(call);
  };
  const stringArg = (v: ValueId, what: string): string => {
    const l = literalOf(v);
    if (l === undefined || !l.startsWith('"')) throw new CLoweringError(`${what} is not a literal`);
    return JSON.parse(l) as string;
  };

  const leafCall = (leaf: string, args: readonly ValueId[], out: ValueId | undefined): void => {
    const a = (i: number): ValueId => args[i] as ValueId;
    const load = LOADS[leaf];
    if (load !== undefined) {
      const x = pointerLoads.has(out as ValueId)
        ? op(`ptrtoint ptr ${op(`load ptr, ptr ${address(a(0))}, align 1`)} to i64`)
        : op(`load ${load.ty}, ptr ${address(a(0))}, align 1`);
      if (load.as === "u" && ints.has(out as ValueId))
        setBits(out as ValueId, op(`zext ${load.ty} ${x} to i64`));
      else if (load.as === "u") set(out as ValueId, op(`uitofp ${load.ty} ${x} to double`));
      else if (load.as === "i64") set(out as ValueId, op(`zext i64 ${x} to i128`));
      else set(out as ValueId, load.ty === "float" ? op(`fpext float ${x} to double`) : x);
      return;
    }
    const store = STORES[leaf];
    if (store !== undefined) {
      const p = address(a(0));
      let x: string;
      if (store.as === "int") {
        const i = int32Of(a(1));
        x = store.ty === "i32" ? i : op(`trunc i32 ${i} to ${store.ty}`);
      } else if (store.as === "i64") x = op(`trunc i128 ${operand(a(1), "i128")} to i64`);
      else {
        const d = operand(a(1), "double");
        x = store.ty === "float" ? op(`fptrunc double ${d} to float`) : d;
      }
      emit(`store ${store.ty} ${x}, ptr ${p}, align 1`);
      if (out !== undefined) set(out, operand(a(1)));
      return;
    }
    const o = out as ValueId;
    switch (leaf) {
      case "__ykU64":
      case "__ykI64": {
        const lo = op(`trunc i128 ${operand(a(0), "i128")} to i64`);
        set(o, op(`${leaf === "__ykU64" ? "zext" : "sext"} i64 ${lo} to i128`));
        return;
      }
      case "__ykNumToBig": {
        // BigInt(x) of an integer its bits show fits 64 bits: exact by a conversion; of any
        // other number, by the helper.
        if (wide(resolve(a(0))))
          // (An address or an integer is its `i64`: no number to test for being one.)
          set(o, op(`sext i64 ${addressBits(a(0))} to i128`));
        else if (bitsOfValue(a(0)) > 64)
          set(o, op(`call i128 @__ykc_numtobig(double ${operand(a(0), "double")})`));
        else
          set(o, op(`sext i64 ${op(`fptosi double ${operand(a(0), "double")} to i64`)} to i128`));
        return;
      }
      case "__ykBigToAddr":
        // A pointer's word: the address it is, with no number made of it.
        setBits(o, op(`trunc i128 ${operand(a(0), "i128")} to i64`));
        return;
      case "__ykBigToF64":
        if (bitsOfValue(a(0)) <= 64)
          set(o, op(`sitofp i64 ${op(`trunc i128 ${operand(a(0), "i128")} to i64`)} to double`));
        else if (narrowOf(resolve(a(0))) === "zext")
          // A uint64_t held as its i64: the hardware's unsigned conversion, which rounds to
          // nearest, ties to even, as Number() of the BigInt does.
          set(o, op(`uitofp i64 ${op(`trunc i128 ${operand(a(0), "i128")} to i64`)} to double`));
        else set(o, op(`call double @__ykc_bigtof64(i128 ${exact(a(0), "Number()")})`));
        return;
      case "__ykBigToU32":
      case "__ykBigToI32": {
        const w = op(`trunc i128 ${operand(a(0), "i128")} to i32`);
        setInt32(o, w, leaf === "__ykBigToU32");
        return;
      }
      case "__ykI32Mul": {
        const x = int32Of(a(0));
        const y = int32Of(a(1));
        setInt32(o, op(`mul i32 ${x}, ${y}`));
        return;
      }
      case "__ykF64ToI64": {
        // BigInt.asIntN(64, BigInt(Math.trunc(x))): modulo 2^64; NaN and the infinities throw.
        const x = operand(a(0), "double");
        const ab = op(`call double @llvm.fabs.f64(double ${x})`);
        trapUnless(op(`fcmp one double ${ab}, 0x7FF0000000000000`));
        set(o, op(`sext i64 ${op(`call i64 @__ykc_toint64(double ${x})`)} to i128`));
        return;
      }
      case "__ykF32":
        set(
          o,
          op(`fpext float ${op(`fptrunc double ${operand(a(0), "double")} to float`)} to double`),
        );
        return;
      case "__ykF64Bits":
        set(o, op(`zext i64 ${op(`bitcast double ${operand(a(0), "double")} to i64`)} to i128`));
        return;
      case "__ykF64FromBits":
        set(o, op(`bitcast i64 ${op(`trunc i128 ${operand(a(0), "i128")} to i64`)} to double`));
        return;
      case "__ykAlloc": {
        // A frame of the function's: in its entry block, zeroed where it is made, as the leaf's.
        const size = numberLiteral(literalOf(a(0)) ?? "");
        const align = numberLiteral(literalOf(a(1)) ?? "");
        if (size === undefined || align === undefined)
          throw new CLoweringError("a frame of a size not known when it is lowered");
        let f = `%f${entry.length}`;
        if (record !== undefined && !freed().has(o)) {
          // The record it returns: the caller's slot.
          if (recordMade || size !== record.size || align !== record.align)
            throw new CLoweringError("its record result is not the one block it does not free");
          recordMade = true;
          f = "%ret";
        } else
          entry.push(`  ${f} = alloca [${Math.max(size, 1)} x i8], align ${Math.max(align, 1)}`);
        declare("declare void @llvm.memset.p0.i64(ptr, i8, i64, i1)");
        emit(`call void @llvm.memset.p0.i64(ptr ${f}, i8 0, i64 ${Math.max(size, 1)}, i1 false)`);
        setAddress(o, f);
        return;
      }
      case "__ykFree":
        return;
      case "__ykData": {
        const kind = stringArg(a(0), "constant data's kind");
        const arr = producer.get(resolve(a(1)));
        if (arr?.label !== "ArrayLiteral") throw new CLoweringError("constant data not a literal");
        setAddress(o, dataSymbol(kind, a(1)));
        return;
      }
      case "__ykStatic": {
        const key = stringArg(a(0), "a static's key");
        usedStatics.add(key);
        setAddress(o, staticSymbol(key));
        return;
      }
      case "__ykFnAddr": {
        const f = atomOf.get(resolve(a(0)));
        if (f === undefined) throw new CLoweringError("the address of a function not an atom");
        // Its C entry point's: what C code, and a call through a pointer, call.
        addresses.add(f);
        setAddress(o, external(f));
        return;
      }
    }
    throw new CLoweringError(`the leaf ${leaf} is not lowered freestanding`);
  };
  /** A call of one of the machine's externals. */
  const machineCall = (name: string, args: readonly ValueId[], out: ValueId | undefined): void => {
    const arg = (i: number): ValueId => {
      const v = args[i];
      if (v === undefined) throw new CLoweringError(`${name} is called with too few arguments`);
      return v;
    };
    switch (name) {
      case "yk_sys": {
        // An ILP32 target's long is 32 bits, a number in raised C: each argument as ToInt32 has it,
        // which is C's conversion to long (an address's bits, from `| 0`).
        if (shared.pointerBytes === 4) {
          const xs = [0, 1, 2, 3, 4, 5, 6].map((i) => {
            if (typeOfValue(arg(i)) !== "double")
              throw new CLoweringError("yk_sys is called with an argument not a 32-bit long");
            return `i32 ${int32Of(arg(i))}`;
          });
          declare("declare i32 @yk_sys(i32, i32, i32, i32, i32, i32, i32)");
          const r = op(`call i32 @yk_sys(${xs.join(", ")})`);
          if (out !== undefined) set(out, op(`sitofp i32 ${r} to double`));
          return;
        }
        // C's long: each argument's low 64 bits, as C converts it.
        const xs = [0, 1, 2, 3, 4, 5, 6].map((i) => {
          if (typeOfValue(arg(i)) !== "i128")
            throw new CLoweringError("yk_sys is called with an argument not an integer");
          return `i64 ${op(`trunc i128 ${operand(arg(i), "i128")} to i64`)}`;
        });
        declare("declare i64 @yk_sys(i64, i64, i64, i64, i64, i64, i64)");
        const r = op(`call i64 @yk_sys(${xs.join(", ")})`);
        if (out !== undefined) set(out, op(`sext i64 ${r} to i128`));
        return;
      }
      case "copysign":
        if (out !== undefined)
          set(
            out,
            op(
              `call double @llvm.copysign.f64(double ${operand(arg(0), "double")}, double ${operand(arg(1), "double")})`,
            ),
          );
        return;
      case "setjmp": {
        // It returns twice: LLVM keeps what lives across it where a second return finds it.
        declare("declare i32 @setjmp(ptr) returns_twice");
        const r = op(`call i32 @setjmp(ptr ${address(arg(0))}) returns_twice`);
        if (out !== undefined) set(out, op(`sitofp i32 ${r} to double`));
        return;
      }
      case "yk_switch":
        declare("declare void @yk_switch(ptr, ptr)");
        emit(`call void @yk_switch(ptr ${address(arg(0))}, ptr ${address(arg(1))})`);
        return;
      case "longjmp":
      case "yk_resume": {
        // It does not return: what follows it in the graph is never reached.
        const xs =
          name === "longjmp"
            ? `ptr ${address(arg(0))}, i32 ${int32Of(arg(1))}`
            : `ptr ${address(arg(0))}`;
        declare(`declare void @${name}(${name === "longjmp" ? "ptr, i32" : "ptr"}) noreturn`);
        emit(`call void @${name}(${xs}) noreturn`);
        emit("unreachable");
        body.push(`${freshLabel("after")}:`);
        return;
      }
      case "__builtin_ia32_stmxcsr": {
        const slot = fresh();
        entry.push(`  ${slot} = alloca i32, align 4`);
        declare("declare void @llvm.x86.sse.stmxcsr(ptr)");
        emit(`call void @llvm.x86.sse.stmxcsr(ptr ${slot})`);
        const v = op(`load i32, ptr ${slot}, align 4`);
        if (out !== undefined) set(out, op(`uitofp i32 ${v} to double`));
        return;
      }
      case "__builtin_frame_address": {
        const level = constantNumber(arg(0));
        if (level !== 0) throw new CLoweringError("the frame address of a frame not this one");
        declare("declare ptr @llvm.frameaddress.p0(i32)");
        if (out !== undefined) setAddress(out, op("call ptr @llvm.frameaddress.p0(i32 0)"));
        return;
      }
    }
    throw new CLoweringError(`it calls ${name}, which nothing raised defines`);
  };
  /** A number C's constant expression gives (`0`, `(0 >>> 0)`, `(1 | 0)`), where it is one. */
  const constantNumber = (v: ValueId): number | undefined => {
    const l = literalOf(v);
    if (l !== undefined) return numberLiteral(l);
    const p = producer.get(resolve(v));
    if (p?.kind !== "op" || p.inputs.length !== 2) return undefined;
    const x = constantNumber(p.inputs[0] as ValueId);
    const y = constantNumber(p.inputs[1] as ValueId);
    if (x === undefined || y === undefined) return undefined;
    switch (p.label) {
      case ">>>":
        return x >>> y;
      case "|":
        return x | y;
      case "&":
        return x & y;
      default:
        return undefined;
    }
  };
  /** A call at the C calling convention: of an external, or through a function pointer. */
  const cCall = (c: CCallee, args: readonly ValueId[], out: ValueId | undefined): void => {
    const { sig } = c;
    if (sig.method) throw new CLoweringError("a call of a method through a pointer");
    // A variadic call passes its variable arguments as one list, last, in the target's layout: the
    // C library's function is called as its `va_list` form, with the list (C_VA_LIST_FORMS).
    const variadic = sig.spelled.includes("...");
    let callee = c.name;
    let list: string | undefined;
    // (Their own entries: a C function named `constructor` has neither, #1667.)
    const counted =
      c.name === undefined || !Object.hasOwn(C_VA_COUNTED, c.name)
        ? undefined
        : C_VA_COUNTED[c.name];
    if (variadic && counted !== undefined) {
      if (args.length !== sig.params.length + 1)
        throw new CLoweringError(`a call of ${sig.spelled} with ${args.length} arguments`);
      if (constantNumber(args[counted] as ValueId) !== 0)
        throw new CLoweringError(`a call of ${c.name} with variable arguments it counts`);
    } else if (variadic) {
      const form =
        c.name === undefined || !Object.hasOwn(C_VA_LIST_FORMS, c.name)
          ? undefined
          : C_VA_LIST_FORMS[c.name];
      if (form === undefined)
        throw new CLoweringError(
          `a variadic call of ${c.name ?? "a pointer"} (${sig.spelled}), which has no va_list form`,
        );
      if (shared.vaListArgument === undefined)
        throw new CLoweringError(
          `a variadic call (${sig.spelled}) on a target whose va_list argument is not known`,
        );
      if (args.length !== sig.params.length + 1)
        throw new CLoweringError(`a call of ${sig.spelled} with ${args.length} arguments`);
      const at = address(args[sig.params.length] as ValueId);
      list =
        shared.vaListArgument === "address"
          ? at
          : op(`load ptr, ptr ${at}, align ${shared.pointerBytes}`);
      callee = form;
    } else if (args.length !== sig.params.length)
      throw new CLoweringError(`a call of ${sig.spelled} with ${args.length} arguments`);
    // (A function's address, kind `fn`, is an address at C's convention: given to the C library's
    // `atexit` or `dl_iterate_phdr`, or returned by `signal`.)
    const cAbi = (k: string) => C_ABI[k === "fn" ? "ptr" : k];
    const ret = sig.ret === "void" ? { ty: "void", ext: "" } : cAbi(sig.ret);
    if (ret === undefined) throw new CLoweringError(`a C result of kind ${sig.ret}`);
    const xs = sig.params.map((k, i) => {
      const abi = cAbi(k);
      if (abi === undefined) throw new CLoweringError(`a C argument of kind ${k}`);
      const v = args[i] as ValueId;
      const t = typeOfValue(v);
      const ext = abi.ext === "" ? "" : ` ${abi.ext}`;
      let x: string;
      if (t === "i128") {
        // C's 64-bit integers: the low 64 bits, as C converts them.
        if (abi.ty === "double" || abi.ty === "float")
          throw new CLoweringError("a BigInt passed as a C floating point value");
        const lo = op(`trunc i128 ${operand(v, "i128")} to i64`);
        x =
          abi.ty === "i64"
            ? lo
            : abi.ty === "ptr"
              ? op(`inttoptr i64 ${lo} to ptr`)
              : op(`trunc i64 ${lo} to ${abi.ty}`);
      } else if (t === "double") {
        if (abi.ty === "double") x = operand(v, "double");
        else if (abi.ty === "float") x = op(`fptrunc double ${operand(v, "double")} to float`);
        else if (abi.ty === "ptr") x = address(v);
        else if (abi.ty === "i64")
          throw new CLoweringError("a number passed as a C 64-bit integer");
        else {
          const i = int32Of(v);
          x = abi.ty === "i32" ? i : op(`trunc i32 ${i} to ${abi.ty}`);
        }
      } else throw new CLoweringError(`a ${t ?? "value of no type"} passed as C's ${k}`);
      return `${abi.ty}${ext} ${x}`;
    });
    if (list !== undefined) xs.push(`ptr ${list}`);
    const retAttr = ret.ext === "" ? "" : `${ret.ext} `;
    let fn: string;
    if (callee !== undefined) {
      const head = [
        ...sig.params.map((k) => {
          const a = cAbi(k) as { ty: string; ext: string };
          return a.ext === "" ? a.ty : `${a.ty} ${a.ext}`;
        }),
        ...(list !== undefined ? ["ptr"] : []),
      ].join(", ");
      // (A counted variadic function, given none: C's variadic call of its fixed arguments.)
      const dots = variadic && list === undefined;
      declare(`declare ${retAttr}${ret.ty} @"${callee}"(${head}${dots ? ", ..." : ""})`);
      const types = sig.params.map((k) => (cAbi(k) as { ty: string }).ty).join(", ");
      fn = dots ? `(${types}, ...) @"${callee}"` : `@"${callee}"`;
    } else fn = address(c.addr as ValueId);
    const call = `call ${retAttr}${ret.ty} ${fn}(${xs.join(", ")})`;
    if (ret.ty === "void") {
      emit(call);
      return;
    }
    const r = op(call);
    if (out === undefined) return;
    const [want] = cResult(sig.ret);
    if (want === "i128") set(out, op(`${sig.ret === "i64" ? "sext" : "zext"} i64 ${r} to i128`));
    else if (ret.ty === "double") set(out, r);
    else if (ret.ty === "float") set(out, op(`fpext float ${r} to double`));
    else if (ret.ty === "ptr") setAddress(out, r);
    else set(out, op(`${sig.ret.startsWith("i") ? "sitofp" : "uitofp"} ${ret.ty} ${r} to double`));
  };
  /** Constant data's symbol, from its kind and its array literal. */
  const dataSymbol = (kind: string, array: ValueId): string => {
    const arr = producer.get(resolve(array));
    if (arr?.label !== "ArrayLiteral") throw new CLoweringError("constant data not a literal");
    return shared.dataOf(kind, (arr.inputs as ValueId[]).map(constantOf));
  };
  /** An element of constant data: a literal, or the address of a datum, a static or a function. */
  const constantOf = (v: ValueId): DataValue => {
    const l = literalOf(v);
    if (l !== undefined) {
      const b = bigintLiteral(l);
      if (b !== undefined) return b;
      const n = numberLiteral(l);
      if (n !== undefined) return n;
    }
    const p = producer.get(resolve(v));
    if (p?.label === "u-" || (p?.label === "-" && p.inputs.length === 1)) {
      const x = constantOf(p.inputs[0] as ValueId);
      if (typeof x !== "object") return -x;
    }
    if (p?.label === "CallExpression") {
      const leaf = leafOf.get(resolve(p.inputs[0] as ValueId));
      const arg = (i: number): ValueId => p.inputs[i + 1] as ValueId;
      if (leaf === "__ykData")
        return { ref: dataSymbol(stringArg(arg(0), "constant data's kind"), arg(1)) };
      if (leaf === "__ykStatic") {
        const key = stringArg(arg(0), "a static's key");
        usedStatics.add(key);
        return { ref: staticSymbol(key) };
      }
      if (leaf === "__ykFnAddr") {
        const f = atomOf.get(resolve(arg(0)));
        if (f === undefined) throw new CLoweringError("the address of a function not an atom");
        addresses.add(f);
        return { ref: external(f) };
      }
      if (leaf === "__ykU64" || leaf === "__ykI64" || leaf === "__ykNumToBig") {
        const x = constantOf(arg(0));
        if (typeof x !== "object") {
          const big = typeof x === "bigint" ? x : BigInt(x);
          return leaf === "__ykU64"
            ? BigInt.asUintN(64, big)
            : leaf === "__ykI64"
              ? BigInt.asIntN(64, big)
              : big;
        }
      }
    }
    throw new CLoweringError("constant data of a value not a literal");
  };
  /** Where `ok` is false the program stops, as the leaf's throw would. */
  const trapUnless = (ok: string): void => {
    const good = freshLabel("ok");
    const bad = freshLabel("trap");
    emit(`br i1 ${ok}, label %${good}, label %${bad}`);
    body.push(`${bad}:`);
    emit("call void @llvm.trap()");
    emit("unreachable");
    body.push(`${good}:`);
  };

  const bigShift = (lbl: "<<" | ">>", x: string, n: ValueId): string => {
    // A BigInt shift is exact: a negative amount shifts the other way; past 127 bits, the low
    // bits are 0 (`<<`) or the sign (`>>`).
    const k = exact(n, "a shift's amount");
    const neg = op(`icmp slt i128 ${k}, 0`);
    const mag = op(`select i1 ${neg}, i128 ${op(`sub i128 0, ${k}`)}, i128 ${k}`);
    const big = op(`icmp sge i128 ${mag}, 128`);
    const m = op(`select i1 ${big}, i128 127, i128 ${mag}`);
    const left = op(`shl i128 ${x}, ${m}`);
    const leftOk = op(`select i1 ${big}, i128 0, i128 ${left}`);
    const right = op(`ashr i128 ${x}, ${m}`);
    const shl = lbl === "<<";
    return op(`select i1 ${neg}, i128 ${shl ? right : leftOk}, i128 ${shl ? leftOk : right}`);
  };

  const emitNode = (n: DucNode): void => {
    if (["literal-source", "param-source", "carry-source", "diamond-source"].includes(n.kind))
      return;
    if (n.closure !== undefined) throw new CLoweringError("a closure");
    const out = n.outputs[0] as ValueId | undefined;
    const lbl = n.label ?? "";
    const ins = n.inputs as readonly ValueId[];
    if (n.kind === "sel") {
      const t = types.get(out as ValueId) ?? "undef";
      if (t === "undef") return;
      // A branch to each of its values, as clang makes C's `?:`, not a `select`: the optimizer
      // threads a later test of the value through the branch (an ASCII byte's length 0, so its
      // mask 0x7F, so the byte itself), where through a `select` it computes every arm; it makes
      // a `select` of what is left.
      const c = truthy(ins[0] as ValueId);
      const [thenL, elseL, endL] = [freshLabel("st"), freshLabel("se"), freshLabel("sj")];
      const arm = (label: string, v: ValueId): void => {
        block(label);
        if (wide(out as ValueId)) setBits(out as ValueId, addressBits(v));
        else set(out as ValueId, operand(v, t));
        emit(`br label %${endL}`);
      };
      emit(`br i1 ${c}, label %${thenL}, label %${elseL}`);
      arm(thenL, ins[1] as ValueId);
      arm(elseL, ins[2] as ValueId);
      block(endL);
      return;
    }
    if (n.kind !== "op") throw new CLoweringError(`a ${n.kind} node`);
    if (/^\.\w+$/.test(lbl)) {
      if (memberOf(out as ValueId) === undefined)
        throw new CLoweringError(`a member read (${lbl}) is not raised C's`);
      return;
    }
    if (lbl === "NewExpression") return;
    if (lbl === "ElementAccess" && rowOf(ins[0] as ValueId) !== null) {
      // grid[s][i]: s out of the grid is undefined, whose element throws a TypeError; i out of
      // the row is undefined, as a table's element.
      const { grid, index } = rowOf(ins[0] as ValueId) as { grid: ValueId; index: ValueId };
      const { rows, length } = gridOf(grid) as { rows: ValueId[]; length: number };
      const t = gridElems(grid).t;
      if (t === undefined || t === "undef")
        throw new CLoweringError('"ElementAccess" of a table of no machine type');
      const ty = `[${rows.length} x [${length} x ${t}]]`;
      const base = gridTable(grid, ty);
      const inRange = (v: ValueId, n: number): { i: string; ok: string } => {
        const x = operand(v, "double");
        const i = op(`fptosi double ${x} to i64`);
        const whole = op(`fcmp oeq double ${op(`sitofp i64 ${i} to double`)}, ${x}`);
        const ok = op(`and i1 ${whole}, ${op(`icmp ult i64 ${i}, ${n}`)}`);
        return { i: op(`select i1 ${ok}, i64 ${i}, i64 0`), ok };
      };
      const r = inRange(index, rows.length);
      trapUnless(r.ok);
      const c = inRange(ins[1] as ValueId, length);
      const at = op(`getelementptr ${ty}, ptr ${base}, i64 0, i64 ${r.i}, i64 ${c.i}`);
      const got = op(`load ${t}, ptr ${at}`);
      if (t === "double")
        set(out as ValueId, op(`select i1 ${c.ok}, double ${got}, double 0x7FF8000000000000`));
      else {
        trapUnless(c.ok);
        set(out as ValueId, got);
      }
      return;
    }
    if (lbl === "ElementAccess" && rootOf(ins[0] as ValueId) !== null) {
      // A row of a grid, read by index: read through, above.
      if (gridOf(rootOf(ins[0] as ValueId) as ValueId) !== null) return;
    }
    if (lbl === "ArrayLiteral" && out !== undefined && gridOf(resolve(out)) !== null) {
      const grid = resolve(out);
      const { rows, length } = gridOf(grid) as { rows: ValueId[]; length: number };
      const t = gridElems(grid).t;
      if (t === undefined || t === "undef") return;
      const ty = `[${rows.length} x [${length} x ${t}]]`;
      const base = gridTable(grid, ty);
      rows.forEach((row, r) =>
        (producer.get(row) as DucNode).inputs.forEach((v, c) =>
          emit(
            `store ${t} ${operand(v as ValueId, t)}, ptr ${op(`getelementptr ${ty}, ptr ${base}, i64 0, i64 ${r}, i64 ${c}`)}`,
          ),
        ),
      );
      return;
    }
    if (lbl === "ArrayLiteral" || lbl === "[]=" || lbl === "ElementAccess") {
      const root = rootOf((lbl === "ArrayLiteral" ? out : ins[0]) as ValueId);
      const e = root === null ? undefined : elems.get(root);
      // A literal only constant data's argument (`__ykData("u8", [..])`) is no table.
      if (lbl === "ArrayLiteral" && (e?.t === undefined || e.t === "undef")) return;
      if (root === null || e?.t === undefined || e.t === "undef")
        throw new CLoweringError(`"${lbl}" of a table of no machine type`);
      const t = e.t;
      const length = (producer.get(root) as DucNode).inputs.length;
      // A table of integer constants: constant data of its integers, an element read as one.
      const it = intTableOf(root);
      if (it !== null) {
        const data = shared.constantTable(
          it.ty,
          it.items.map((x) => (it.ty === "i32" ? BigInt.asIntN(32, x) : x).toString()),
        );
        if (lbl === "ArrayLiteral") return;
        // The index: an integer in the table, else no element, which C's array does not have.
        const x = resolve(ins[1] as ValueId);
        let i: string;
        let within: string;
        const known = indexBits(x);
        if (known !== undefined) {
          i = known;
          within = op(`icmp ult i64 ${i}, ${length}`);
        } else {
          const d = operand(x, "double");
          i = op(`fptosi double ${d} to i64`);
          const whole = op(`fcmp oeq double ${op(`sitofp i64 ${i} to double`)}, ${d}`);
          within = op(`and i1 ${whole}, ${op(`icmp ult i64 ${i}, ${length}`)}`);
        }
        trapUnless(within);
        const got = op(
          `load ${it.ty}, ptr ${op(`getelementptr [${length} x ${it.ty}], ptr ${data}, i64 0, i64 ${i}`)}`,
        );
        setBits(out as ValueId, it.ext === undefined ? got : op(`${it.ext} i32 ${got} to i64`));
        return;
      }
      // A table of constants that nothing writes is constant data, not a frame filled at each
      // call. A constant: a literal, or an integer operation of constants (`(16 >>> 0)`, as the
      // raise writes a `uint32_t` table's elements), which is the number JavaScript makes of it.
      if (lbl === "ArrayLiteral" && !tables.has(root) && !isWritten(root)) {
        const items = ins.map((v) => {
          if (literalOf(resolve(v)) !== undefined) return operand(v, t);
          const n = t === "double" ? foldedNumber(v) : undefined;
          return n === undefined ? undefined : doubleConstant(n);
        });
        if (items.every((x) => x !== undefined))
          tables.set(root, shared.constantTable(t, items as string[]));
      }
      if (wideTables.has(root) || narrowTables.has(root)) {
        const ty = `[${length} x i64]`;
        const words = tableOf(root, "i64", length);
        // (A number's word: an address's or an integer's; a BigInt's: its low 64 bits, the whole
        // of it, as it is in its kind's range.)
        const word = (v: ValueId): string =>
          t === "i128" ? op(`trunc i128 ${operand(v, "i128")} to i64`) : addressBits(v);
        if (lbl === "ArrayLiteral") {
          ins.forEach((v, i) =>
            emit(
              `store i64 ${word(v)}, ptr ${op(`getelementptr ${ty}, ptr ${words}, i64 0, i64 ${i}`)}`,
            ),
          );
          return;
        }
        // (Past the end, a read is undefined, which no address and no integer is: C has none.)
        let i = indexBits(ins[1] as ValueId);
        let within: string;
        if (i !== undefined) within = op(`icmp ult i64 ${i}, ${length}`);
        else {
          const x = operand(ins[1] as ValueId, "double");
          i = op(`fptosi double ${x} to i64`);
          const whole = op(`fcmp oeq double ${op(`sitofp i64 ${i} to double`)}, ${x}`);
          within = op(`and i1 ${whole}, ${op(`icmp ult i64 ${i}, ${length}`)}`);
        }
        trapUnless(within);
        const at = op(`getelementptr ${ty}, ptr ${words}, i64 0, i64 ${i}`);
        if (lbl === "[]=") emit(`store i64 ${word(ins[2] as ValueId)}, ptr ${at}`);
        else if (t === "i128")
          emit(`store i64 ${op(`load i64, ptr ${at}`)}, ptr ${slotOf(out as ValueId, "i64")}`);
        else setBits(out as ValueId, op(`load i64, ptr ${at}`));
        return;
      }
      const base = tableOf(root, t, length);
      if (lbl === "ArrayLiteral") {
        if (base.startsWith("@")) return;
        ins.forEach((v, i) =>
          emit(
            `store ${t} ${operand(v, t)}, ptr ${op(`getelementptr [${length} x ${t}], ptr ${base}, i64 0, i64 ${i}`)}`,
          ),
        );
        return;
      }
      // The index: an integer in the table, else no element (a read: undefined; a write: one
      // past the end, which C does not have).
      let i = indexBits(ins[1] as ValueId);
      let within: string;
      if (i !== undefined) within = op(`icmp ult i64 ${i}, ${length}`);
      else {
        const x = operand(ins[1] as ValueId, "double");
        i = op(`fptosi double ${x} to i64`);
        const whole = op(`fcmp oeq double ${op(`sitofp i64 ${i} to double`)}, ${x}`);
        within = op(`and i1 ${whole}, ${op(`icmp ult i64 ${i}, ${length}`)}`);
      }
      const safe = op(`select i1 ${within}, i64 ${i}, i64 0`);
      const at = op(`getelementptr [${length} x ${t}], ptr ${base}, i64 0, i64 ${safe}`);
      if (lbl === "[]=") {
        trapUnless(within);
        emit(`store ${t} ${operand(ins[2] as ValueId, t)}, ptr ${at}`);
        return;
      }
      const got = op(`load ${t}, ptr ${at}`);
      if (t === "double")
        // undefined, read as the number it is to every use of a C value: NaN.
        set(out as ValueId, op(`select i1 ${within}, double ${got}, double 0x7FF8000000000000`));
      else {
        // undefined as a BigInt's operand throws a TypeError: the program stops.
        trapUnless(within);
        set(out as ValueId, got);
      }
      return;
    }
    if (lbl === "throw") {
      // `throw new Error("unreachable")`: C has no path here.
      emit("call void @llvm.trap()");
      emit("unreachable");
      body.push(`${freshLabel("after")}:`);
      return;
    }
    if (lbl === ",") {
      if (out !== undefined && (types.get(out) ?? "undef") !== "undef")
        copy(out, ins[ins.length - 1] as ValueId, types.get(out) as T);
      return;
    }
    if (lbl === "CallExpression") {
      const callee = resolve(ins[0] as ValueId);
      const args = ins.slice(1);
      const leaf = leafOf.get(callee);
      if (leaf !== undefined) {
        leafCall(leaf, args, out);
        return;
      }
      const mach = machine.get(callee);
      if (mach !== undefined) {
        machineCall(mach, args, out);
        return;
      }
      if (fnAtOf.has(callee)) return;
      const c = cCallee(callee);
      if (c !== undefined) {
        cCall(c, args, out);
        return;
      }
      const target = atomOf.get(callee);
      if (target !== undefined) {
        const h = shared.headers.get(target);
        if (h === undefined) throw new CLoweringError(`it calls ${target}, which is refused`);
        calls.add(target);
        const tsig = shared.atoms.get(target)?.signature;
        const callArgs = h.params.map((pt, i) => {
          const v = args[i];
          if (addressParam(tsig, h, i)) return `i64 ${v === undefined ? "0" : addressBits(v)}`;
          const k = tsig?.params[i];
          if (intParam(tsig, h, i) && intKind(k))
            return `i64 ${v === undefined ? "0" : intOfKind(v, k)}`;
          if (v === undefined) return `${pt} ${zero(pt)}`;
          if (pt === "i128") {
            const k = shared.atoms.get(target)?.signature?.params[i];
            const w = KIND_BITS[k ?? ""] ?? 127;
            if (bitsOfValue(v) > w)
              throw new CLoweringError(`an argument of ${target} may not fit its parameter`);
            if (bigParam(tsig, h, i)) return `i64 ${op(`trunc i128 ${operand(v, "i128")} to i64`)}`;
            return `i128 ${operand(v, "i128")}`;
          }
          return `${pt} ${operand(v, pt === "undef" ? undefined : pt)}`;
        });
        const rec = shared.recordOf(target);
        if (rec !== undefined) {
          // (Its record: a slot of this frame's, one for each call, as C's temporary.)
          const slot = `%r${entry.length}`;
          entry.push(
            `  ${slot} = alloca [${Math.max(rec.size, 1)} x i8], align ${Math.max(rec.align, 1)}`,
          );
          callArgs.unshift(`ptr ${slot}`);
        }
        const call = `call ${internalResult(tsig, h)} ${internal(target)}(${callArgs.join(", ")})`;
        if (h.result === "undef" || out === undefined || (types.get(out) ?? "undef") === "undef")
          emit(call);
        else if (addressResult(tsig, h) || intResult(tsig, h)) setBits(out, op(call));
        else if (bigResult(tsig, h)) set(out, op(`${bigExt(tsig?.ret)} i64 ${op(call)} to i128`));
        else set(out, op(call));
        return;
      }
      const m = memberOf(callee);
      if (m === undefined) throw new CLoweringError("a call of a value not a function here");
      const x = (): string => operand(args[0] as ValueId, "double");
      if (m.of === "Math" && (m.name === "trunc" || m.name === "floor")) {
        set(out as ValueId, op(`call double @__ykc_${m.name}(double ${x()})`));
        return;
      }
      if (m.of === "Math" && (m.name === "sqrt" || m.name === "abs")) {
        // The machine's own instructions: IEEE's square root, exactly; the sign cleared.
        const f = m.name === "abs" ? "fabs" : "sqrt";
        set(
          out as ValueId,
          intrinsic(
            `declare double @llvm.${f}.f64(double)`,
            `call double @llvm.${f}.f64(double ${x()})`,
          ),
        );
        return;
      }
      if (m.of === "Math" && m.name === "clz32") {
        // (Of an integer, its low 32 bits; the count an integer, carried as one.)
        const i = int32Of(args[0] as ValueId);
        const c = intrinsic(
          "declare i32 @llvm.ctlz.i32(i32, i1)",
          `call i32 @llvm.ctlz.i32(i32 ${i}, i1 false)`,
        );
        setBits(out as ValueId, op(`zext i32 ${c} to i64`));
        return;
      }
      if (m.of === "Number" && m.name === "isFinite") {
        if (typeOf(args[0] as ValueId) !== "double") {
          set(out as ValueId, "false");
          return;
        }
        const ab = op(`call double @llvm.fabs.f64(double ${x()})`);
        set(out as ValueId, op(`fcmp one double ${ab}, 0x7FF0000000000000`));
        return;
      }
      throw new CLoweringError(`${m.of}.${m.name} is not lowered freestanding`);
    }
    if (out === undefined) throw new CLoweringError(`"${lbl}" has no result`);
    const unary = ins.length === 1;
    if (ins.length === 2 && COMPARE_F[lbl] !== undefined) {
      const [a, b] = ins as [ValueId, ValueId];
      const [ta, tb] = [typeOf(a), typeOf(b)];
      const strictEq = /^[!=]==$/.test(lbl);
      if (ta !== tb) {
        if (strictEq) set(out, lbl.startsWith("!") ? "true" : "false");
        else throw new CLoweringError(`"${lbl}" of a ${ta} and a ${tb}`);
        return;
      }
      const pointer = (v: ValueId): boolean => addrs.has(resolve(v)) || nullPointer(resolve(v));
      if (
        ta === "double" &&
        (addrs.has(resolve(a)) || addrs.has(resolve(b))) &&
        pointer(a) &&
        pointer(b)
      )
        // (Addresses compared as the integers they are.)
        set(out, op(`icmp ${COMPARE_I[lbl]} i64 ${addressBits(a)}, ${addressBits(b)}`));
      else if (ta === "double" && integral(a) && integral(b))
        // (Integers compared as the integers they are.)
        set(out, op(`icmp ${COMPARE_I[lbl]} i64 ${addressBits(a)}, ${addressBits(b)}`));
      else if (ta === "double")
        set(out, op(`fcmp ${COMPARE_F[lbl]} double ${operand(a)}, ${operand(b)}`));
      else if (ta === "i128")
        set(
          out,
          op(`icmp ${COMPARE_I[lbl]} i128 ${exact(a, `"${lbl}"`)}, ${exact(b, `"${lbl}"`)}`),
        );
      else if (ta === "i1" && /^[!=]==?$/.test(lbl))
        set(out, op(`icmp ${lbl.startsWith("!") ? "ne" : "eq"} i1 ${operand(a)}, ${operand(b)}`));
      else throw new CLoweringError(`"${lbl}" of ${ta}`);
      return;
    }
    if (unary && lbl === "!") {
      set(out, op(`xor i1 ${truthy(ins[0] as ValueId)}, true`));
      return;
    }
    if (ins.length === 2 && (lbl === "&&" || lbl === "||")) {
      const t = types.get(out) ?? "undef";
      if (t === "undef") return;
      const [a, b] = ins as [ValueId, ValueId];
      const c = truthy(a);
      const x = operand(a, t);
      const y = operand(b, t);
      set(
        out,
        op(
          lbl === "&&"
            ? `select i1 ${c}, ${t} ${y}, ${t} ${x}`
            : `select i1 ${c}, ${t} ${x}, ${t} ${y}`,
        ),
      );
      return;
    }
    const t0 = typeOf(ins[0] as ValueId);
    if (t0 === "i128" || (!unary && typeOf(ins[1] as ValueId) === "i128")) {
      if (t0 !== "i128" || (!unary && typeOf(ins[1] as ValueId) !== "i128"))
        throw new CLoweringError(`"${lbl}" of a BigInt and a number`);
      const a = ins[0] as ValueId;
      const b = ins[1] as ValueId;
      if (unary) {
        if (lbl === "-") set(out, op(`sub i128 0, ${operand(a)}`));
        else if (lbl === "~") set(out, op(`xor i128 ${operand(a)}, -1`));
        else throw new CLoweringError(`unary "${lbl}" of a BigInt`);
        return;
      }
      const simple: Record<string, string> = {
        "+": "add",
        "-": "sub",
        "*": "mul",
        "&": "and",
        "|": "or",
        "^": "xor",
      };
      if (simple[lbl] !== undefined) {
        set(out, op(`${simple[lbl]} i128 ${operand(a)}, ${operand(b)}`));
        return;
      }
      if (lbl === "<<") {
        set(out, bigShift("<<", operand(a), b));
        return;
      }
      if (lbl === ">>") {
        set(out, bigShift(">>", exact(a, '">>"'), b));
        return;
      }
      if (lbl === "/" || lbl === "%") {
        // Of C's 64-bit integers (each within 65 bits): by their magnitudes, which a u64 holds,
        // the quotient's sign theirs, the remainder's the dividend's (as BigInt's / and %, which
        // truncate). A wider one would need the toolchain's 128-bit division: refused.
        if (bitsOfValue(a) > 65 || bitsOfValue(b) > 65)
          throw new CLoweringError(`"${lbl}" of BigInts that may exceed 64 bits`);
        const x = operand(a, "i128");
        const y = operand(b, "i128");
        // A BigInt divided by 0 throws a RangeError: the program stops.
        trapUnless(op(`icmp ne i128 ${y}, 0`));
        const xn = op(`icmp slt i128 ${x}, 0`);
        const yn = op(`icmp slt i128 ${y}, 0`);
        const mag = (v: string, neg: string): string =>
          op(
            `trunc i128 ${op(`select i1 ${neg}, i128 ${op(`sub i128 0, ${v}`)}, i128 ${v}`)} to i64`,
          );
        const ux = mag(x, xn);
        const uy = mag(y, yn);
        const q = op(`zext i64 ${op(`${lbl === "/" ? "udiv" : "urem"} i64 ${ux}, ${uy}`)} to i128`);
        const neg = lbl === "/" ? op(`xor i1 ${xn}, ${yn}`) : xn;
        set(out, op(`select i1 ${neg}, i128 ${op(`sub i128 0, ${q}`)}, i128 ${q}`));
        return;
      }
      throw new CLoweringError(`"${lbl}" of BigInts`);
    }
    if (t0 !== "double" || (!unary && typeOf(ins[1] as ValueId) !== "double"))
      throw new CLoweringError(`"${lbl}" of a ${t0}`);
    if (unary) {
      if (lbl === "~") {
        setInt32(out, op(`xor i32 ${int32Of(ins[0] as ValueId)}, -1`));
        return;
      }
      const x = operand(ins[0] as ValueId);
      if (lbl === "-") set(out, op(`fneg double ${x}`));
      else if (lbl === "+") set(out, x);
      else throw new CLoweringError(`unary "${lbl}"`);
      return;
    }
    if (addrs.has(out) && (lbl === "+" || lbl === "-")) {
      // An address and an integer: exact as integers, as it is as numbers below 2^53.
      const [a, b] = (ins as [ValueId, ValueId]).map(resolve) as [ValueId, ValueId];
      const [p, k] = addrs.has(a) ? [a, b] : [b, a];
      setBits(out, op(`${lbl === "+" ? "add" : "sub"} i64 ${addressBits(p)}, ${offsetBits(k)}`));
      return;
    }
    if (ints.has(out) && (lbl === "+" || lbl === "-")) {
      // Two integers: their sum in 64 bits, which is the number's (below 2^53 by its bits).
      const [a, b] = ins as [ValueId, ValueId];
      setBits(out, op(`${lbl === "+" ? "add" : "sub"} i64 ${addressBits(a)}, ${addressBits(b)}`));
      return;
    }
    if (ints.has(out) && lbl === "*") {
      // An integer by a positive literal: exact in 64 bits, as below 2^53 by its bits.
      const [a, b] = ins as [ValueId, ValueId];
      setBits(out, op(`mul i64 ${addressBits(a)}, ${addressBits(b)}`));
      return;
    }
    const bitwise: Record<string, string> = { "&": "and", "|": "or", "^": "xor" };
    if (lbl === "|" && ints.has(out)) {
      const s = steppedInt32(out);
      if (s !== undefined) {
        setBits(out, op(`add nsw i64 ${addressBits(s.c)}, ${s.step}`));
        return;
      }
    }
    if (bitwise[lbl] !== undefined) {
      const [a, b] = ins as [ValueId, ValueId];
      setInt32(out, op(`${bitwise[lbl]} i32 ${int32Of(a)}, ${int32Of(b)}`));
      return;
    }
    if (lbl === ">>>" && ints.has(out)) {
      const c = countedUp(out);
      if (c !== undefined) {
        setBits(out, op(`add nuw nsw i64 ${addressBits(c)}, 1`));
        return;
      }
      const d = countedDown(out);
      if (d !== undefined) {
        const x = addressBits(d);
        const zero = op(`icmp eq i64 ${x}, 0`);
        setBits(out, op(`select i1 ${zero}, i64 4294967295, i64 ${op(`add nsw i64 ${x}, -1`)}`));
        return;
      }
    }
    if (lbl === "<<" || lbl === ">>" || lbl === ">>>") {
      const [a, b] = ins as [ValueId, ValueId];
      const k = op(`and i32 ${int32Of(b)}, 31`);
      const v = int32Of(a);
      const r = op(`${lbl === "<<" ? "shl" : lbl === ">>" ? "ashr" : "lshr"} i32 ${v}, ${k}`);
      setInt32(out, r, lbl === ">>>");
      return;
    }
    const x = operand(ins[0] as ValueId);
    const y = operand(ins[1] as ValueId);
    if (ARITH_F[lbl] !== undefined) {
      set(out, op(`${ARITH_F[lbl]} double ${x}, ${y}`));
      return;
    }
    if (lbl === "%") {
      // C's `%` of integers: exact as an integer's remainder, the dividend's sign kept (-0 where
      // a negative dividend leaves 0), NaN for 0. Of other numbers it is fmod, the C library's.
      const [a, b] = ins as [ValueId, ValueId];
      if (bitsOfValue(a) > 63 || bitsOfValue(b) > 63)
        throw new CLoweringError('"%" of numbers not known to be integers');
      const xi = integral(a) ? addressBits(a) : op(`fptosi double ${x} to i64`);
      const yi = integral(b) ? addressBits(b) : op(`fptosi double ${y} to i64`);
      const zero = op(`icmp eq i64 ${yi}, 0`);
      const safe = op(`select i1 ${zero}, i64 1, i64 ${yi}`);
      const r = op(`sitofp i64 ${op(`srem i64 ${xi}, ${safe}`)} to double`);
      const signed = op(`call double @llvm.copysign.f64(double ${r}, double ${x})`);
      set(out, op(`select i1 ${zero}, double 0x7FF8000000000000, double ${signed}`));
      return;
    }
    throw new CLoweringError(`the operation "${lbl}"`);
  };

  const emitItems = (items: readonly ScopeItem[]): void => {
    for (const it of items) {
      if (it.kind === "node") emitNode(it.node);
      else if (it.kind === "branch") emitBranch(it.branch);
      else emitLoop(it.node);
    }
  };
  const emitScope = (scope: string | undefined): void =>
    emitItems(planner.ordered(planner.itemsOf(scope)));
  const block = (name: string): void => void body.push(`${name}:`);
  /** Whether a boolean is a condition's truth: the condition, or what it is C's truth of (`(x ? 1 : 0) !== 0`). */
  const sameTruth = (x0: ValueId, c0: ValueId): boolean => {
    const x = resolve(x0);
    let c = resolve(c0);
    for (let depth = 0; depth < 8; depth++) {
      if (c === x) return true;
      const p = producer.get(c);
      const ps = (p?.inputs as ValueId[] | undefined)?.map(resolve) ?? [];
      if (
        p?.kind === "op" &&
        p.label === "!==" &&
        ps.length === 2 &&
        intLiteral(ps[1] as ValueId) === 0n
      )
        c = ps[0] as ValueId;
      else if (
        p?.kind === "sel" &&
        ps.length === 3 &&
        intLiteral(ps[1] as ValueId) === 1n &&
        intLiteral(ps[2] as ValueId) === 0n
      )
        c = ps[0] as ValueId;
      else return false;
    }
    return false;
  };
  /** The operators a `&&`'s right operand may be made of to be computed where it is not read: none traps or writes. */
  const PURE = new Set([
    "===",
    "!==",
    "<",
    "<=",
    ">",
    ">=",
    "!",
    "~",
    "&",
    "|",
    "^",
    "<<",
    ">>",
    ">>>",
    "+",
    "-",
    "*",
  ]);
  const emitBranch = (b: DucBranch): void => {
    const joins = g.nodes.filter((n) => owners.get(n.id)?.id === b.id);
    // `a && b` or `a || b` of booleans, `b` a few comparisons and sums of values already made: a
    // select of `b`, as clang makes it (`select a, b, false`), not a branch around `b` and a join.
    // The optimizer folds a join of two compares into a select early, in the inverted form
    // (`select (c == 32), false, (c != 9)`) that its chain of compares does not take, so the
    // whitespace test `c != ' ' && c != '\t' && c != '\n' && c != '\r'` was half a switch and a
    // frozen `and`; of selects it is one switch, as clang's.
    if (joins.length === 1) {
      const j = joins[0] as DucNode;
      const o = j.outputs[0] as ValueId;
      const and = sameTruth(j.inputs[2] as ValueId, b.cond);
      const or = !and && sameTruth(j.inputs[1] as ValueId, b.cond);
      const side = and ? "t" : "e";
      const items = planner.itemsOf(sidePath(b, side));
      const other = planner.itemsOf(sidePath(b, and ? "e" : "t"));
      if (
        (and || or) &&
        types.get(o) === "i1" &&
        other.length === 0 &&
        items.length <= 6 &&
        items.every(
          (it) =>
            it.kind === "node" &&
            (it.node.kind === "literal-source" ||
              (it.node.kind === "op" && PURE.has(it.node.label ?? "")) ||
              (it.node.kind === "sel" && owners.get(it.node.id) === undefined)),
        )
      ) {
        const c = truthy(b.cond);
        emitScope(sidePath(b, side));
        const v = operand(j.inputs[and ? 1 : 2] as ValueId, "i1");
        set(o, op(and ? `select i1 ${c}, i1 ${v}, i1 false` : `select i1 ${c}, i1 true, i1 ${v}`));
        return;
      }
    }
    const thenL = freshLabel("then");
    const elseL = freshLabel("else");
    const endL = freshLabel("end");
    emit(`br i1 ${truthy(b.cond)}, label %${thenL}, label %${elseL}`);
    for (const [side, name, input] of [
      ["t", thenL, 1],
      ["e", elseL, 2],
    ] as const) {
      block(name);
      emitScope(sidePath(b, side));
      for (const j of joins) {
        const o = j.outputs[0] as ValueId;
        const t = types.get(o) ?? "undef";
        if (t === "undef") continue;
        // (Where the value is the condition's own truth, it is what the side says: a constant,
        // so the next test of the join is a branch the optimizer threads.)
        if (t === "i1" && sameTruth(j.inputs[input] as ValueId, b.cond))
          set(o, side === "t" ? "true" : "false");
        else copy(o, j.inputs[input] as ValueId, t);
      }
      emit(`br label %${endL}`);
    }
    block(endL);
  };
  /**
   * The carry a loop's `break` sets, where its condition is that carry's negation and, after it,
   * the rest (`!broken && …`, as a `break` is lifted): a round that sets it ends the loop at its
   * end, not at the head's test, which then reads nothing else (`&&` stops at its first operand)
   * and is false. The optimizer does not always see the flag false through the round that clears
   * it, and tests it again in every one.
   */
  const stopCarry = (rec: DucLoop): ValueId | undefined => {
    const carries = new Set(rec.carry.map(resolve));
    let v = resolve(rec.cond as ValueId);
    for (let depth = 0; depth < 8; depth++) {
      const p = producer.get(v);
      if (p === undefined) return undefined;
      if (p.kind === "op" && p.label === "!" && p.inputs.length === 1) {
        const c = resolve(p.inputs[0] as ValueId);
        return carries.has(c) && typeOf(c) === "i1" ? c : undefined;
      }
      // (`a && b`: an operator, or the select of `b` where `a` holds and of `a` where it does not.)
      if (p.kind === "sel" && p.inputs.length === 3) {
        const [a, , e] = (p.inputs as ValueId[]).map(resolve);
        if (a !== e) return undefined;
        v = a as ValueId;
        continue;
      }
      if (p.kind !== "op" || p.label !== "&&" || p.inputs.length !== 2) return undefined;
      v = resolve(p.inputs[0] as ValueId);
    }
    return undefined;
  };
  const emitLoop = (loop: DucNode): void => {
    const rec = loop.loop as DucLoop;
    const bodyPath = bodyPathOf(loop);
    const typed = (v: ValueId): T => types.get(v) ?? "undef";
    rec.carry.forEach((c, i) => {
      if (typed(c) !== "undef") copy(c, loop.inputs[i] as ValueId, typed(c));
    });
    const head = freshLabel("loop");
    const inner = freshLabel("body");
    const exit = freshLabel("exit");
    emit(`br label %${head}`);
    block(head);
    const items = planner.ordered(planner.itemsOf(bodyPath));
    const forCond = new Set<ScopeItem>();
    const want = [resolve(rec.cond as ValueId)];
    const producedBy = new Map<ValueId, ScopeItem>();
    for (const it of items) for (const v of planner.producesOf(it)) producedBy.set(v, it);
    while (want.length > 0) {
      const v = want.pop() as ValueId;
      const it = producedBy.get(v);
      if (it === undefined || forCond.has(it)) continue;
      forCond.add(it);
      want.push(...planner.needsOf(it));
    }
    emitItems(items.filter((it) => forCond.has(it)));
    emit(`br i1 ${truthy(rec.cond as ValueId)}, label %${inner}, label %${exit}`);
    block(inner);
    emitItems(items.filter((it) => !forCond.has(it)));
    // (Every next value read before any is written: they are the next round's together.)
    const next = rec.next.map((nv, i) => {
      const c = rec.carry[i] as ValueId;
      const t = typed(c);
      return t === "undef" ? undefined : wide(c) ? addressBits(nv) : operand(nv, t);
    });
    next.forEach((r, i) => {
      const c = rec.carry[i] as ValueId;
      if (r === undefined) return;
      if (wide(c)) setBits(c, r);
      else set(c, r);
    });
    const stop = stopCarry(rec);
    if (stop !== undefined) emit(`br i1 ${truthy(stop)}, label %${exit}, label %${head}`);
    else emit(`br label %${head}`);
    block(exit);
    loop.outputs.forEach((v, i) => {
      const t = typed(v);
      if (t !== "undef") copy(v, rec.carry[i] as ValueId, t);
    });
  };

  params.forEach((p, i) => {
    if (addressParam(atom.signature, header, i) || intParam(atom.signature, header, i))
      setBits(p.outputs[0] as ValueId, `%p${i}`);
    else if (bigParam(atom.signature, header, i))
      set(p.outputs[0] as ValueId, op(`${bigExt(atom.signature?.params[i])} i64 %p${i} to i128`));
    else if (header.params[i] !== "undef") set(p.outputs[0] as ValueId, `%p${i}`);
  });
  emitScope(undefined);
  const resultValue = g.obs[0] as ValueId;
  if (header.result === "undef") emit("ret void");
  else if (resultValue === undefined) {
    emit("call void @llvm.trap()");
    emit("unreachable");
  } else if (header.result === "i128") {
    const k = atom.signature?.ret;
    const w = KIND_BITS[k ?? ""] ?? 127;
    if (bitsOfValue(resultValue) > w)
      throw new CLoweringError("its result may not fit its return type");
    if (bigResult(atom.signature, header))
      emit(`ret i64 ${op(`trunc i128 ${operand(resultValue, "i128")} to i64`)}`);
    else emit(`ret i128 ${operand(resultValue, "i128")}`);
  } else if (addressResult(atom.signature, header)) emit(`ret i64 ${addressBits(resultValue)}`);
  else if (intResult(atom.signature, header) && intKind(atom.signature?.ret))
    emit(`ret i64 ${intOfKind(resultValue, atom.signature.ret)}`);
  else emit(`ret ${header.result} ${operand(resultValue, header.result)}`);
  if (record !== undefined && !recordMade)
    throw new CLoweringError("its record result is not made in a block of its own");
  const head = [
    ...(record !== undefined ? ["ptr %ret"] : []),
    ...header.params.map((t, i) => `${internalParam(atom.signature, header, i)} %p${i}`),
  ].join(", ");
  const text = [
    `define internal ${internalResult(atom.signature, header)} ${internal(name)}(${head}) ${FREESTANDING}${INLINE[atom.inline ?? ""] ?? ""} {`,
    "entry:",
    ...entry,
    ...body,
    "}",
    "",
  ].join("\n");
  return { text, calls, addresses, statics: usedStatics };
}
