// SPDX-License-Identifier: Apache-2.0
/**
 * Statics natively (#1369): C's and C++'s variables with static storage (globals, file-scope and
 * function-local statics, vtables), which raised atoms reach through the `__ykStatic(key)` leaf.
 * Each static a program's atoms reach becomes, in the module that reaches them, a cell and a getter
 * written over the memory leaves (as raise-c's JavaScript `__ykStatic` defines them): its block
 * allocated at its first use, its address kept before its initializer runs (an initializer may
 * point at its own static), each initial item stored. The module records each key's getter, and
 * the lowering calls it where `__ykStatic(key)` is called. Nothing is added to the runtime: the getters are atoms, lowered as the rest are.
 */
import type { NativeModule, NativeModuleStatement } from "./emit-llvm-boxed.js";
import { LlvmEmitError } from "./emit-llvm.js";
import { liftAtom } from "./lift.js";
import type { StaticDef } from "./raise-c.js";
import type { DucGraph, DucNode, ValueId } from "./types.js";

const STORE: Readonly<Record<string, string>> = {
  i8: "__ykStore8",
  u8: "__ykStore8",
  i16: "__ykStore16",
  u16: "__ykStore16",
  i32: "__ykStore32",
  u32: "__ykStore32",
  i64: "__ykStore64",
  u64: "__ykStore64",
  f64: "__ykStoreF64",
  f32: "__ykStoreF32",
};

const LOAD: Readonly<Record<string, string>> = {
  i8: "__ykLoad8",
  u8: "__ykLoad8",
  i16: "__ykLoad16",
  u16: "__ykLoad16",
  i32: "__ykLoad32",
  u32: "__ykLoad32",
  i64: "__ykLoad64",
  u64: "__ykLoad64",
  f64: "__ykLoadF64",
  f32: "__ykLoadF32",
};
const SIZE: Readonly<Record<string, number>> = {
  i8: 1,
  u8: 1,
  i16: 2,
  u16: 2,
  i32: 4,
  u32: 4,
  i64: 8,
  u64: 8,
  f64: 8,
  f32: 4,
};
/**
 * A run of this many values or more, of one kind and laid end to end, is copied from constant data
 * in a loop rather than stored item by item (#1681). A table of thousands of items, stored one by
 * one, is a function the optimizer takes minutes over.
 */
const RUN = 16;

type ValueItem = {
  readonly offset: number;
  readonly kind: string;
  readonly value: number | bigint;
};

/** The initializer's plain values as statements: runs copied from constant data, the rest stored. */
function valueStores(items: readonly ValueItem[], at: (offset: number) => string): string[] {
  const out: string[] = [];
  const sorted = [...items].sort((x, y) => x.offset - y.offset);
  for (let i = 0; i < sorted.length; ) {
    const first = sorted[i] as ValueItem;
    const store = STORE[first.kind];
    const size = SIZE[first.kind];
    if (store === undefined || size === undefined)
      throw new LlvmEmitError(`a static item of kind ${first.kind}`);
    // The run: items of its kind, each a whole number of elements after the last, with a gap of
    // at most RUN elements (zeros, which the block already holds).
    let j = i + 1;
    let last = first.offset;
    while (j < sorted.length) {
      const x = sorted[j] as ValueItem;
      const gap = x.offset - last;
      if (x.kind !== first.kind || gap <= 0 || gap % size !== 0 || gap > RUN * size) break;
      last = x.offset;
      j++;
    }
    const big = first.kind === "i64" || first.kind === "u64";
    const n = (last - first.offset) / size + 1;
    if (j - i >= RUN) {
      const values: string[] = new Array(n).fill(big ? "0n" : "0");
      for (const x of sorted.slice(i, j))
        values[(x.offset - first.offset) / size] = valueLiteral(x.value, big);
      out.push(
        `{ const d = __ykData(${JSON.stringify(first.kind)}, [${values.join(", ")}]); for (let i = 0; i < ${n}; i++) ${store}(${at(first.offset)} + i * ${size}, ${LOAD[first.kind]}(d + i * ${size})); }`,
      );
    } else {
      // The block is allocated zeroed: a zero needs no store (negative zero does).
      for (const x of sorted.slice(i, j))
        if (!(x.value === 0n || (x.value === 0 && !Object.is(x.value, -0))))
          out.push(`${store}(${at(x.offset)}, ${valueLiteral(x.value, big)});`);
    }
    i = j;
  }
  return out;
}

