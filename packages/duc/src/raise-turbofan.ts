// SPDX-License-Identifier: Apache-2.0
/**
 * V8's built-ins from the graphs V8's own compiler builds (#1366, DEC-DUC-V8-BUILTIN-GRAPHS-001).
 *
 * Node's `mksnapshot` compiles every Torque and CSA built-in to a TurboFan graph;
 * `scripts/v8-builtin-graphs.mjs` keeps each one's graph after `V8.TFCSAEarlyOptimization`
 * (`vendor/v8/torque/graphs/`). That graph is machine operations with every CSA macro inlined, before
 * V8 lowers allocation. This module writes it as C++ in a plain C subset (fixed-width integers,
 * doubles, `goto`), which the C front end (`raise-c.ts`) raises to atoms. It is mechanical: each
 * operator is written as its machine meaning, and an operator it does not know is refused with a
 * reason, never guessed.
 *
 * What the C expects of its callers and its leaves (the convention lane:native's heap and calls meet):
 *
 * - **A built-in is `uint64_t V8B_<Name>(uint64_t fp, uint64_t p_m1, uint64_t p0, ...)`.** The
 *   parameters are the graph's, Parameter[-1] (a JavaScript built-in's target; 0 for a stub) through
 *   Parameter[params - 2] (the context). `fp` is the frame pointer V8 would give it: a JavaScript
 *   built-in reads its receiver and arguments above it, at V8's offsets; `[fp]` is the caller's frame
 *   pointer. A built-in calling another passes a frame of its own, `{fp, 0}`.
 * - **A float parameter or result crosses a call as its bits** (every C parameter is `uint64_t`).
 * - **Values are V8's.** Tagged values are V8's tagged words over V8's object layout
 *   (DEC-DUC-V8-OBJECT-MODEL-001); loads and stores are at V8's offsets.
 * - **Exceptions are V8's C++ convention.** A call that throws returns the `exception` root; the
 *   thrown value is in the isolate's exception slot. A call with a handler in the graph jumps to it
 *   with the value taken from the slot; a call without one returns the `exception` root to its caller.
 * - **The leaves, all `extern`:**
 *   - `yk_v8_root_<name>`: V8's roots;
 *   - `yk_v8_heap_<name>`: other heap constants, by what V8 prints of them (`heapLabels`);
 *   - `yk_v8_ext_<name>`: V8's external references;
 *   - `yk_v8_builtin_<Name>`: a built-in's Code object, where a graph uses one as a value;
 *   - `yk_v8_allocate(size, young)`: allocation (`AllocateRaw`), before V8 lowers it;
 *   - `yk_v8_write_barrier(object, slot, value)`: after a store whose barrier is not `NoWriteBarrier`;
 *   - `yk_v8_stack_pointer_greater_than(limit)`: the stack check;
 *   - `yk_v8_call_code_<n>(target, fp, ...)` and `yk_v8_call_address_<n>(target, ...)`: a call
 *     through a target computed at run time (a built-in pointer, an inline cache's handler, code a
 *     C function returned), which the leaf maps to its raised function;
 *   - `yk_v8_second_result`: a call's second result (V8 returns it in a second register);
 *   - `yk_v8_isolate_root`: the root register's value;
 *   - `yk_v8_cfn_<name>(...)`: a C function V8 calls directly, by its external reference's name;
 *   - `v8::internal::Runtime_<Name>(argc, args, isolate)`: V8's runtime functions (shaved from
 *     `src/runtime` by the C++ front end), with `args` pointing at the first argument and the rest
 *     below it, as V8's `RuntimeArguments` reads them, and `yk_v8_isolate` as the isolate.
 */

import { createHash } from "node:crypto";

export class RaiseTurbofanError extends Error {}

/** A node of a vendored graph: its inputs in input order, as [node id, value/effect/control/frame]. */
export interface TfNode {
  readonly id: number;
  readonly op: string;
  readonly label: string;
  readonly root?: string;
  readonly bits?: string;
  readonly in: readonly (readonly [number, "v" | "e" | "c" | "f"])[];
}

/** A vendored graph (`vendor/v8/torque/graphs/<builtin>.json`). */
export interface TfGraph {
  readonly builtin: string;
  readonly v8: string;
  readonly phase: string;
  readonly params: number;
  readonly nodes: readonly TfNode[];
}

/** A machine value's C type. */
type CType = "u32" | "u64" | "f64" | "f32";

const C_TYPE: Readonly<Record<CType, string>> = {
  u32: "uint32_t",
  u64: "uint64_t",
  f64: "double",
  f32: "float",
};

/** The C function name of a built-in. */
export function builtinFunction(name: string): string {
  return `V8B_${name}`;
}

/** An identifier from any text: letters, digits and underscores, with a hash where it shortens. */
function ident(text: string): string {
  const s = text.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return s.length > 0 ? s : "anon";
}

/** A memory representation in a label (`kRepWord32|kTypeInt32`): its width and how it reads. */
interface Rep {
  readonly c: string;
  readonly value: CType;
  readonly tagged: boolean;
}

function repOf(label: string, node: number): Rep {
  const m = /kRep(\w+?)(?:\|kType(\w+))?(?:[,\]])/.exec(label);
  if (m === null) throw new RaiseTurbofanError(`node ${node}: no representation in ${label}`);
  const signed = m[2] === "Int32" || m[2] === "Int64" || m[2] === "Int16" || m[2] === "Int8";
  switch (m[1]) {
    case "Bit":
    case "Word8":
      return { c: signed ? "int8_t" : "uint8_t", value: "u32", tagged: false };
    case "Word16":
      return { c: signed ? "int16_t" : "uint16_t", value: "u32", tagged: false };
    case "Word32":
      return { c: "uint32_t", value: "u32", tagged: false };
    case "Word64":
      return { c: "uint64_t", value: "u64", tagged: false };
    case "Tagged":
    case "TaggedSigned":
    case "TaggedPointer":
    case "MapWord":
      return { c: "uint64_t", value: "u64", tagged: true };
    case "Float64":
      return { c: "double", value: "f64", tagged: false };
    case "Float32":
      return { c: "float", value: "f32", tagged: false };
    default:
      throw new RaiseTurbofanError(`node ${node}: representation kRep${m[1]}`);
  }
}