const numberLiteral = (x: number): string =>
  Object.is(x, -0)
    ? "-0"
    : Number.isNaN(x)
      ? "NaN"
      : x === Number.POSITIVE_INFINITY
        ? "Infinity"
        : x === Number.NEGATIVE_INFINITY
          ? "-Infinity"
          : String(x);
const valueLiteral = (x: number | bigint, big: boolean): string =>
  big ? `${BigInt(x)}n` : numberLiteral(Number(x));

/**
 * The keys a graph's `__ykStatic("key")` calls read (a call inside a loop, its callee an invariant;
 * one in a function it declares).
 */
export function staticKeys(g: DucGraph): string[] {
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const alias = new Map<ValueId, ValueId>();
  for (const n of g.nodes) {
    const rec = n.loop;
    if (n.kind !== "loop" || rec === undefined) continue;
    const offset = rec.carry.length + (rec.iterate !== undefined ? 1 : 0);
    rec.invariant.forEach((v, j) => alias.set(v, n.inputs[offset + j] as ValueId));
  }
  const resolve = (v: ValueId): ValueId => {
    const a = alias.get(v);
    return a === undefined ? v : resolve(a);
  };
  const keys: string[] = [];
  for (const n of g.nodes) {
    // Its callee and key (an ordered call's last input is its heap token).
    if (n.kind !== "op" || n.label !== "CallExpression" || n.inputs.length < 2) continue;
    const callee = producer.get(resolve(n.inputs[0] as ValueId));
    if (callee?.kind !== "diamond-source" || callee.diamond?.symbol !== "__ykStatic") continue;
    const arg = producer.get(resolve(n.inputs[1] as ValueId));
    const text = arg?.kind === "literal-source" ? (arg.label ?? "") : "";
    if (text.startsWith('"')) keys.push(JSON.parse(text) as string);
  }
  // A function a statement declares reads them in its body (the C library's startup, added to a
  // closure's module as functions, #1652).
  for (const n of g.nodes) if (n.closure !== undefined) keys.push(...staticKeys(n.closure));
  return keys;
}

/**
 * The modules with their statics: each static they reach (and each one those reach) a cell and a
 * getter in the one module that reaches them, the module's `statics` naming each key's getter.
 */
/**
 * The statics the modules' atoms reach, through their initializers' references too, that `statics`
 * does not define: a closure lowered with them would trap where it reads one, so it is refused.
 */
export function undefinedStatics(
  modules: readonly NativeModule[],
  statics: ReadonlyMap<string, StaticDef>,
): string[] {
  const keys = [
    ...new Set(modules.flatMap((m) => m.statements.flatMap((st) => staticKeys(st.graph)))),
  ];
  for (let i = 0; i < keys.length; i++)
    for (const item of statics.get(keys[i] as string)?.init ?? [])
      if ("static" in item && !keys.includes(item.static)) keys.push(item.static);
  return keys.filter((k) => !statics.has(k)).sort();
}

/** Whether a graph, or one of its closures, calls a leaf by its free name (`__yk_tp`). */
function callsLeaf(g: DucGraph, name: string): boolean {
  return g.nodes.some(
    (n) =>
      (n.diamond?.reason === "free-identifier" && n.diamond.symbol === name) ||
      (n.closure !== undefined && callsLeaf(n.closure, name)),
  );
}

/**
 * Whether the modules' atoms read what the C library's startup (`yk_musl_init`) sets: its state
 * (`__libc`: the page size, the auxiliary vector, the global locale), or the thread's (its locale,
 * through the thread pointer). A closure does not run that startup, so it would read zeros.
 */