/** Binary operators by opcode: [operand type, result type, C expression over `a` and `b`]. */
const BINARY: Readonly<Record<string, readonly [CType, CType, string]>> = {
  Word32And: ["u32", "u32", "a & b"],
  Word32Or: ["u32", "u32", "a | b"],
  Word32Xor: ["u32", "u32", "a ^ b"],
  Word32Shl: ["u32", "u32", "a << (b & 31)"],
  Word32Shr: ["u32", "u32", "a >> (b & 31)"],
  Word32Sar: ["u32", "u32", "(uint32_t)((int32_t)a >> (b & 31))"],
  Word32Equal: ["u32", "u32", "(uint32_t)(a == b)"],
  Int32Add: ["u32", "u32", "a + b"],
  Int32Sub: ["u32", "u32", "a - b"],
  Int32Mul: ["u32", "u32", "a * b"],
  Int32Div: [
    "u32",
    "u32",
    "b == 0 ? 0u : b == 0xffffffffu ? 0u - a : (uint32_t)((int32_t)a / (int32_t)b)",
  ],
  Int32Mod: ["u32", "u32", "b == 0 || b == 0xffffffffu ? 0u : (uint32_t)((int32_t)a % (int32_t)b)"],
  Uint32Div: ["u32", "u32", "b == 0 ? 0u : a / b"],
  Uint32Mod: ["u32", "u32", "b == 0 ? 0u : a % b"],
  Int32LessThan: ["u32", "u32", "(uint32_t)((int32_t)a < (int32_t)b)"],
  Int32LessThanOrEqual: ["u32", "u32", "(uint32_t)((int32_t)a <= (int32_t)b)"],
  Uint32LessThan: ["u32", "u32", "(uint32_t)(a < b)"],
  Uint32LessThanOrEqual: ["u32", "u32", "(uint32_t)(a <= b)"],
  Word64And: ["u64", "u64", "a & b"],
  Word64Or: ["u64", "u64", "a | b"],
  Word64Xor: ["u64", "u64", "a ^ b"],
  Word64Shl: ["u64", "u64", "a << (b & 63)"],
  Word64Shr: ["u64", "u64", "a >> (b & 63)"],
  Word64Sar: ["u64", "u64", "(uint64_t)((int64_t)a >> (b & 63))"],
  Word64Equal: ["u64", "u32", "(uint32_t)(a == b)"],
  Int64Add: ["u64", "u64", "a + b"],
  Int64Sub: ["u64", "u64", "a - b"],
  Int64Mul: ["u64", "u64", "a * b"],
  Int64Div: [
    "u64",
    "u64",
    "b == 0 ? (uint64_t)0 : b == ~(uint64_t)0 ? (uint64_t)0 - a : (uint64_t)((int64_t)a / (int64_t)b)",
  ],
  Int64Mod: [
    "u64",
    "u64",
    "b == 0 || b == ~(uint64_t)0 ? (uint64_t)0 : (uint64_t)((int64_t)a % (int64_t)b)",
  ],
  Int64LessThan: ["u64", "u32", "(uint32_t)((int64_t)a < (int64_t)b)"],
  Int64LessThanOrEqual: ["u64", "u32", "(uint32_t)((int64_t)a <= (int64_t)b)"],
  Uint64LessThan: ["u64", "u32", "(uint32_t)(a < b)"],
  Uint64LessThanOrEqual: ["u64", "u32", "(uint32_t)(a <= b)"],
  Float64Add: ["f64", "f64", "a + b"],
  Float64Sub: ["f64", "f64", "a - b"],
  Float64Mul: ["f64", "f64", "a * b"],
  Float64Div: ["f64", "f64", "a / b"],
  Float64Mod: ["f64", "f64", "fmod(a, b)"],
  Float64Pow: ["f64", "f64", "v8::base::ieee754::pow(a, b)"],
  Float64Atan2: ["f64", "f64", "v8::base::ieee754::atan2(a, b)"],
  Float64Max: [
    "f64",
    "f64",
    "a > b ? a : a < b ? b : a == b ? (__builtin_signbit(a) ? b : a) : a + b",
  ],
  Float64Min: [
    "f64",
    "f64",
    "a < b ? a : a > b ? b : a == b ? (__builtin_signbit(a) ? a : b) : a + b",
  ],
  Float64Equal: ["f64", "u32", "(uint32_t)(a == b)"],
  Float64LessThan: ["f64", "u32", "(uint32_t)(a < b)"],
  Float64LessThanOrEqual: ["f64", "u32", "(uint32_t)(a <= b)"],
  Float32Add: ["f32", "f32", "a + b"],
  Float32Sub: ["f32", "f32", "a - b"],
  Float32Mul: ["f32", "f32", "a * b"],
  Float32Equal: ["f32", "u32", "(uint32_t)(a == b)"],
};

/** Unary operators by opcode: [operand type, result type, C expression over `a`]. */
const UNARY: Readonly<Record<string, readonly [CType, CType, string]>> = {
  Word32Clz: ["u32", "u32", "a == 0 ? 32u : (uint32_t)__builtin_clz(a)"],
  TruncateInt64ToInt32: ["u64", "u32", "(uint32_t)a"],
  ChangeInt32ToInt64: ["u32", "u64", "(uint64_t)(int64_t)(int32_t)a"],
  ChangeUint32ToUint64: ["u32", "u64", "(uint64_t)a"],
  ChangeInt32ToFloat64: ["u32", "f64", "(double)(int32_t)a"],
  ChangeUint32ToFloat64: ["u32", "f64", "(double)a"],
  ChangeFloat32ToFloat64: ["f32", "f64", "(double)a"],
  ChangeFloat64ToInt64: ["f64", "u64", "(uint64_t)(int64_t)a"],
  ChangeFloat64ToUint32: ["f64", "u32", "(uint32_t)a"],
  ChangeFloat64ToUint64: ["f64", "u64", "(uint64_t)a"],
  RoundInt64ToFloat64: ["u64", "f64", "(double)(int64_t)a"],
  RoundUint64ToFloat64: ["u64", "f64", "(double)a"],
  RoundInt32ToFloat32: ["u32", "f32", "(float)(int32_t)a"],
  // x64's cvttsd2si: truncation, and the minimum integer when out of range or NaN.
  RoundFloat64ToInt32: [
    "f64",
    "u32",
    "a > -2147483649.0 && a < 2147483648.0 ? (uint32_t)(int32_t)a : 0x80000000u",
  ],
  TruncateFloat32ToInt32: [
    "f32",
    "u32",
    "a > -2147483649.0f && a < 2147483648.0f ? (uint32_t)(int32_t)a : 0x80000000u",
  ],
  TruncateFloat64ToFloat32: ["f64", "f32", "(float)a"],
  // ECMAScript's ToInt32 on a double (V8's DoubleToInt32).
  TruncateFloat64ToWord32: ["f64", "u32", "(uint32_t)v8::internal::DoubleToInt32_NoInline(a)"],
  Float64Abs: ["f64", "f64", "__builtin_fabs(a)"],
  Float64Neg: ["f64", "f64", "-a"],
  Float64Sqrt: ["f64", "f64", "__builtin_sqrt(a)"],
  Float64RoundDown: ["f64", "f64", "__builtin_floor(a)"],
  Float64RoundUp: ["f64", "f64", "__builtin_ceil(a)"],
  Float64RoundTruncate: ["f64", "f64", "__builtin_trunc(a)"],
  Float64RoundTiesEven: ["f64", "f64", "rint(a)"],
  Float64SilenceNaN: ["f64", "f64", "a != a ? a + 0.0 : a"],
  Float64ExtractHighWord32: ["f64", "u32", "(uint32_t)(bit_cast<uint64_t>(a) >> 32)"],
  Float64ExtractLowWord32: ["f64", "u32", "(uint32_t)bit_cast<uint64_t>(a)"],
  Float32Abs: ["f32", "f32", "a < 0.0f || (a == 0.0f && __builtin_signbit(a)) ? -a : a"],
  BitcastFloat64ToInt64: ["f64", "u64", "bit_cast<uint64_t>(a)"],
  BitcastInt64ToFloat64: ["u64", "f64", "bit_cast<double>(a)"],
  BitcastFloat32ToInt32: ["f32", "u32", "bit_cast<uint32_t>(a)"],
  BitcastInt32ToFloat32: ["u32", "f32", "bit_cast<float>(a)"],
  BitcastTaggedToWord: ["u64", "u64", "a"],
  BitcastTaggedToWordForTagAndSmiBits: ["u64", "u64", "a"],
  BitcastWordToTagged: ["u64", "u64", "a"],
  BitcastWordToTaggedSigned: ["u64", "u64", "a"],
};

/** Float64 operators that are V8's ieee754 functions (shaved from `src/base/ieee754.cc`). */
const IEEE754 = [
  "Acos",
  "Acosh",
  "Asin",
  "Asinh",
  "Atan",
  "Atanh",
  "Cbrt",
  "Cos",
  "Cosh",
  "Exp",
  "Expm1",
  "Log",
  "Log10",
  "Log1p",
  "Log2",
  "Sin",
  "Sinh",
  "Tan",
  "Tanh",
];

/** Operators with an overflow projection: [operand type, builtin, C type of the operands]. */
const OVERFLOW: Readonly<Record<string, readonly [CType, string, string]>> = {
  Int32AddWithOverflow: ["u32", "__builtin_add_overflow", "int32_t"],
  Int32SubWithOverflow: ["u32", "__builtin_sub_overflow", "int32_t"],
  Int32MulWithOverflow: ["u32", "__builtin_mul_overflow", "int32_t"],
  Int64AddWithOverflow: ["u64", "__builtin_add_overflow", "int64_t"],
  Int64SubWithOverflow: ["u64", "__builtin_sub_overflow", "int64_t"],
  Int64MulWithOverflow: ["u64", "__builtin_mul_overflow", "int64_t"],
};

/** Nodes that end a block by transferring control themselves. */
const TRANSFER = new Set(["Branch", "Switch", "Return", "Throw", "TailCall"]);

/** Nodes that begin a block. */
const BLOCK_START = new Set([
  "Start",
  "Merge",
  "Loop",
  "IfTrue",
  "IfFalse",
  "IfSuccess",
  "IfException",
  "IfValue",
  "IfDefault",
]);

/** The C++ of one or more built-ins, and the leaves and other built-ins it names. */
export interface RaisedBuiltins {
  readonly source: string;
  /** Built-ins called that are not in the set (hand-written assembly, or not vendored). */
  readonly calls: readonly string[];
  readonly runtime: readonly string[];
  readonly roots: readonly string[];
  readonly heap: readonly string[];
  /**
   * What V8 prints of each heap constant in `heap` (`<String[1]: #,>`): how a heap finds or makes
   * it. Every one in V8 12.4's built-ins Node uses is an internalized string.
   */
  readonly heapLabels: Readonly<Record<string, string>>;
  readonly externals: readonly string[];
  /** Built-ins whose Code object a graph uses as a value (a new closure's code), by name. */
  readonly builtinValues: readonly string[];
  /** C functions V8's code calls directly (CallCFunction), by external reference name. */
  readonly cfunctions: readonly string[];
}

interface Externs {
  roots: Set<string>;
  /** Other heap constants: the name of each, and what V8 prints of it (`<String[1]: #,>`). */
  heap: Map<string, string>;
  externals: Set<string>;
  builtinValues: Set<string>;
  runtime: Set<string>;
  /** Built-ins called, with the number of arguments a call passes them (after the frame). */
  calls: Map<string, number>;
  /** C functions called directly, with their argument counts. */
  cfunctions: Map<string, number>;
  /** Dispatch leaves for calls through computed targets, with their parameter counts. */
  dispatch: Map<string, number>;
}