export function needsLibcStartup(modules: readonly NativeModule[]): boolean {
  return modules.some((m) =>
    m.statements.some(
      (st) => staticKeys(st.graph).includes("__libc") || callsLeaf(st.graph, "__yk_tp"),
    ),
  );
}

/**
 * A raised unit's statics as its record (a module record of kind `c-unit`) holds them: each
 * StaticDef as JSON, a 64-bit initial value written `{ "big": "<decimal>" }`.
 */
export function staticsFromRecord(
  statics: Readonly<Record<string, unknown>>,
): Map<string, StaticDef> {
  const decode = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(decode);
    if (v !== null && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o);
      if (keys.length === 1 && keys[0] === "big" && typeof o.big === "string") return BigInt(o.big);
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, decode(x)]));
    }
    return v;
  };
  return new Map(Object.entries(statics).map(([k, d]) => [k, decode(d) as StaticDef]));
}

export function withStatics(
  modules: readonly NativeModule[],
  statics: ReadonlyMap<string, StaticDef>,
): NativeModule[] {
  const used = modules.map((mod) => {
    const keys = new Set<string>();
    for (const st of mod.statements) for (const k of staticKeys(st.graph)) keys.add(k);
    return keys;
  });
  const owners = used.flatMap((k, i) => (k.size > 0 ? [i] : []));
  if (owners.length === 0) return [...modules];
  if (owners.length > 1)
    throw new LlvmEmitError("statics reached from more than one module are not in the subset yet");
  const owner = owners[0] as number;
  // The statics reached, through their initializers' references too.
  const keys = [...(used[owner] as Set<string>)];
  for (let i = 0; i < keys.length; i++)
    for (const item of statics.get(keys[i] as string)?.init ?? [])
      if ("static" in item && !keys.includes(item.static)) keys.push(item.static);
  const cell = new Map(keys.map((k, i) => [k, `yk$static$${i}`] as const));
  const getter = (k: string): string => `${cell.get(k) as string}$get`;
  const added: NativeModuleStatement[] = [];
  for (const k of keys) {
    added.push({
      kind: "statement",
      declares: [cell.get(k) as string],
      graph: liftAtom(`let ${cell.get(k) as string} = 0;`),
    });
  }
  for (const k of keys) {
    const def = statics.get(k);
    const c = cell.get(k) as string;
    let body: string;
    if (def === undefined)
      body = `throw new Error(${JSON.stringify(`memory trap: no definition of the static ${k}`)});`;
    else if (def.at !== undefined) body = `return ${def.at};`;
    else {
      const at = (offset: number): string => `(a + ${offset})`;
      const items = valueStores(
        def.init.filter((item): item is ValueItem => "value" in item),
        at,
      );
      for (const item of def.init) {
        if ("value" in item) continue;
        if ("static" in item)
          items.push(
            `__ykStore64(${at(item.offset)}, __ykNumToBig(${getter(item.static)}() + ${item.addend}));`,
          );
        else if ("fn" in item)
          items.push(`__ykStore64(${at(item.offset)}, __ykNumToBig(__ykFnAddr(${item.fn})));`);
        else {
          const big = item.data.kind === "i64" || item.data.kind === "u64";
          items.push(
            `__ykStore64(${at(item.offset)}, __ykNumToBig(__ykData(${JSON.stringify(item.data.kind)}, [${item.data.values.map((x) => valueLiteral(x, big)).join(", ")}])));`,
          );
        }
      }
      body = `if (${c} !== 0) return ${c}; const a = __ykAlloc(${def.size}, ${def.align}); ${c} = a; ${items.join(" ")} return a;`;
    }
    added.push({
      kind: "function",
      declares: [getter(k)],
      graph: liftAtom(`export function f(): number { ${body} }`),
    });
  }
  return modules.map((mod, i) =>
    i !== owner
      ? mod
      : {
          ...mod,
          statements: [
            ...added.filter((s) => s.kind === "statement"),
            ...added.filter((s) => s.kind === "function"),
            ...mod.statements,
          ],
          statics: Object.fromEntries(keys.map((k) => [k, getter(k)])),
        },
  );
}