/** The C++ of a set of built-ins, each a function calling the others by name. */
export function turbofanToCpp(graphs: readonly TfGraph[]): RaisedBuiltins {
  const byName = new Map(graphs.map((g) => [g.builtin, g]));
  const ext: Externs = {
    roots: new Set(),
    heap: new Map(),
    externals: new Set(),
    builtinValues: new Set(),
    runtime: new Set(),
    calls: new Map(),
    cfunctions: new Map(),
    dispatch: new Map(),
  };
  const bodies = graphs.map((g) => new FunctionWriter(g, byName, ext).write());
  const sorted = (s: Set<string>): string[] => [...s].sort();
  const decls: string[] = [];
  for (const r of sorted(ext.roots)) decls.push(`extern "C" uint64_t yk_v8_root_${r};`);
  for (const h of [...ext.heap.keys()].sort()) decls.push(`extern "C" uint64_t yk_v8_heap_${h};`);
  for (const e of sorted(ext.externals)) decls.push(`extern "C" uint64_t yk_v8_ext_${e};`);
  for (const b of sorted(ext.builtinValues)) decls.push(`extern "C" uint64_t yk_v8_builtin_${b};`);
  for (const [f, k] of [...ext.dispatch].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    decls.push(
      `extern "C" uint64_t ${f}(${Array.from({ length: k }, () => "uint64_t").join(", ")});`,
    );
  for (const [f, k] of [...ext.cfunctions].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    decls.push(
      `extern "C" uint64_t yk_v8_cfn_${f}(${Array.from({ length: k }, () => "uint64_t").join(", ")});`,
    );
  const runtimeDecls = sorted(ext.runtime).map(
    (r) => `uint64_t Runtime_${r}(int args_length, uint64_t* args, void* isolate);`,
  );
  const calls = [...ext.calls.keys()].filter((c) => !byName.has(c)).sort();
  const protos = [...graphs.map((g) => g.builtin), ...calls].map((name) => {
    const g = byName.get(name);
    // A built-in not in the set: the frame, then the arguments its calls pass.
    const params =
      g === undefined
        ? [
            "uint64_t fp",
            ...Array.from({ length: ext.calls.get(name) as number }, () => "uint64_t"),
          ].join(", ")
        : signature(g);
    return `extern "C" uint64_t ${builtinFunction(name)}(${params});`;
  });
  const source = `// Generated by raise-turbofan.ts from V8 ${graphs[0]?.v8 ?? ""}'s graphs (${graphs[0]?.phase ?? ""}).
// Do not edit: regenerate from vendor/v8/torque/graphs (#1366).
#include <stdint.h>

template <class To, class From>
To bit_cast(From from) { return __builtin_bit_cast(To, from); }
extern "C" double fmod(double, double);
extern "C" double rint(double);
extern "C" void abort(void);
namespace v8 {
namespace base { namespace ieee754 {
${["pow", "atan2", ...IEEE754.map((f) => f.toLowerCase())].map((f) => `double ${f}(double${f === "pow" || f === "atan2" ? ", double" : ""});`).join("\n")}
} }
namespace internal {
int32_t DoubleToInt32_NoInline(double);
${runtimeDecls.join("\n")}
}
}
extern "C" void* yk_v8_isolate;
extern "C" uint64_t yk_v8_isolate_root;
extern "C" uint64_t yk_v8_second_result;
extern "C" uint64_t yk_v8_allocate(uint64_t size, uint32_t young);
extern "C" void yk_v8_write_barrier(uint64_t object, uint64_t slot, uint64_t value);
extern "C" uint32_t yk_v8_stack_pointer_greater_than(uint64_t limit);
${decls.join("\n")}

${protos.join("\n")}

${bodies.join("\n\n")}
`;
  return {
    source,
    calls,
    runtime: sorted(ext.runtime),
    roots: sorted(ext.roots),
    heap: [...ext.heap.keys()].sort(),
    heapLabels: Object.fromEntries([...ext.heap].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    externals: sorted(ext.externals),
    builtinValues: sorted(ext.builtinValues),
    cfunctions: [...ext.cfunctions.keys()].sort(),
  };
}

/** A built-in's C parameter list: the frame pointer, then Parameter[-1] .. Parameter[params - 2]. */
function signature(g: TfGraph): string {
  const ps = ["uint64_t fp"];
  for (let i = -1; i <= g.params - 2; i++) ps.push(`uint64_t ${paramName(i)}`);
  return ps.join(", ");
}

function paramName(i: number): string {
  return i < 0 ? `p_m${-i}` : `p${i}`;
}

/** One built-in's C function. */
class FunctionWriter {
  private readonly nodes = new Map<number, TfNode>();
  /** Each node's users, with the kind of edge. */
  private readonly users = new Map<number, [number, string][]>();
  /** The block each node belongs to (the id of the node that begins it), for placed nodes. */
  private readonly blockOf = new Map<number, number>();
  /** Blocks by their first node, each with its control nodes in order. */
  private readonly blocks = new Map<number, number[]>();
  private readonly idom = new Map<number, number>();
  /** Declared variables: name to C type. */
  private readonly vars = new Map<string, string>();
  /** Where each pure node has been computed (blocks), for reuse in the blocks they dominate. */
  private readonly computedIn = new Map<number, Set<number>>();
  private readonly types = new Map<number, CType>();
  private out: string[] = [];
  private current = -1;

  constructor(
    private readonly g: TfGraph,
    private readonly byName: ReadonlyMap<string, TfGraph>,
    private readonly ext: Externs,
  ) {
    for (const n of g.nodes) this.nodes.set(n.id, n);
    for (const n of g.nodes)
      for (const [src, kind] of n.in) {
        const list = this.users.get(src) ?? [];
        list.push([n.id, kind]);
        this.users.set(src, list);
      }
  }

  private fail(n: TfNode, why: string): never {
    throw new RaiseTurbofanError(`${this.g.builtin}: node ${n.id} ${n.label}: ${why}`);
  }

  private node(id: number): TfNode {
    const n = this.nodes.get(id);
    if (n === undefined) throw new RaiseTurbofanError(`${this.g.builtin}: no node ${id}`);
    return n;
  }

  private inputs(n: TfNode, kind: "v" | "e" | "c"): TfNode[] {
    return n.in.filter(([, k]) => k === kind).map(([id]) => this.node(id));
  }

  private controlUsers(id: number): TfNode[] {
    return (this.users.get(id) ?? []).filter(([, k]) => k === "c").map(([u]) => this.node(u));
  }

  /** Whether a node takes part in control: it starts a block or has a control output used. */
  private isControl(n: TfNode): boolean {
    // A loop's Terminate only ties the loop to End; control does not pass through it.
    if (n.op === "Terminate") return false;
    return (
      BLOCK_START.has(n.op) ||
      this.controlUsers(n.id).length > 0 ||
      n.op === "Return" ||
      n.op === "Throw" ||
      n.op === "TailCall" ||
      n.op === "End"
    );
  }

  /** The blocks: each control node's block is its own (a start) or its control input's. */
  /**
   * Floating diamonds: a branch whose two sides only merge again, the merge used by phis alone (no
   * control after it). CSA leaves them for a value chosen by a condition; each is written where its
   * value is used, as a conditional expression, as V8's scheduler places it. The merge's id, with
   * its branch and which merge input is the true side.
   */
  private readonly floating = new Map<number, { branch: TfNode; trueIndex: number }>();
  private readonly floatingNodes = new Set<number>();

  private findFloating(): void {
    for (const m of this.g.nodes) {
      if (m.op !== "Merge") continue;
      if (this.controlUsers(m.id).some((u) => u.op !== "End" && u.op !== "Phi")) continue;
      if ((this.users.get(m.id) ?? []).some(([u]) => this.node(u).op === "EffectPhi")) continue;
      const ins = this.inputs(m, "c");
      if (ins.length !== 2) continue;
      const [a, b] = ins as [TfNode, TfNode];
      const ba = this.inputs(a, "c")[0];
      if (ba === undefined || ba.op !== "Branch" || this.inputs(b, "c")[0]?.id !== ba.id) continue;
      if (!((a.op === "IfTrue" && b.op === "IfFalse") || (a.op === "IfFalse" && b.op === "IfTrue")))
        continue;
      // Nothing else hangs off its sides.
      if ([a, b].some((x) => (this.users.get(x.id) ?? []).some(([u]) => u !== m.id))) continue;
      this.floating.set(m.id, { branch: ba, trueIndex: a.op === "IfTrue" ? 0 : 1 });
      for (const x of [m, a, b, ba]) this.floatingNodes.add(x.id);
    }
  }

  private isFloatingPhi(n: TfNode): boolean {
    if (n.op !== "Phi") return false;
    const c = this.inputs(n, "c")[0];
    return c !== undefined && this.floating.has(c.id);
  }

  private buildBlocks(): void {
    this.findFloating();
    const order: TfNode[] = [];
    const seen = new Set<number>();
    const start = this.g.nodes.find((n) => n.op === "Start");
    if (start === undefined) throw new RaiseTurbofanError(`${this.g.builtin}: no Start`);
    // Control nodes in an order where each comes after its control input (a loop's back edge
    // aside): a walk forward from Start.
    const work: TfNode[] = [start];
    while (work.length > 0) {
      const n = work.pop() as TfNode;
      if (seen.has(n.id)) continue;
      const ins = this.inputs(n, "c");
      if (!BLOCK_START.has(n.op) && ins.some((c) => !seen.has(c.id))) continue;
      if (n.op === "Merge" && ins.some((c) => !seen.has(c.id))) continue;
      seen.add(n.id);
      order.push(n);
      for (const u of this.controlUsers(n.id))
        if (!seen.has(u.id) && this.isControl(u) && !this.floatingNodes.has(u.id)) work.push(u);
    }
    for (const n of order) {
      if (n.op === "End") continue;
      if (BLOCK_START.has(n.op)) {
        this.blockOf.set(n.id, n.id);
        this.blocks.set(n.id, [n.id]);
      } else {
        const c = this.inputs(n, "c")[0];
        if (c === undefined) this.fail(n, "a control node with no control input");
        const b = this.blockOf.get(c.id);
        if (b === undefined) this.fail(n, "control input not placed");
        this.blockOf.set(n.id, b);
        (this.blocks.get(b) as number[]).push(n.id);
      }
    }
    // Effectful nodes with no control output: their control input's block (or their effect input's).
    // Those with no control input (a stack check): their effect input's block.
    for (let changed = true; changed; ) {
      changed = false;
      for (const n of this.g.nodes) {
        if (this.blockOf.has(n.id) || n.op === "End" || this.floatingNodes.has(n.id)) continue;
        if (this.isFloatingPhi(n)) continue;
        const from = this.inputs(n, "c")[0] ?? this.inputs(n, "e")[0];
        const b = from === undefined ? undefined : this.blockOf.get(from.id);
        if (b !== undefined) {
          this.blockOf.set(n.id, b);
          changed = true;
        }
      }
    }
  }

  /** A block's successors: the starts of the blocks its last node goes to. */
  private successors(block: number): number[] {
    const chain = this.blocks.get(block) as number[];
    const last = this.node(chain[chain.length - 1] as number);
    return this.controlUsers(last.id)
      .filter((u) => u.op !== "End" && BLOCK_START.has(u.op) && !this.floatingNodes.has(u.id))
      .map((u) => u.id);
  }

  /** Immediate dominators of the blocks (Cooper, Harvey and Kennedy's iteration). */
  private buildDominators(): void {
    const start = (this.g.nodes.find((n) => n.op === "Start") as TfNode).id;
    const rpo: number[] = [];
    const visited = new Set<number>();
    const visit = (b: number): void => {
      // Iterative post-order.
      const stack: [number, number][] = [[b, 0]];
      visited.add(b);
      while (stack.length > 0) {
        const top = stack[stack.length - 1] as [number, number];
        const succ = this.successors(top[0]);
        if (top[1] < succ.length) {
          const s = succ[top[1]] as number;
          top[1]++;
          if (!visited.has(s)) {
            visited.add(s);
            stack.push([s, 0]);
          }
        } else {
          rpo.push(top[0]);
          stack.pop();
        }
      }
    };
    visit(start);
    rpo.reverse();
    const index = new Map(rpo.map((b, i) => [b, i]));
    const preds = new Map<number, number[]>();
    for (const b of rpo)
      for (const s of this.successors(b)) {
        const list = preds.get(s) ?? [];
        list.push(b);
        preds.set(s, list);
      }
    this.idom.set(start, start);
    let changed = true;
    while (changed) {
      changed = false;
      for (const b of rpo) {
        if (b === start) continue;
        let nd: number | undefined;
        for (const p of preds.get(b) ?? []) {
          if (!this.idom.has(p)) continue;
          if (nd === undefined) {
            nd = p;
            continue;
          }
          let x = p;
          let y = nd;
          while (x !== y) {
            while ((index.get(x) as number) > (index.get(y) as number))
              x = this.idom.get(x) as number;
            while ((index.get(y) as number) > (index.get(x) as number))
              y = this.idom.get(y) as number;
          }
          nd = x;
        }
        if (nd !== undefined && this.idom.get(b) !== nd) {
          this.idom.set(b, nd);
          changed = true;
        }
      }
    }
    this.rpo = rpo;
  }

  private rpo: number[] = [];

  private dominates(a: number, b: number): boolean {
    let x = b;
    for (;;) {
      if (x === a) return true;
      const d = this.idom.get(x);
      if (d === undefined || d === x) return false;
      x = d;
    }
  }

  private declare(name: string, type: string): void {
    const t = this.vars.get(name);
    if (t !== undefined && t !== type)
      throw new RaiseTurbofanError(`${this.g.builtin}: ${name} declared as ${t} and ${type}`);
    this.vars.set(name, type);
  }

  /** A node's value type. */
  private typeOf(n: TfNode): CType {
    const known = this.types.get(n.id);
    if (known !== undefined) return known;
    const t = this.computeType(n);
    this.types.set(n.id, t);
    return t;
  }

  private computeType(n: TfNode): CType {
    const op = n.op;
    if (op in BINARY) return (BINARY[op] as readonly [CType, CType, string])[1];
    if (op in UNARY) return (UNARY[op] as readonly [CType, CType, string])[1];
    if (op in OVERFLOW) return (OVERFLOW[op] as readonly [CType, string, string])[0];
    if (op.startsWith("Float64") && IEEE754.includes(op.slice(7))) return "f64";
    switch (op) {
      case "Int32Constant":
        return "u32";
      case "Int64Constant":
      case "TaggedIndexConstant":
      case "HeapConstant":
      case "ExternalConstant":
      case "Parameter":
      case "Call":
      case "AllocateRaw":
      case "LoadFramePointer":
      case "LoadParentFramePointer":
      case "LoadStackPointer":
      case "LoadRootRegister":
      case "StackSlot":
      case "IfException":
        return "u64";
      case "Float64Constant":
        return "f64";
      case "Float32Constant":
        return "f32";
      case "StackPointerGreaterThan":
        return "u32";
      case "TruncateFloat64ToInt64":
        return "u64";
      case "Float64InsertHighWord32":
      case "Float64InsertLowWord32":
        return "f64";
      case "Phi":
      case "Load":
      case "LoadFromObject":
        return repOf(n.label, n.id).value;
      case "Dead":
      case "DeadValue":
        return "u64";
      case "Projection": {
        const src = this.inputs(n, "v")[0] as TfNode;
        const index = Number(/\[(\d+)\]/.exec(n.label)?.[1]);
        if (src.op in OVERFLOW)
          return index === 0 ? (OVERFLOW[src.op] as [CType, string, string])[0] : "u32";
        if (src.op === "Call") return "u64";
        return this.fail(n, `projection of ${src.op}`);
      }
      default:
        if (/^Word(32|64)Atomic/.test(op)) return op.startsWith("Word32") ? "u32" : "u64";
        return this.fail(n, "no type");
    }
  }

  /** `expr` (of type `from`) as type `to`. */
  private as(expr: string, from: CType, to: CType): string {
    if (from === to) return expr;
    if (from === "u64" && to === "u32") return `(uint32_t)(${expr})`;
    if (from === "u32" && to === "u64") return `(uint64_t)(${expr})`;
    // A float parameter or result crosses a call as its bits (the C functions' words are uint64_t).
    if (from === "u64" && to === "f64") return `bit_cast<double>((uint64_t)(${expr}))`;
    if (from === "f64" && to === "u64") return `bit_cast<uint64_t>((double)(${expr}))`;
    if (from === "u64" && to === "f32") return `bit_cast<float>((uint32_t)(${expr}))`;
    if (from === "f32" && to === "u64") return `(uint64_t)bit_cast<uint32_t>((float)(${expr}))`;
    throw new RaiseTurbofanError(`${this.g.builtin}: a ${from} value used as ${to}: ${expr}`);
  }

  /** The C expression of a node's value, computing pure nodes into the current block as needed. */
  private value(id: number, want?: CType): string {
    const n = this.node(id);
    const t = this.typeOf(n);
    const e = this.valueExpr(n);
    return want === undefined ? e : this.as(e, t, want);
  }

  private varName(n: TfNode): string {
    return `v${n.id}`;
  }

  private valueExpr(n: TfNode): string {
    switch (n.op) {
      case "Int32Constant": {
        const v = BigInt(/\[(-?\d+)\]/.exec(n.label)?.[1] ?? "x");
        return `${BigInt.asUintN(32, v)}u`;
      }
      case "Int64Constant":
      case "TaggedIndexConstant": {
        const v = BigInt(/\[(-?\d+)\]/.exec(n.label)?.[1] ?? "x");
        return `(uint64_t)${BigInt.asUintN(64, v)}ull`;
      }
      case "Float64Constant": {
        if (n.bits === undefined) this.fail(n, "no bits");
        return `bit_cast<double>((uint64_t)0x${n.bits}ull)`;
      }
      case "Float32Constant": {
        if (n.bits === undefined) this.fail(n, "no bits");
        return `bit_cast<float>((uint32_t)0x${n.bits}u)`;
      }
      case "HeapConstant": {
        if (n.root !== undefined) {
          this.ext.roots.add(n.root);
          return `yk_v8_root_${n.root}`;
        }
        const b = /<Code BUILTIN (\w+)>/.exec(n.label);
        if (b !== null) {
          this.ext.builtinValues.add(b[1] as string);
          return `yk_v8_builtin_${b[1]}`;
        }
        const printed = n.label.replace(/^HeapConstant\[|\]$/g, "");
        // Its printed form, as an identifier, and a hash of it: `<String[1]: #,>` and
        // `<String[1]: # >` are different constants.
        const name = `${ident(printed)}_${createHash("sha256").update(printed).digest("hex").slice(0, 8)}`;
        this.ext.heap.set(name, printed);
        return `yk_v8_heap_${name}`;
      }
      case "ExternalConstant": {
        const m = /<(.*)>\]$/.exec(n.label);
        if (m === null) this.fail(n, "an unnamed external reference");
        const name = ident(m[1] as string);
        this.ext.externals.add(name);
        return `yk_v8_ext_${name}`;
      }
      case "Parameter": {
        const i = Number(/\[(-?\d+)\]/.exec(n.label)?.[1]);
        return paramName(i);
      }
      case "LoadFramePointer":
        return "fp";
      case "LoadParentFramePointer":
        return "(*(uint64_t*)fp)";
      case "Dead":
      case "DeadValue":
        return "(uint64_t)0";
      case "StackSlot": {
        // A slot in the built-in's own frame: a local array of its size.
        const size = Number(/StackSlot\[(\d+)/.exec(n.label)?.[1]);
        if (!Number.isInteger(size)) this.fail(n, "a stack slot's size");
        this.declare(`ss${n.id}[${Math.max(1, Math.ceil(size / 8))}]`, "uint64_t");
        return `(uint64_t)&ss${n.id}[0]`;
      }
    }
    if (
      this.blockOf.has(n.id) ||
      (n.op === "Phi" && !this.isFloatingPhi(n)) ||
      n.op === "IfException"
    )
      return this.varName(n);
    // A pure node: computed in this block, unless a block that dominates it has computed it.
    const where = this.computedIn.get(n.id);
    if (where !== undefined && [...where].some((b) => this.dominates(b, this.current)))
      return this.varName(n);
    const expr = this.pureExpr(n);
    const name = this.varName(n);
    this.declare(name, C_TYPE[this.typeOf(n)]);
    this.out.push(`  ${name} = ${expr};`);
    const set = where ?? new Set<number>();
    set.add(this.current);
    this.computedIn.set(n.id, set);
    return name;
  }

  /** The expression of a pure operator over its inputs' values. */
  private pureExpr(n: TfNode): string {
    const vs = this.inputs(n, "v");
    const bin = BINARY[n.op];
    if (bin !== undefined) {
      const a = this.value((vs[0] as TfNode).id, bin[0]);
      const b = this.value((vs[1] as TfNode).id, bin[0]);
      return `(${bin[2].replace(/\ba\b/g, `(${a})`).replace(/\bb\b/g, `(${b})`)})`;
    }
    const un = UNARY[n.op];
    if (un !== undefined) {
      const a = this.value((vs[0] as TfNode).id, un[0]);
      return `(${un[2].replace(/\ba\b/g, `(${a})`)})`;
    }
    if (n.op.startsWith("Float64") && IEEE754.includes(n.op.slice(7)))
      return `v8::base::ieee754::${n.op.slice(7).toLowerCase()}(${this.value((vs[0] as TfNode).id, "f64")})`;
    switch (n.op) {
      case "Phi": {
        // A floating diamond's phi: its condition chooses.
        const f = this.floating.get((this.inputs(n, "c")[0] as TfNode).id);
        if (f === undefined) return this.fail(n, "a phi outside a block");
        const t = this.typeOf(n);
        const cond = this.value((this.inputs(f.branch, "v")[0] as TfNode).id, "u32");
        const yes = this.value((vs[f.trueIndex] as TfNode).id, t);
        const no = this.value((vs[1 - f.trueIndex] as TfNode).id, t);
        return `((${cond}) ? (${yes}) : (${no}))`;
      }
      case "Float64InsertHighWord32":
      case "Float64InsertLowWord32": {
        const a = this.value((vs[0] as TfNode).id, "f64");
        const w = this.value((vs[1] as TfNode).id, "u32");
        return n.op === "Float64InsertHighWord32"
          ? `bit_cast<double>((bit_cast<uint64_t>(${a}) & 0xffffffffull) | ((uint64_t)(${w}) << 32))`
          : `bit_cast<double>((bit_cast<uint64_t>(${a}) & 0xffffffff00000000ull) | (uint64_t)(${w}))`;
      }
      case "LoadRootRegister":
        return "yk_v8_isolate_root";
      case "TruncateFloat64ToInt64": {
        const a = this.value((vs[0] as TfNode).id, "f64");
        return `((${a}) >= -9223372036854775808.0 && (${a}) < 9223372036854775808.0 ? (uint64_t)(int64_t)(${a}) : (uint64_t)0x8000000000000000ull)`;
      }
      case "Projection": {
        const src = vs[0] as TfNode;
        const index = Number(/\[(\d+)\]/.exec(n.label)?.[1]);
        if (src.op in OVERFLOW) {
          this.value(src.id);
          return index === 0
            ? `(${C_TYPE[this.typeOf(n)]})${this.varName(src)}_r`
            : `${this.varName(src)}_o`;
        }
        return this.fail(n, `projection ${index} of ${src.op}`);
      }
    }
    if (n.op in OVERFLOW) {
      const [t, fn, ct] = OVERFLOW[n.op] as [CType, string, string];
      const a = this.value((vs[0] as TfNode).id, t);
      const b = this.value((vs[1] as TfNode).id, t);
      const v = this.varName(n);
      this.declare(`${v}_r`, ct);
      this.declare(`${v}_o`, "uint32_t");
      this.out.push(`  ${v}_o = (uint32_t)${fn}((${ct})(${a}), (${ct})(${b}), &${v}_r);`);
      return "0";
    }
    return this.fail(n, "operator not raised");
  }

  write(): string {
    this.buildBlocks();
    this.buildDominators();
    const body: string[] = [];
    for (const b of this.rpo) {
      this.current = b;
      this.out = [];
      this.writeBlock(b);
      body.push(`b${b}:`, ...this.out);
    }
    const decls = [...this.vars]
      .sort()
      .map(([n, t]) => `  ${t} ${n}${n.includes("[") ? " = {0}" : " = 0"};`);
    return `extern "C" uint64_t ${builtinFunction(this.g.builtin)}(${signature(this.g)}) {
${decls.join("\n")}
  goto b${this.rpo[0]};
${body.join("\n")}
}`;
  }

  /** The nodes placed in a block, in an order that respects their effect, control and value inputs. */
  private placed(block: number): TfNode[] {
    const members = this.g.nodes.filter((n) => this.blockOf.get(n.id) === block);
    const set = new Set(members.map((n) => n.id));
    const done = new Set<number>();
    const order: TfNode[] = [];
    const visit = (n: TfNode, depth: number): void => {
      if (done.has(n.id)) return;
      if (depth > 100_000) this.fail(n, "a cycle in a block");
      done.add(n.id);
      // A phi's inputs belong to the edges into its block (a loop's back edge among them), not here.
      if (n.op === "Phi" || n.op === "EffectPhi") {
        order.push(n);
        return;
      }
      for (const [src] of n.in) {
        if (!set.has(src) || src === n.id) continue;
        visit(this.node(src), depth + 1);
      }
      // Pure inputs reach placed nodes too (a pure node over a load): visit through them.
      for (const [src, k] of n.in) {
        if (k !== "v" || set.has(src)) continue;
        for (const p of this.placedInputs(src, set)) visit(this.node(p), depth + 1);
      }
      order.push(n);
    };
    // Block start first, then by control chain, then the rest.
    const chain = this.blocks.get(block) as number[];
    for (const id of chain.slice(0, 1)) visit(this.node(id), 0);
    for (const n of members) if (n.op === "Phi" || n.op === "EffectPhi") visit(n, 0);
    for (const id of chain) visit(this.node(id), 0);
    for (const n of members) visit(n, 0);
    // A block ending in a transfer (a branch, a return) ends with it. One ending in another node (an
    // allocation, a call) keeps its order: the nodes that hang off it (the allocation's stores) come
    // after it, and the jump to the next block is written last (writeBlock).
    const last = this.node(chain[chain.length - 1] as number);
    if (!TRANSFER.has(last.op)) return order;
    return [...order.filter((n) => n.id !== last.id), last];
  }

  private placedCache = new Map<number, number[]>();

  /** The placed nodes of a block a pure node reads, through other pure nodes. */
  private placedInputs(id: number, set: ReadonlySet<number>): number[] {
    const cached = this.placedCache.get(id);
    if (cached !== undefined) return cached.filter((x) => set.has(x));
    const result: number[] = [];
    const seen = new Set<number>();
    const work = [id];
    while (work.length > 0) {
      const x = work.pop() as number;
      if (seen.has(x)) continue;
      seen.add(x);
      const n = this.node(x);
      if (this.blockOf.has(x) || (n.op === "Phi" && !this.isFloatingPhi(n))) {
        result.push(x);
        continue;
      }
      for (const [src, k] of n.in) if (k === "v") work.push(src);
    }
    this.placedCache.set(id, result);
    return result.filter((x) => set.has(x));
  }

  private writeBlock(block: number): void {
    for (const n of this.placed(block)) this.writeNode(n, block);
    // Where control goes after the block's last node, unless it transferred already.
    const chain = this.blocks.get(block) as number[];
    const last = this.node(chain[chain.length - 1] as number);
    if (TRANSFER.has(last.op)) return;
    const success = this.controlUsers(last.id).find((u) => u.op === "IfSuccess");
    if (last.op === "Call" && success !== undefined) {
      this.out.push(`  goto b${success.id};`);
      return;
    }
    const next = this.controlUsers(last.id).filter(
      (u) =>
        u.op !== "End" &&
        u.op !== "IfException" &&
        this.isControl(u) &&
        !this.floatingNodes.has(u.id),
    );
    if (next.length === 0) {
      this.out.push("  abort();");
      return;
    }
    if (next.length !== 1) this.fail(last, `${next.length} control successors`);
    this.jump(next[0] as TfNode, last);
  }

  /** Jump to a block from the current one: its phis take their inputs for this edge first. */
  private jump(target: TfNode, from: TfNode): void {
    let start = target;
    // An edge into a merge or loop: the phis of the target take the input for this edge.
    if (start.op === "Merge" || start.op === "Loop") {
      const ctl = this.inputs(start, "c");
      const index = ctl.findIndex((c) => c.id === from.id);
      if (index < 0) this.fail(start, `no edge from ${from.id}`);
      const phis = (this.users.get(start.id) ?? [])
        .map(([u]) => this.node(u))
        .filter((u) => u.op === "Phi");
      const temps: [string, string][] = [];
      for (const phi of phis) {
        const src = this.inputs(phi, "v")[index] as TfNode;
        const t = this.typeOf(phi);
        const tmp = `t${phi.id}`;
        this.declare(tmp, C_TYPE[t]);
        this.out.push(`  ${tmp} = ${this.value(src.id, t)};`);
        temps.push([this.varName(phi), tmp]);
        this.declare(this.varName(phi), C_TYPE[t]);
      }
      for (const [v, tmp] of temps) this.out.push(`  ${v} = ${tmp};`);
    } else if (!BLOCK_START.has(start.op)) {
      start = this.node(this.blockOf.get(start.id) as number);
    }
    this.out.push(`  goto b${start.id};`);
  }

  private writeNode(n: TfNode, block: number): void {
    const vs = this.inputs(n, "v");
    const v = (i: number, t?: CType): string => this.value((vs[i] as TfNode).id, t);
    switch (n.op) {
      case "Start":
      case "Merge":
      case "Loop":
      case "IfTrue":
      case "IfFalse":
      case "IfSuccess":
      case "IfValue":
      case "IfDefault":
      case "EffectPhi":
      case "Phi":
      case "Terminate":
      case "StaticAssert":
        break;
      case "IfException": {
        // The thrown value, taken from the isolate's exception slot.
        this.ext.externals.add("Isolate_exception_address");
        this.ext.roots.add("the_hole_value");
        this.declare(this.varName(n), "uint64_t");
        this.out.push(
          `  ${this.varName(n)} = *(uint64_t*)yk_v8_ext_Isolate_exception_address;`,
          "  *(uint64_t*)yk_v8_ext_Isolate_exception_address = yk_v8_root_the_hole_value;",
        );
        break;
      }
      case "Branch": {
        const t = this.controlUsers(n.id).find((u) => u.op === "IfTrue");
        const f = this.controlUsers(n.id).find((u) => u.op === "IfFalse");
        if (t === undefined || f === undefined) this.fail(n, "a branch without both sides");
        this.out.push(`  if (${v(0, "u32")}) goto b${t.id}; else goto b${f.id};`);
        break;
      }
      case "Switch": {
        const cases = this.controlUsers(n.id);
        const lines = [`  switch (${v(0, "u32")}) {`];
        for (const c of cases) {
          if (c.op === "IfValue") {
            const value = BigInt(/IfValue\[(-?\d+)/.exec(c.label)?.[1] ?? "x");
            lines.push(`    case ${BigInt.asUintN(32, value)}u: goto b${c.id};`);
          } else if (c.op === "IfDefault") lines.push(`    default: goto b${c.id};`);
        }
        lines.push("  }");
        this.out.push(...lines);
        break;
      }
      case "Return": {
        // A second result goes in yk_v8_second_result (V8 returns it in a second register).
        if (vs.length === 3) this.out.push(`  yk_v8_second_result = ${v(2, "u64")};`);
        else if (vs.length !== 2) this.fail(n, `a return of ${vs.length - 1} values`);
        this.out.push(
          `  return ${v(1, this.typeOf(vs[1] as TfNode) === "u32" ? "u32" : undefined)};`,
        );
        break;
      }
      case "Throw":
        this.ext.roots.add("exception");
        this.out.push("  return yk_v8_root_exception;");
        break;
      case "DebugBreak":
      case "AbortCSADcheck":
        this.out.push("  abort();");
        break;
      case "Load":
      case "LoadFromObject": {
        const rep = repOf(n.label, n.id);
        this.declare(this.varName(n), C_TYPE[rep.value]);
        const read = `*(${rep.c}*)(${v(0, "u64")} + ${v(1, "u64")})`;
        const cast =
          rep.value === "u32" && rep.c !== "uint32_t" ? `(uint32_t)(int32_t)${read}` : read;
        this.out.push(`  ${this.varName(n)} = ${cast};`);
        break;
      }
      case "Store":
      case "StoreToObject": {
        const rep = repOf(n.label, n.id);
        const base = v(0, "u64");
        const offset = v(1, "u64");
        const value = v(2, rep.value);
        this.out.push(`  *(${rep.c}*)(${base} + ${offset}) = (${rep.c})(${value});`);
        if (!/NoWriteBarrier|AssertNoWriteBarrier/.test(n.label))
          this.out.push(`  yk_v8_write_barrier(${base}, ${base} + ${offset}, ${value});`);
        break;
      }
      case "StoreField": {
        // StoreField[<name>, tagged base|untagged base, <offset>, <type>, <rep>, <barrier>, ...]
        const m = /^StoreField\[[^,]*, (tagged|untagged) base, (-?\d+), /.exec(n.label);
        if (m === null) this.fail(n, "a field store's base and offset");
        const rep = repOf(n.label, n.id);
        const base = v(0, "u64");
        const value = v(1, rep.value);
        const offset = Number(m[2]) - (m[1] === "tagged" ? 1 : 0);
        const slot = `${base} + (uint64_t)${BigInt.asUintN(64, BigInt(offset))}ull`;
        this.out.push(`  *(${rep.c}*)(${slot}) = (${rep.c})(${value});`);
        if (!/NoWriteBarrier/.test(n.label))
          this.out.push(`  yk_v8_write_barrier(${base}, ${slot}, ${value});`);
        break;
      }
      case "AllocateRaw": {
        this.declare(this.varName(n), "uint64_t");
        const young = /Young/.test(n.label) ? 1 : 0;
        this.out.push(`  ${this.varName(n)} = yk_v8_allocate(${v(0, "u64")}, ${young}u);`);
        break;
      }
      case "StackPointerGreaterThan": {
        this.declare(this.varName(n), "uint32_t");
        this.out.push(`  ${this.varName(n)} = yk_v8_stack_pointer_greater_than(${v(0, "u64")});`);
        break;
      }
      case "Call":
      case "TailCall":
        this.writeCall(n, vs);
        break;
      default:
        if (/^Word(32|64)Atomic/.test(n.op)) {
          this.writeAtomic(n, vs);
          break;
        }
        // An operator placed in the effect chain (a bitcast of a tagged value): computed here.
        if (
          n.op in BINARY ||
          n.op in UNARY ||
          n.op === "TruncateFloat64ToInt64" ||
          (n.op.startsWith("Float64") && IEEE754.includes(n.op.slice(7)))
        ) {
          const expr = this.pureExpr(n);
          this.declare(this.varName(n), C_TYPE[this.typeOf(n)]);
          this.out.push(`  ${this.varName(n)} = ${expr};`);
          break;
        }
        if (n.op in OVERFLOW) {
          this.pureExpr(n);
          break;
        }
        // A pure node placed here only because it has a control input (a projection): computed.
        if (n.op === "Projection") {
          this.declare(this.varName(n), C_TYPE[this.typeOf(n)]);
          const src = vs[0] as TfNode;
          const index = Number(/\[(\d+)\]/.exec(n.label)?.[1]);
          if (src.op === "Call") {
            if (index > 1) this.fail(n, `a call's result ${index}`);
            this.out.push(`  ${this.varName(n)} = ${this.varName(src)}${index === 1 ? "_1" : ""};`);
          } else this.out.push(`  ${this.varName(n)} = ${this.pureExpr(n)};`);
          break;
        }
        this.fail(n, "operator not raised");
    }
  }

  private writeAtomic(n: TfNode, vs: TfNode[]): void {
    const rep = repOf(n.label, n.id);
    const t = rep.value;
    const addr = `(${rep.c}*)(${this.value((vs[0] as TfNode).id, "u64")} + ${this.value((vs[1] as TfNode).id, "u64")})`;
    const op = n.op.replace(/^Word(32|64)Atomic/, "");
    const name = this.varName(n);
    if (op === "Store") {
      this.out.push(`  *${addr} = (${rep.c})(${this.value((vs[2] as TfNode).id, t)});`);
      return;
    }
    this.declare(name, C_TYPE[t]);
    const old = `(${C_TYPE[t]})*${addr}`;
    if (op === "Load") {
      this.out.push(`  ${name} = ${old};`);
      return;
    }
    const x = this.value((vs[2] as TfNode).id, t);
    this.out.push(`  ${name} = ${old};`);
    const set: Record<string, string> = {
      Add: `${name} + ${x}`,
      Sub: `${name} - ${x}`,
      And: `${name} & ${x}`,
      Or: `${name} | ${x}`,
      Xor: `${name} ^ ${x}`,
      Exchange: x,
    };
    if (op === "CompareExchange") {
      const replacement = this.value((vs[3] as TfNode).id, t);
      this.out.push(
        `  if (${name} == (${C_TYPE[t]})(${rep.c})(${x})) *${addr} = (${rep.c})(${replacement});`,
      );
      return;
    }
    const e = set[op];
    if (e === undefined) this.fail(n, "atomic operator not raised");
    this.out.push(`  *${addr} = (${rep.c})(${e});`);
  }

  /** A call: of another built-in, a runtime function (through CEntry), or a tail call. */
  private writeCall(n: TfNode, vs: TfNode[]): void {
    const tail = n.op === "TailCall";
    const target = vs[0] as TfNode;
    const args = vs.slice(1);
    const name = this.varName(n);
    let call = "";
    const code = /<Code BUILTIN (\w+)>/.exec(target.label)?.[1];
    const cfn = target.op === "ExternalConstant" ? /<(.*)>\]$/.exec(target.label)?.[1] : undefined;
    if (code === undefined && cfn === undefined) {
      // A target computed at run time: a built-in pointer, an inline cache's handler, or code a
      // C function returned. Called through the dispatch leaf for its arity, which maps the value
      // to its raised function: yk_v8_call_code_<n> (a Code object or built-in id, with a frame),
      // or yk_v8_call_address_<n> (a C function's address).
      if (target.op === "Phi" || target.op.startsWith("Load") || target.op === "Projection") {
        const c = /^(?:Tail)?Call\[Addr:/.test(n.label);
        const vals = args.map((a) => this.value(a.id, "u64"));
        const leaf = `yk_v8_call_${c ? "address" : "code"}_${vals.length}`;
        this.ext.dispatch.set(leaf, vals.length + (c ? 1 : 2));
        const frame = `f${n.id}`;
        if (!c) {
          this.declare(`${frame}[2]`, "uint64_t");
          this.out.push(`  ${frame}[0] = fp;`);
        }
        const tv = this.value(target.id, "u64");
        call = `${leaf}(${tv}${c ? "" : `, (uint64_t)&${frame}[0]`}${vals.map((x) => `, ${x}`).join("")})`;
      } else this.fail(n, `a call through ${target.op} (not a built-in or a C function by name)`);
    }
    if (cfn !== undefined) {
      // A C function V8 calls directly (CallCFunction): by its external reference's name.
      const fn = ident(cfn);
      this.ext.cfunctions.set(fn, args.length);
      call = `yk_v8_cfn_${fn}(${args.map((a) => this.value(a.id, "u64")).join(", ")})`;
      this.declare(name, "uint64_t");
      if (tail) this.out.push(`  return ${call};`);
      else this.out.push(`  ${name} = ${call};`);
      return;
    }
    if (code === undefined) {
      // (A dispatched call: written above.)
    } else if (
      code.startsWith("CEntry_") ||
      // A runtime call through another CEntry (WasmCEntry): its function's entry, the argument
      // count and the context last.
      /<\w+\.entry>\]$/.test((args[args.length - 3] as TfNode | undefined)?.label ?? "")
    ) {
      // A runtime call: CEntry, the arguments, the function's entry, the argument count, context.
      const entry = args[args.length - 3] as TfNode;
      const fn = /<(\w+)\.entry>/.exec(entry.label)?.[1];
      if (fn === undefined) this.fail(n, "a runtime call without its function");
      this.ext.runtime.add(fn);
      const rargs = args.slice(0, args.length - 3);
      const arr = `a${n.id}`;
      const count = args[args.length - 2] as TfNode;
      if (count.op !== "Int32Constant") {
        // A count computed at run time (the Array constructor's NewArray): the arguments beyond
        // the explicit ones are the call's own, its receiver slot and arguments in the frame
        // (Runtime_NewArray reads them in place). As RuntimeArguments reads them, args[i] at
        // args - i: the frame's slots first (the last argument at the highest address), then the
        // explicit ones.
        const c = `c${n.id}`;
        this.declare(c, "uint32_t");
        this.declare(`${arr}[1024]`, "uint64_t");
        const k = rargs.length;
        this.out.push(`  ${c} = ${this.value(count.id, "u32")};`);
        this.out.push(`  if (${c} > 1024 || ${c} < ${k}) abort();`);
        rargs.forEach((a, i) =>
          this.out.push(`  ${arr}[${k - 1 - i}] = ${this.value(a.id, "u64")};`),
        );
        this.out.push(
          `  for (uint32_t m = 0; m < ${c} - ${k}; m++) ${arr}[${k} + m] = *(uint64_t*)(fp + 16 + 8 * (uint64_t)m);`,
        );
        call = `v8::internal::Runtime_${fn}((int)${c}, &${arr}[${c} - 1], yk_v8_isolate)`;
      } else if (rargs.length > 0) {
        this.declare(`${arr}[${rargs.length}]`, "uint64_t");
        // RuntimeArguments reads args[i] at args - i: the first argument at the highest address.
        rargs.forEach((a, i) =>
          this.out.push(`  ${arr}[${rargs.length - 1 - i}] = ${this.value(a.id, "u64")};`),
        );
      }
      if (count.op === "Int32Constant")
        call = `v8::internal::Runtime_${fn}(${rargs.length}, ${rargs.length > 0 ? `&${arr}[${rargs.length - 1}]` : "(uint64_t*)0"}, yk_v8_isolate)`;
    } else {
      const callee = this.byName.get(code);
      // Stack parameters (a JavaScript call's receiver and arguments): the inputs before the context,
      // after the register parameters. As V8 passes them: in the callee's frame, above its frame
      // pointer, the first at [fp + 16]. The frame's [fp] is the caller's frame pointer.
      const stack = Number(/r\d+s(\d+)i\d+f\d+\]/.exec(n.label)?.[1] ?? "0");
      const vals = args.map((a) => this.value(a.id, "u64"));
      const regs =
        stack > 0
          ? [...vals.slice(0, vals.length - 1 - stack), vals[vals.length - 1] as string]
          : vals;
      const onStack = stack > 0 ? vals.slice(vals.length - 1 - stack, vals.length - 1) : [];
      let params: string[];
      if (callee === undefined) params = regs;
      else {
        // A raised built-in takes its stack parameters as parameters too (in input order), unless it
        // reads them through its frame (a variadic one), where they are also put.
        const k = callee.params;
        // A JavaScript call (JSTrampoline: target, new_target, argc, then the receiver and arguments
        // on the stack, then the context) of a fixed-arity JavaScript built-in, whose parameters are
        // target, receiver, arguments, new_target, argc, context (Object.hasOwn calling
        // Object.prototype.hasOwnProperty).
        if (vals.length === k && stack > 0 && /:JSTrampoline Descriptor:/.test(n.label))
          params = [regs[0] as string, ...onStack, ...regs.slice(1)];
        else if (vals.length === k) params = vals;
        else if (vals.length === k - 1) params = ["(uint64_t)0", ...vals];
        else if (regs.length === k) params = regs;
        else if (regs.length === k - 1) params = ["(uint64_t)0", ...regs];
        // A tail call that passes fewer than the callee's parameters, and no stack arguments: the
        // callee's stack parameters are its caller's, still in the frame it reuses (the Array
        // constructor's single-argument case reads the call's length and receiver there). They are
        // read from that frame, after the register arguments and before the context. V8 pushes a
        // descriptor's stack parameters in order, so the last is nearest the frame, at [fp + 16].
        else if (tail && stack === 0 && vals.length < k - 1) {
          const m = k - 1 - vals.length;
          params = [
            "(uint64_t)0",
            ...vals.slice(0, -1),
            ...Array.from({ length: m }, (_, i) => `*(uint64_t*)(fp + ${16 + 8 * (m - 1 - i)})`),
            vals[vals.length - 1] as string,
          ];
        } else
          this.fail(
            n,
            `${vals.length} arguments to ${code}, which takes ${k} (a tail call reusing its caller's stack arguments)`,
          );
      }
      const known = this.ext.calls.get(code);
      if (callee === undefined && known !== undefined && known !== params.length)
        this.fail(n, `${params.length} arguments to ${code}, elsewhere ${known}`);
      this.ext.calls.set(code, params.length);
      // A tail call with no stack arguments reuses its caller's frame, as V8's does: the callee
      // finds the caller's stack arguments where they were (a JavaScript call's receiver and
      // arguments, through ArrayConstructor and ArrayConstructorImpl to the constructor they pick).
      if (tail && stack === 0)
        call = `${builtinFunction(code)}(fp${params.map((p) => `, ${p}`).join("")})`;
      else {
        const frame = `f${n.id}`;
        this.declare(`${frame}[${2 + stack}]`, "uint64_t");
        this.out.push(`  ${frame}[0] = fp;`);
        onStack.forEach((x, i) => this.out.push(`  ${frame}[${2 + i}] = ${x};`));
        call = `${builtinFunction(code)}((uint64_t)&${frame}[0]${params.map((p) => `, ${p}`).join("")})`;
      }
    }
    if (tail) {
      this.out.push(`  return ${call};`);
      return;
    }
    this.declare(name, "uint64_t");
    this.out.push(`  ${name} = ${call};`);
    if (/r2s\d+i\d+f\d+\]/.test(n.label)) {
      this.declare(`${name}_1`, "uint64_t");
      this.out.push(`  ${name}_1 = yk_v8_second_result;`);
    }
    this.ext.roots.add("exception");
    const handler = this.controlUsers(n.id).find((u) => u.op === "IfException");
    if (handler !== undefined)
      this.out.push(`  if (${name} == yk_v8_root_exception) goto b${handler.id};`);
    else this.out.push(`  if (${name} == yk_v8_root_exception) return ${name};`);
  }
}
