// SPDX-License-Identifier: Apache-2.0
// @decision DEC-COMPILE-EMIT-ROOT-001 (#1651): a root is emitted with its closure, collected from
// the registry by following its stored links (duc_links): each link names the contract its
// reference needs, and the contract's implementation is chosen deterministically, the first in
// graph-root order that is itself closed (every reference it makes linked). The atoms are returned
// each after the atoms it references, under the name it is referenced by (a root under its block's
// exported name), and handed to a backend (@yakcc/duc emitClosure). A closure with a hole fails
// with the list of its holes: a reference with no link, or a link to a contract with no
// implementation. Nothing is guessed.

import { isBuiltin } from "node:module";
import { type BlockMerkleRoot, declarationsHash } from "@yakcc/contracts";
import {
  C_LIBRARY,
  type ClosureAtom,
  type DeclarationsRecord,
  type DucGraph,
  type EmitSignature,
  type GraphClosure,
  type ModulePart,
  type ModuleRead,
  type Signature,
  type StaticDef,
  contractSignature,
  declaredNamesOf,
  isEmitterValueName,
  isLeafFunction,
  isSourceName,
  knownHelper,
  liftAtom,
  requireSpecifiers,
  sameFormatAs,
  staticKeys,
  staticsFromRecord,
  storedAtOlderFormat,
  typeScriptHelperOf,
  unpackGraph,
} from "@yakcc/duc";
import type { DucImplementationRow, Registry } from "@yakcc/registry";
import { type MemberSlice, sliceClassMembers } from "./member-slice.js";

/** A root: an implementation in the registry, by its contract and graph root. */
export interface GraphRootRef {
  readonly specHash: string;
  readonly graphRoot: string;
  /**
   * The module (`<pkg>/<file>`) the root is the definition in, when it is named by the root
   * catalog: one atom can be the same definition in several modules (bcryptjs's `compareSync` in
   * `src/` and `dist/`), and a statement those modules share is read from this one (#1958).
   * Default: the one module the catalog has it exported from, if there is one.
   */
  readonly module?: string;
}

/** A reference the closure cannot follow: where it is, and why. */
export interface ClosureHole {
  /** The atom that makes the reference, by its contract and graph root. */
  readonly atom: GraphRootRef;
  readonly symbol: string;
  /**
   * `unlinked`: the reference has no link; `unimplemented`: its contract has no implementation;
   * `undeclared`: its contract's implementation is a module that does not declare the name.
   */
  readonly kind: "unlinked" | "unimplemented" | "undeclared";
  /** The contract the link names, for an unimplemented one. */
  readonly spec?: string;
}

/** A closure that is not closed: its holes, each by atom and symbol. */
export class ClosureHolesError extends Error {
  constructor(readonly holes: readonly ClosureHole[]) {
    super(
      `the closure is not closed: ${holes.length} hole(s): ${holes
        .map((h) =>
          h.kind === "unlinked"
            ? `${h.symbol} (unlinked, in ${short(h.atom.graphRoot)})`
            : h.kind === "undeclared"
              ? `${h.symbol} (contract ${short(h.spec ?? "")} is a module that does not declare it, in ${short(h.atom.graphRoot)})`
              : `${h.symbol} (contract ${short(h.spec ?? "")} has no implementation, in ${short(h.atom.graphRoot)})`,
        )
        .join(", ")}`,
    );
    this.name = "ClosureHolesError";
  }
}

const short = (hex: string): string => hex.slice(0, 12);

type RegistryView = Pick<
  Registry,
  | "getDucImplementation"
  | "listDucImplementations"
  | "enumerateDucSpecs"
  | "getDucContract"
  | "getBlock"
> &
  Partial<
    Pick<
      Registry,
      | "listRootNames"
      | "listDucModules"
      | "findDucImplementationsByRoot"
      | "getSpecialization"
      | "getDucDeclarations"
    >
  >;

/** The diamonds a graph reads, its closures' included. */
function diamondsOf(g: DucGraph): { symbol: string; reason: string; spec?: string }[] {
  const out: { symbol: string; reason: string; spec?: string }[] = [];
  const visit = (graph: DucGraph): void => {
    for (const n of graph.nodes) {
      if (n.diamond !== undefined) out.push(n.diamond);
      if (n.closure !== undefined) visit(n.closure);
    }
  };
  visit(g);
  return out;
}

/** A module's own CommonJS bindings: a module atom's reads of them are not references (#1290). */
const MODULE_OWN = new Set(["module", "exports"]);

/**
 * An implementation's references: those linked (symbol → contract), and those not. A module
 * atom's `module` and `exports` are its own.
 */
function referencesOf(g: DucGraph): { linked: Map<string, string>; unlinked: string[] } {
  const linked = new Map<string, string>();
  const unlinked = new Set<string>();
  const isModule = declaredNamesOf(g) !== undefined;
  for (const d of diamondsOf(g)) {
    if (d.reason === "platform-primitive") continue;
    if (d.reason === "free-identifier" && isLeafFunction(d.symbol)) continue;
    if (isModule && d.spec === undefined && MODULE_OWN.has(d.symbol)) continue;
    if (d.spec !== undefined) linked.set(d.symbol, d.spec);
    else unlinked.add(d.symbol);
  }
  return { linked, unlinked: [...unlinked].sort() };
}

/** The free names a graph reads (its closures' included): no binding the source makes. */
function freeNamesOf(g: DucGraph): Set<string> {
  return new Set(
    diamondsOf(g)
      .filter((d) => d.reason === "free-identifier" && d.spec === undefined)
      .map((d) => d.symbol),
  );
}

/** A member read with a constant key (`m.unsafeStringify`, `.default`). */
const MEMBER_READ = /^\.([A-Za-z_$][\w$]*)$/;
/** A member write with a constant key (`exports.unsafeStringify = …`). */
const MEMBER_WRITE = /^\.([A-Za-z_$][\w$]*)=$/;

/** Each value's uses in one graph (not its closures'): the node and the input's position. */
function usesOf(g: DucGraph): Map<string, { node: DucGraph["nodes"][number]; at: number }[]> {
  const uses = new Map<string, { node: DucGraph["nodes"][number]; at: number }[]>();
  for (const node of g.nodes)
    for (const [at, v] of node.inputs.entries()) {
      // An ordered operation's last input is its heap token, not a value it reads.
      if (node.order === 1 && at === node.inputs.length - 1 && at > 0) continue;
      const list = uses.get(v);
      if (list === undefined) uses.set(v, [{ node, at }]);
      else list.push({ node, at });
    }
  return uses;
}

/**
 * The keys a value is read by, when every use of it is a member read with a constant key (#2128);
 * undefined when it is used any other way (called with it as the receiver, passed, stored, read by
 * a computed key, captured by a closure): then all of it may be read.
 */
function memberKeysOfValue(
  uses: ReadonlyMap<string, readonly { node: DucGraph["nodes"][number]; at: number }[]>,
  value: string,
  /** Where given, the keys called as methods (`m.f(x)`), which the caller shows safe. */
  methods?: Set<string>,
  /** A write by a constant key (`exports.k = …`) reads none of it: a module's own exports. */
  writes = false,
): Set<string> | undefined {
  const keys = new Set<string>();
  const add = (more: Set<string> | undefined): boolean => {
    if (more === undefined) return false;
    for (const k of more) keys.add(k);
    return true;
  };
  for (const { node, at } of uses.get(value) ?? []) {
    // A function that captures it (#2348: TypeScript's `exports.pattern` read in a function): the
    // capture is the function's parameter of that position, read as its uses inside read it.
    if (node.kind === "op" && (node.label === "closure" || node.label === "function")) {
      const p = node.closure?.nodes.find((q) => q.kind === "param-source" && q.label === `${at}`);
      if (
        node.closure === undefined ||
        p === undefined ||
        !add(memberKeysOfValue(usesOf(node.closure), p.outputs[0] as string, methods, writes))
      )
        return undefined;
      continue;
    }
    // A loop that reads it from outside (rfc6902's `subtract` reads `util_1.hasOwnProperty` in a
    // `for…in`): its body reads it under the loop's invariant of that position, as its uses there
    // read it. Passed in as the iterable or a carry's start, it is used otherwise.
    if (node.loop !== undefined) {
      const offset = node.loop.carry.length + (node.loop.iterate !== undefined ? 1 : 0);
      const inner = at >= offset ? node.loop.invariant[at - offset] : undefined;
      if (inner === undefined || !add(memberKeysOfValue(uses, inner, methods, writes)))
        return undefined;
      continue;
    }
    const w = writes && node.kind === "op" && at === 0 ? MEMBER_WRITE.exec(node.label ?? "") : null;
    if (w !== null) {
      // The write's result is the object again (`exports.a = exports.b = void 0`).
      if (!add(memberKeysOfValue(uses, node.outputs[0] as string, methods, writes)))
        return undefined;
      continue;
    }
    const m = node.kind === "op" && at === 0 ? MEMBER_READ.exec(node.label ?? "") : null;
    if (m === null) return undefined;
    // `m.f(x)` calls `f` with `m` as `this` (the call's callee is the read itself; `(0, m.f)(x)`
    // is not): `f` may read any of it.
    const read = node.outputs[0] as string;
    if (
      (uses.get(read) ?? []).some(
        (u) => u.at === 0 && u.node.kind === "op" && u.node.label?.startsWith("CallExpression"),
      )
    ) {
      if (methods === undefined) return undefined;
      methods.add(m[1] as string);
    }
    keys.add(m[1] as string);
  }
  return keys;
}

/**
 * The keys a graph reads of the free name `symbol` (a module's binding of a `require`), its
 * closures' included; undefined when any read of it is not by a constant key.
 */
export function memberKeysOfName(
  g: DucGraph,
  symbol: string,
  /** An ES import's local, which may be linked: any name but the platform's. */
  imported = false,
  methods?: Set<string>,
  writes = false,
): Set<string> | undefined {
  const keys = new Set<string>();
  const visit = (graph: DucGraph): boolean => {
    const uses = usesOf(graph);
    for (const n of graph.nodes) {
      if (n.closure !== undefined && !visit(n.closure)) return false;
      if (n.kind !== "diamond-source" || n.diamond?.symbol !== symbol) continue;
      if (
        imported
          ? n.diamond.reason === "platform-primitive"
          : n.diamond.reason !== "free-identifier"
      )
        return false;
      const k = memberKeysOfValue(uses, n.outputs[0] as string, methods, writes);
      if (k === undefined) return false;
      for (const x of k) keys.add(x);
    }
    return true;
  };
  return visit(g) ? keys : undefined;
}

/**
 * How a statement uses the result of its `require(specifier)` (#2128): read by constant keys, or
 * bound to one name it declares (whose readers say which keys), or used any other way ("all").
 *
 * `star` says whether a module name is TypeScript's `__importStar` helper, known by its graph
 * (DEC-EMIT-IMPORT-STAR-001). The result passed to it alone, its result is read as the module's
 * exports are: a read of key `k` off it reads `k` of the exports (the helper returns the exports
 * themselves, or an object whose getters read them), and the helper itself reads `__esModule`.
 * A read of `default` off it is the exports object itself: "all". Such a use says `star: true`.
 */
export function requireUse(
  g: DucGraph,
  specifier: string,
  star: (symbol: string) => boolean = () => false,
): { keys: Set<string>; star?: true } | { binding: string; star?: true } | "all" {
  const requireValues = new Set<string>();
  const literal = new Map<string, string>();
  for (const n of g.nodes) {
    if (n.kind === "diamond-source" && n.diamond?.symbol === "require")
      requireValues.add(n.outputs[0] as string);
    if (n.kind === "literal-source")
      try {
        const v = JSON.parse(n.label ?? "") as unknown;
        if (typeof v === "string") literal.set(n.outputs[0] as string, v);
      } catch {
        // not a string literal
      }
  }
  const uses = usesOf(g);
  const calls = g.nodes.filter(
    (n) =>
      n.kind === "op" &&
      n.label === "CallExpression" &&
      requireValues.has(n.inputs[0] as string) &&
      literal.get(n.inputs[1] as string) === specifier,
  );
  if (calls.length !== 1) return "all";
  let result = (calls[0] as DucGraph["nodes"][number]).outputs[0] as string;
  let viaStar = false;
  {
    // `__importStar(require(specifier))`: the result's one use is the helper's one argument (a
    // call's inputs are its callee, its arguments, then `order` inputs that sequence it).
    const all = uses.get(result) ?? [];
    const call = all.find((u) => u.at === 1)?.node;
    const args =
      call === undefined ? [] : call.inputs.slice(1, call.inputs.length - (call.order ?? 0));
    const callee = call?.inputs[0];
    const source = g.nodes.find((n) => callee !== undefined && n.outputs[0] === callee);
    if (
      call !== undefined &&
      call.kind === "op" &&
      call.label === "CallExpression" &&
      args.length === 1 &&
      args[0] === result &&
      all.every((u) => u.node === call) &&
      source?.kind === "diamond-source" &&
      source.diamond?.symbol !== undefined &&
      star(source.diamond.symbol)
    ) {
      result = call.outputs[0] as string;
      viaStar = true;
    }
  }
  const marked = viaStar ? ({ star: true } as const) : {};
  const all = uses.get(result) ?? [];
  const only = all.length === 1 ? all[0] : undefined;
  if (only !== undefined && only.node.kind === "op" && only.node.label?.startsWith("declares:")) {
    const names = JSON.parse(only.node.label.slice("declares:".length)) as string[];
    const name = names[only.at];
    return typeof name === "string" ? { binding: name, ...marked } : "all";
  }
  const keys = memberKeysOfValue(uses, result);
  if (keys === undefined) return "all";
  return viaStar ? starKeys(keys) : { keys };
}

/**
 * The keys of a module's exports read through `__importStar` of it (DEC-EMIT-IMPORT-STAR-001):
 * those read off its result, and `__esModule`, which the helper reads; "all" for `default`, which
 * is the exports object itself.
 */
export function starKeys(keys: ReadonlySet<string>): { keys: Set<string>; star: true } | "all" {
  if (keys.has("default")) return "all";
  return { keys: new Set([...keys, "__esModule"]), star: true };
}

type Node = DucGraph["nodes"][number];

/**
 * Whether a module atom's statements set a member of the function it declares as `name` where the
 * module runs (#2396: deepmerge-json's `merge.clone = function …`): a write of a member other than
 * the binding's own `.value` to a value read from the binding's cell, or, for a binding never
 * rebound, its declared value the result of a member write.
 */
function setsMembersOf(g: DucGraph, name: string): boolean {
  const declares = g.nodes.find((n) => n.kind === "op" && n.label?.startsWith("declares:"));
  if (declares?.label === undefined) return false;
  let names: unknown;
  try {
    names = JSON.parse(declares.label.slice("declares:".length));
  } catch {
    return false;
  }
  const at = Array.isArray(names) ? names.indexOf(name) : -1;
  const read =
    at < 0
      ? undefined
      : g.nodes.find((n) => n.outputs.includes(declares.inputs[at] as Node["outputs"][number]));
  // A function never rebound is declared as the value its members were last set on (buffer-crc32's
  // `crc32.signed = function …`): the declared value is a member write's result.
  if (read?.kind === "op" && read.label !== ".value=" && /^\.[^=]+=$/.test(read.label ?? ""))
    return true;
  // From graph format 8 a store rebinds no name: the declared value is the function itself, and the
  // member write takes it as its object (its first input).
  const declared = at < 0 ? undefined : declares.inputs[at];
  if (
    declared !== undefined &&
    g.nodes.some(
      (n) =>
        n.kind === "op" &&
        n.label !== ".value=" &&
        /^\.[^=]+=$/.test(n.label ?? "") &&
        n.inputs[0] === declared,
    )
  )
    return true;
  // The binding's cell: what its declared value is read from (`.value` of the cell).
  if (read?.kind !== "op" || read.label !== ".value") return false;
  const cell = read.inputs[0];
  const fromCell = new Set(
    g.nodes
      .filter((n) => n.kind === "op" && n.label === ".value" && n.inputs[0] === cell)
      .map((n) => n.outputs[0]),
  );
  return g.nodes.some(
    (n) =>
      n.kind === "op" &&
      /^\.[^=]+=$/.test(n.label ?? "") &&
      n.label !== ".value=" &&
      fromCell.has(n.inputs[0] as Node["outputs"][number]),
  );
}

/** The keys of the object literal that makes `value`, when every key is a constant name. */
function objectKeysOf(g: DucGraph, value: Node["outputs"][number]): string[] | undefined {
  const made = g.nodes.find((n) => n.outputs.includes(value));
  if (made?.kind !== "op" || !made.label?.startsWith("object:")) return undefined;
  let keys: unknown;
  try {
    keys = JSON.parse(made.label.slice("object:".length));
  } catch {
    return undefined;
  }
  return Array.isArray(keys) &&
    keys.length === made.inputs.length &&
    keys.every((k) => typeof k === "string" && /^[A-Za-z_$][\w$]*$/.test(k))
    ? (keys as string[])
    : undefined;
}

/**
 * A statement `module.exports = { k: v, … }` with only the properties whose key is read (#2128):
 * the module's exports are read by those keys alone. A property is left out only when leaving it
 * out leaves out no effect: its value is a name, a literal or a function expression that nothing
 * else in the graph uses, or `require("<specifier>")` (jsonwebtoken's `decode: require("./decode")`),
 * which emit treats as it treats a `require` binding nothing reads. A member read, which may run a
 * getter, and any other call stay. A left-out `require` call is taken out of the heap order: what
 * the call ordered after it is ordered after what it was ordered after. Undefined when the
 * statement is not of that form or nothing is left out.
 */
export function sliceExportObject(g: DucGraph, read: ReadonlySet<string>): DucGraph | undefined {
  if (g.branches !== undefined && g.branches.length > 0) return undefined;
  const write = g.nodes.filter((n) => n.kind === "op" && n.label === ".exports=");
  if (write.length !== 1) return undefined;
  const w = write[0] as Node;
  const madeBy = (v: Node["outputs"][number]) => g.nodes.find((n) => n.outputs.includes(v));
  const target = madeBy(w.inputs[0] as Node["outputs"][number]);
  if (target?.kind !== "diamond-source" || target.diamond?.symbol !== "module") return undefined;
  return sliceObjectValue(g, w.inputs[1] as Node["outputs"][number], read, false);
}

/**
 * A statement that writes its module's exports by constant keys and does nothing else
 * (`exports.byteToHex = exports.URL = … = void 0;`, TypeScript's CommonJS preamble), with only the
 * writes of keys `read` (#2348, item 2 of the 17:29 read: a binding nothing reads is not written).
 * A write left out takes nothing with it that has an effect: its value is a literal, a name, a
 * function expression or `void` of a literal, or a value a kept write also writes. What it ordered
 * after it is ordered after what it was ordered after. Undefined when the statement is not of that
 * form or nothing is left out.
 */
export function sliceExportWrites(g: DucGraph, read: ReadonlySet<string>): DucGraph | undefined {
  if (g.branches !== undefined && g.branches.length > 0) return undefined;
  type V = Node["outputs"][number];
  const madeBy = (v: V) => g.nodes.find((n) => n.outputs.includes(v));
  const exports = g.nodes.filter(
    (n) =>
      n.kind === "diamond-source" &&
      n.diamond?.symbol === "exports" &&
      n.diamond.spec === undefined,
  );
  if (exports.length !== 1) return undefined;
  const ex = (exports[0] as Node).outputs[0] as V;
  const users = g.nodes.filter((n) => n.inputs.includes(ex));
  const keyOf = (n: Node): string | undefined =>
    n.kind === "op" &&
    n.region === undefined &&
    n.outputs.length === 1 &&
    n.inputs[0] === ex &&
    n.inputs.indexOf(ex, 1) < 0 &&
    n.inputs.length === (n.order === 1 ? 3 : 2)
      ? /^\.([A-Za-z_$][\w$]*)=$/.exec(n.label ?? "")?.[1]
      : undefined;
  if (users.some((n) => keyOf(n) === undefined)) return undefined;
  const observed = new Set<string>(g.obs);
  const usesOf = (v: V, nodes: readonly Node[]) =>
    nodes.flatMap((n) => n.inputs.flatMap((x, i) => (x === v ? [[n, i] as const] : [])));
  const inert = (v: V): boolean => {
    const m = madeBy(v);
    if (m === undefined || m.region !== undefined) return false;
    if (m.kind === "literal-source" || m.kind === "diamond-source") return m.inputs.length === 0;
    if (m.kind === "op" && m.label === "closure") return m.inputs.length === 0;
    return (
      m.kind === "op" &&
      m.label === "js.void" &&
      m.inputs.length === 1 &&
      madeBy(m.inputs[0] as V)?.kind === "literal-source"
    );
  };
  // A value an expression of the statement makes (`exports.lineDiff = new LineDiff()`): written as
  // its own statement where the write goes, it runs as it did.
  const ownStatement = (v: V): boolean => {
    const m = madeBy(v);
    return (
      m?.kind === "op" && m.region === undefined && m.closure === undefined && m.label !== "closure"
    );
  };
  const kept = users.filter((n) => read.has(keyOf(n) as string));
  let nodes: Node[] = [...g.nodes];
  let dropped = 0;
  for (const w of users) {
    if (read.has(keyOf(w) as string)) continue;
    const out = w.outputs[0] as V;
    const value = w.inputs[1] as V;
    const now = nodes.find((n) => n.id === w.id) as Node;
    // Its output only the heap token of what follows it.
    const tokens = usesOf(out, nodes);
    if (
      observed.has(out) ||
      !tokens.every(([n, at]) => n.order === 1 && at === n.inputs.length - 1) ||
      !(inert(value) || kept.some((k) => k.inputs[1] === value) || ownStatement(value))
    )
      continue;
    dropped++;
    const before = now.order === 1 ? now.inputs[now.inputs.length - 1] : undefined;
    nodes = nodes
      .filter((n) => n.id !== w.id)
      .map((n) => {
        if (!tokens.some(([t]) => t === n)) return n;
        if (before !== undefined)
          return { ...n, inputs: [...n.inputs.slice(0, -1), before] } as Node;
        const { order: _order, ...rest } = n;
        return { ...rest, inputs: n.inputs.slice(0, -1) } as Node;
      });
  }
  if (dropped === 0) return undefined;
  // What only the writes left out used: `void 0` and its literal, the `exports` source.
  for (;;) {
    const used = new Set<string>([
      ...g.obs,
      ...nodes.flatMap((n) => n.inputs as readonly string[]),
    ]);
    const dead = nodes.filter(
      (n) =>
        n.region === undefined &&
        n.outputs.length > 0 &&
        n.outputs.every((o) => !used.has(o)) &&
        (n.kind === "literal-source" ||
          n.kind === "diamond-source" ||
          (n.kind === "op" && (n.label === "js.void" || n.label === "closure"))),
    );
    if (dead.length === 0) break;
    nodes = nodes.filter((n) => !dead.includes(n));
  }
  const values = new Set<string>(nodes.flatMap((n) => n.outputs as readonly string[]));
  return { ...g, nodes, values: g.values.filter((v) => values.has(v)) };
}

/**
 * Whether a statement does nothing but write its module's own exports by constant keys, with values
 * made of literals, object and array literals, regular expressions of literals and functions
 * (#2348): `exports.BITS = 128;`, `exports.RE = /…/i;`, `Object.defineProperty(exports,
 * "__esModule", { value: true });`. Running such a module does nothing a module that does not read
 * its exports can see.
 */
export function writesOnlyOwnExports(g: DucGraph): boolean {
  if (g.branches !== undefined && g.branches.length > 0) return false;
  type V = Node["outputs"][number];
  const madeBy = new Map<string, Node>(
    g.nodes.flatMap((n) => n.outputs.map((o) => [o as string, n] as const)),
  );
  const source = (v: V | undefined, symbol: string): boolean => {
    const n = v === undefined ? undefined : madeBy.get(v);
    return (
      n?.kind === "diamond-source" && n.diamond?.symbol === symbol && n.diamond.spec === undefined
    );
  };
  const literal = (v: V | undefined): string | undefined => {
    const n = v === undefined ? undefined : madeBy.get(v);
    return n?.kind === "literal-source" ? n.label : undefined;
  };
  const exportsAt = new Set(
    g.nodes.flatMap((n) => (source(n.outputs[0], "exports") ? [n.outputs[0] as string] : [])),
  );
  return g.nodes.every((n) => {
    if (n.region !== undefined) return false;
    if (n.kind === "literal-source") return true;
    if (n.kind === "diamond-source")
      return (
        n.diamond?.spec === undefined &&
        ["exports", "Object", "RegExp"].includes(n.diamond?.symbol ?? "")
      );
    if (n.kind !== "op") return false;
    const label = n.label ?? "";
    const [first, second, third] = n.inputs;
    if (label.startsWith("declares:")) return n.inputs.length === 0;
    if (label === "closure") return n.inputs.length === 0;
    if (label === "js.void") return literal(first) !== undefined;
    if (label === "ArrayLiteral" || label.startsWith("object:")) return n.order === undefined;
    // A write of a constant key to the exports, in the heap order.
    if (/^\.[A-Za-z_$][\w$]*=$/.test(label)) return exportsAt.has(first as string);
    // `Object.defineProperty`, read to be called just below.
    if (label === ".defineProperty") return source(first, "Object");
    if (label === "CallExpression") {
      const callee = madeBy.get(first as string);
      const key = literal(third);
      return (
        callee?.label === ".defineProperty" &&
        exportsAt.has(second as string) &&
        key !== undefined &&
        key.startsWith('"') &&
        madeBy.get(n.inputs[3] as string)?.label?.startsWith("object:") === true
      );
    }
    // A regular expression of literals that compiles.
    if (label === "NewExpression" && source(first, "RegExp")) {
      const args = n.inputs.slice(1, n.order === 1 ? -1 : undefined).map((v) => literal(v));
      if (args.length === 0 || args.length > 2 || args.some((a) => !a?.startsWith('"')))
        return false;
      try {
        new RegExp(
          JSON.parse(args[0] as string),
          args[1] === undefined ? undefined : JSON.parse(args[1]),
        );
        return true;
      } catch {
        return false;
      }
    }
    return false;
  });
}

/**
 * A statement `var o = { k: v, … }` that has no effect (the shave showed every value pure), with
 * only the properties whose key is read (#2128: validator's exports' object, read off the module's
 * exports by key). Its values are left out whole: a member read is of an object with no accessor,
 * which the statement's `none` says. Undefined when it is not of that form or nothing is left out.
 */
export function sliceDeclaredObject(g: DucGraph, read: ReadonlySet<string>): DucGraph | undefined {
  if (g.branches !== undefined && g.branches.length > 0) return undefined;
  const declare = g.nodes.find((n) => n.outputs.includes(g.obs[0] as Node["outputs"][number]));
  if (declare === undefined || g.obs.length !== 1 || declare.inputs.length !== 1) return undefined;
  return sliceObjectValue(g, declare.inputs[0] as Node["outputs"][number], read, true);
}

/**
 * The graph with the object literal `value` holding only the keys `read` (see sliceExportObject).
 * `pure`: every value is known to have no effect, so a value left out takes with it whatever only
 * it uses.
 */
function sliceObjectValue(
  g: DucGraph,
  value: Node["outputs"][number],
  read: ReadonlySet<string>,
  pure: boolean,
): DucGraph | undefined {
  const madeBy = (v: Node["outputs"][number]) => g.nodes.find((n) => n.outputs.includes(v));
  const keys = objectKeysOf(g, value);
  const object = madeBy(value);
  if (keys === undefined || object === undefined) return undefined;
  // Each value's uses: [node, input index]; and whether the graph's result or a branch names it.
  const usesOf = (v: Node["outputs"][number], nodes: readonly Node[]) =>
    nodes.flatMap((n) => n.inputs.flatMap((x, i) => (x === v ? [[n, i] as const] : [])));
  const observed = new Set<string>(g.obs);
  if (usesOf(value, g.nodes).length !== 1 || observed.has(value)) return undefined;
  // `require("<string>")`: its callee the free `require`, its argument a string literal.
  const isRequire = (n: Node): boolean => {
    if (n.kind !== "op" || n.label !== "CallExpression" || n.region !== undefined) return false;
    if (n.inputs.length !== (n.order === 1 ? 3 : 2)) return false;
    const callee = madeBy(n.inputs[0] as Node["outputs"][number]);
    const arg = madeBy(n.inputs[1] as Node["outputs"][number]);
    return (
      callee?.kind === "diamond-source" &&
      callee.diamond?.symbol === "require" &&
      callee.diamond.spec === undefined &&
      arg?.kind === "literal-source" &&
      typeof arg.label === "string" &&
      arg.label.startsWith('"')
    );
  };
  let nodes: Node[] = [...g.nodes];
  const kept: number[] = [];
  let dropped = 0;
  for (const [i, k] of keys.entries()) {
    const v = object.inputs[i] as Node["outputs"][number];
    // The node as it is now (an earlier left-out call may have re-ordered it).
    const made = nodes.find((n) => n.outputs.includes(v));
    const uses = usesOf(v, nodes);
    if (read.has(k) || made === undefined || observed.has(v) || made.outputs.length !== 1) {
      kept.push(i);
      continue;
    }
    const source =
      (made.kind === "diamond-source" ||
        made.kind === "literal-source" ||
        (made.kind === "op" && made.label === "closure")) &&
      made.inputs.length === 0 &&
      made.region === undefined &&
      uses.length === 1;
    // A `require` call: used by the object, and otherwise only as the heap token of what follows it.
    const tokens = uses.filter(([n]) => n !== object);
    const required =
      isRequire(made) &&
      uses.length - tokens.length === 1 &&
      tokens.every(([n, at]) => n.order === 1 && at === n.inputs.length - 1);
    // With every value pure: a member read of a source (`_isEmail.default`), used by the object
    // and otherwise only as the heap token of the read after it.
    const member =
      pure &&
      made.kind === "op" &&
      made.region === undefined &&
      made.inputs.length === (made.order === 1 ? 2 : 1) &&
      uses.length - tokens.length === 1 &&
      tokens.every(([n, at]) => n.order === 1 && at === n.inputs.length - 1);
    if (!source && !required && !member) {
      kept.push(i);
      continue;
    }
    dropped++;
    const before = made.order === 1 ? made.inputs[made.inputs.length - 1] : undefined;
    nodes = nodes
      .filter((n) => n !== made)
      .map((n) => {
        if (!tokens.some(([t]) => t === n)) return n;
        if (before !== undefined)
          return { ...n, inputs: [...n.inputs.slice(0, -1), before] } as Node;
        // It was the first heap operation: what followed it is first now.
        const { order: _order, ...rest } = n;
        return { ...rest, inputs: n.inputs.slice(0, -1) } as Node;
      });
  }
  if (dropped === 0) return undefined;
  const sliced = nodes.map((n) =>
    n === object
      ? ({
          ...n,
          label: `object:${JSON.stringify(kept.map((i) => keys[i]))}`,
          inputs: kept.map((i) => object.inputs[i] as Node["outputs"][number]),
        } as Node)
      : n,
  );
  // Sources nothing uses any more (a left-out call's callee and argument).
  const used = new Set<string>([...g.obs, ...sliced.flatMap((n) => n.inputs as readonly string[])]);
  const live = sliced.filter(
    (n) =>
      n.inputs.length > 0 ||
      (n.kind !== "diamond-source" && n.kind !== "literal-source") ||
      n.outputs.some((o) => used.has(o)),
  );
  const values = new Set<string>(live.flatMap((n) => n.outputs as readonly string[]));
  return { ...g, nodes: live, values: g.values.filter((v) => values.has(v)) };
}

/**
 * The keys a statement writes to its module's exports (`exports.k = …`, `module.exports.k = …`,
 * `Object.defineProperty(exports, "k", …)`); undefined when it writes them any other way
 * (`module.exports = …`, a computed key, `exports` passed): then what it writes is not known.
 */
function exportKeysWritten(g: DucGraph): Set<string> | undefined {
  const keys = new Set<string>();
  const visit = (graph: DucGraph): boolean => {
    const uses = usesOf(graph);
    const literal = new Map<string, string>();
    const objectDefine = new Set<string>();
    const objects = new Set<string>();
    for (const n of graph.nodes) {
      if (n.kind === "literal-source")
        try {
          const v = JSON.parse(n.label ?? "") as unknown;
          if (typeof v === "string") literal.set(n.outputs[0] as string, v);
        } catch {
          // not a string literal
        }
      if (n.kind === "diamond-source" && n.diamond?.symbol === "Object")
        objects.add(n.outputs[0] as string);
    }
    for (const n of graph.nodes)
      if (n.kind === "op" && n.label === ".defineProperty" && objects.has(n.inputs[0] as string))
        objectDefine.add(n.outputs[0] as string);
    // `exports`, and `module.exports` read off `module`.
    const exportsValues: string[] = [];
    for (const n of graph.nodes) {
      if (n.closure !== undefined && !visit(n.closure)) return false;
      if (n.kind !== "diamond-source" || n.diamond === undefined) continue;
      if (n.diamond.symbol === "exports") exportsValues.push(n.outputs[0] as string);
      else if (n.diamond.symbol === "module")
        for (const { node, at } of uses.get(n.outputs[0] as string) ?? []) {
          if (node.kind === "op" && at === 0 && node.label === ".exports")
            exportsValues.push(node.outputs[0] as string);
          else if (node.kind === "op" && at === 0 && node.label === ".exports=") {
            // `module.exports = { k: …, … }`: it writes those keys.
            const object = objectKeysOf(graph, node.inputs[1] as Node["outputs"][number]);
            if (object === undefined) return false;
            for (const k of object) keys.add(k);
          } else return false;
        }
    }
    for (const v of exportsValues)
      for (const { node, at } of uses.get(v) ?? []) {
        const w = node.kind === "op" && at === 0 ? MEMBER_WRITE.exec(node.label ?? "") : null;
        if (w !== null) {
          keys.add(w[1] as string);
          continue;
        }
        // Object.defineProperty(exports, "k", …): the call's callee, then its arguments.
        const key = node.inputs[at + 1];
        if (
          node.kind === "op" &&
          node.label === "CallExpression" &&
          objectDefine.has(node.inputs[0] as string) &&
          key !== undefined &&
          literal.has(key) &&
          (node.inputs as readonly unknown[]).indexOf(v) === at
        ) {
          keys.add(literal.get(key) as string);
          continue;
        }
        return false;
      }
    return true;
  };
  return visit(g) ? keys : undefined;
}

/** A module record's facts for a closure (#1290, #1882): its `require`s, its ES imports and exports. */
interface ModuleFacts {
  readonly id: string;
  readonly requires: Readonly<Record<string, string>>;
  readonly imports?: readonly { local: string; module: string; name: string }[];
  readonly exports?: Readonly<Record<string, string | { module: string; name: string }>>;
  readonly exportStar?: readonly string[];
  /** Every module it requests, in the order it runs them, when the record says (#1882). */
  readonly requests?: readonly string[];
}

/**
 * A module stored as its top-level statements (#1958, lane:core's `split`): each statement's atom,
 * what it binds and reads, and whether running it can have an effect the module's evaluation could
 * observe (`some`), or only writes the module's own literal objects or its exports (`writes`).
 */
interface SplitModule {
  readonly moduleRoot: string;
  readonly facts: ModuleFacts;
  /**
   * The module-level binding its exports are, bound to an object literal and read by nothing else
   * (#2128: validator's `var validator = { … }; exports.default = validator; module.exports =
   * exports.default`): its statement is kept sliced to the keys read off the exports.
   */
  readonly exportsAlias?: string;
  readonly statements: readonly {
    readonly specHash: string;
    readonly identity: string;
    readonly kind: "function" | "statement";
    readonly declares: readonly string[];
    readonly reads: readonly string[];
    readonly effect: "none" | "some";
    readonly writes: readonly string[];
    /** The modules it runs by `require`, by specifier: their effects are its too. */
    readonly runs: readonly string[];
    /** Every name it binds is a value the shave computed: it may run as the file loads. */
    readonly inert: boolean;
  }[];
}

/** A record's statements, when it is a module stored as its statements; malformed: undefined. */
function splitStatementsOf(st: readonly unknown[]): SplitModule["statements"] | undefined {
  const strs = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string");
  const out: SplitModule["statements"][number][] = [];
  for (const x of st) {
    const r = x as Record<string, unknown>;
    if (
      typeof r.specHash !== "string" ||
      typeof r.identity !== "string" ||
      (r.kind !== "function" && r.kind !== "statement") ||
      !strs(r.declares) ||
      !strs(r.reads) ||
      (r.effect !== "none" && r.effect !== "some") ||
      (r.writes !== undefined && !strs(r.writes)) ||
      (r.runs !== undefined && !strs(r.runs)) ||
      (r.inert !== undefined && r.inert !== true)
    )
      return undefined;
    out.push({
      specHash: r.specHash,
      identity: r.identity,
      kind: r.kind,
      declares: r.declares,
      reads: r.reads,
      effect: r.effect,
      writes: (r.writes as string[] | undefined) ?? [],
      runs: (r.runs as string[] | undefined) ?? [],
      inert: r.inert === true && r.effect === "none",
    });
  }
  return out;
}

/** A record's ES imports and exports, as stored (#1882); a malformed entry is left out. */
function esmFacts(rec: {
  imports?: unknown;
  exports?: unknown;
  exportStar?: unknown;
  requests?: unknown;
}): Pick<ModuleFacts, "imports" | "exports" | "exportStar" | "requests"> {
  const str = (v: unknown): v is string => typeof v === "string";
  const imports = Array.isArray(rec.imports)
    ? rec.imports.filter(
        (i): i is { local: string; module: string; name: string } =>
          i !== null && typeof i === "object" && str(i.local) && str(i.module) && str(i.name),
      )
    : undefined;
  let exports: Record<string, string | { module: string; name: string }> | undefined;
  if (rec.exports !== null && typeof rec.exports === "object") {
    exports = {};
    for (const [k, v] of Object.entries(rec.exports as Record<string, unknown>)) {
      if (str(v)) exports[k] = v;
      else if (v !== null && typeof v === "object") {
        const r = v as { module?: unknown; name?: unknown };
        if (str(r.module) && str(r.name)) exports[k] = { module: r.module, name: r.name };
      }
    }
  }
  const exportStar = Array.isArray(rec.exportStar) ? rec.exportStar.filter(str) : undefined;
  // All or nothing: a list with a malformed entry does not give the order.
  const requests =
    Array.isArray(rec.requests) && rec.requests.every(str) ? (rec.requests as string[]) : undefined;
  return {
    ...(imports !== undefined && imports.length > 0 ? { imports } : {}),
    ...(exports !== undefined && Object.keys(exports).length > 0 ? { exports } : {}),
    ...(exportStar !== undefined && exportStar.length > 0 ? { exportStar } : {}),
    ...(requests !== undefined && requests.length > 0 ? { requests } : {}),
  };
}

/** Whether a module exports by ESM: a CommonJS module's import reads its `module.exports`. */
/** A stored module record, as `collectClosure` reads it. */
interface StoredRecord {
  readonly id: string;
  readonly statements: readonly { readonly specHash?: unknown; readonly identity?: unknown }[];
  readonly requires?: Record<string, unknown>;
  readonly imports?: unknown;
  readonly exports?: unknown;
  readonly exportStar?: unknown;
  readonly requests?: unknown;
  /** The binding the module's exports are (#2128, Babel's trailer), when the shave showed one. */
  readonly exportsAlias?: unknown;
}

/** A stored module record, parsed: undefined where it is not one. */
/**
 * A closure's module records by the rows they were made from (#2346). A registry lists its rows
 * afresh on each call, so only a caller that hands every closure the same rows (emitRootsToDisk,
 * over one registry it does not write) shares them.
 */
const recordsByRows = new WeakMap<object, unknown>();

function parseRecord(text: string): StoredRecord | undefined {
  let rec: { id?: unknown; statements?: unknown };
  try {
    rec = JSON.parse(text);
  } catch {
    return undefined;
  }
  const st = rec.statements;
  if (typeof rec.id !== "string" || !Array.isArray(st) || st.length === 0) return undefined;
  return rec as StoredRecord;
}

/** The modules an ES module's record names: its imports', re-exports' and requests' modules. */
function esmRequests(f: ModuleFacts): string[] {
  const out = (f.imports ?? []).map((i) => i.module);
  for (const v of Object.values(f.exports ?? {})) if (typeof v !== "string") out.push(v.module);
  out.push(...(f.exportStar ?? []), ...(f.requests ?? []));
  return out;
}

const isEsm = (f: ModuleFacts): boolean =>
  f.exports !== undefined || f.exportStar !== undefined || f.requests !== undefined;

/**
 * The modules an ES module requests, in the order ECMAScript runs them (#1882): its imports,
 * re-exports and side-effect imports, each at its first request. A record that lists its
 * `requests` says so. One that does not (made before it did) keeps the order of the imports and of
 * the `export *`s, not how they interleave, so a module whose order it does not determine is
 * refused: one that imports and re-exports from different modules, or re-exports by name and by
 * `export *` from different modules.
 */
function requestOrder(f: ModuleFacts): string[] {
  const unique = (xs: readonly string[]): string[] => [...new Set(xs)];
  if (f.requests !== undefined) return unique(f.requests);
  const imported = unique((f.imports ?? []).map((i) => i.module));
  const stars = unique(f.exportStar ?? []);
  const named = unique(
    Object.values(f.exports ?? {}).flatMap((r) => (typeof r === "string" ? [] : [r.module])),
  );
  const reexported = unique([...stars, ...named]);
  if (reexported.length === 0) return imported;
  if (imported.length === 0) {
    if (named.every((m) => stars.includes(m))) return stars;
    if (stars.length === 0 && named.length === 1) return named;
  } else if (reexported.every((m) => m === imported[0])) return imported;
  throw new Error(
    `the record of ${f.id} does not say in which order it runs the modules it imports and re-exports (${[...new Set([...imported, ...reexported])].join(", ")})`,
  );
}

/**
 * Refuses a cycle through an ES import (#1882): a module that requests itself, through its imports
 * and re-exports or the modules those require, reads a module still running. ECMAScript then reads
 * a binding before it is bound, or a function hoisted, which a module run on its first request
 * does not give exactly.
 */
function esmCycles(atoms: readonly ClosureAtom[]): void {
  const edges = new Map<string, string[]>();
  for (const a of atoms)
    if (a.module !== undefined)
      edges.set(a.name, [...(a.module.requests ?? []), ...Object.values(a.module.requires)]);
  for (const a of atoms) {
    for (const start of a.module?.requests ?? []) {
      const seen = new Set<string>();
      const stack = [start];
      while (stack.length > 0) {
        const m = stack.pop() as string;
        if (m === a.name)
          throw new Error(
            `the module ${a.module?.id} imports ${start}, which runs it again (an import cycle), refused`,
          );
        if (seen.has(m)) continue;
        seen.add(m);
        stack.push(...(edges.get(m) ?? []));
      }
    }
  }
}

/** The graph a stored implementation holds, its links attached. */
function graphOf(impl: DucImplementationRow): DucGraph {
  return unpackGraph({
    formatVersion: impl.formatVersion,
    structure: impl.structure,
    // A stored link's reason is one the store wrote: a diamond reason.
    links: impl.links as unknown as Parameters<typeof unpackGraph>[0]["links"],
    ...(impl.annotations !== undefined && impl.annotations !== null
      ? { annotations: impl.annotations }
      : {}),
  });
}

/** The contract's input and output types, as the emitters annotate them. */
/**
 * A contract's `names` (DEC-CONTRACT-SOURCE-NAMES-001): each emitter value name to the source's
 * name for it. Only a pair that is an emitter value name and a name the source can be written by
 * is kept; a contract that holds none, or none such, gives none.
 */
export function contractNamesOf(
  bytes: Uint8Array | null,
): Readonly<Record<string, string>> | undefined {
  if (bytes === null) return undefined;
  let names: unknown;
  try {
    names = (JSON.parse(new TextDecoder().decode(bytes)) as { names?: unknown }).names;
  } catch {
    return undefined;
  }
  if (names === null || typeof names !== "object" || Array.isArray(names)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(names))
    if (typeof v === "string" && isEmitterValueName(k) && isSourceName(v)) out[k] = v;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * A contract's types as the shave chose an implementation's operations by them (`byMeaning`): what
 * an emit's text is lifted back with to compare with the stored graph (#2348). None where the
 * contract is missing or its types do not parse.
 */
export function contractMeaningOf(bytes: Uint8Array | null): Signature | undefined {
  if (bytes === null) return undefined;
  try {
    return contractSignature(
      JSON.parse(new TextDecoder().decode(bytes)) as Parameters<typeof contractSignature>[0],
    );
  } catch {
    return undefined;
  }
}

function signatureOf(bytes: Uint8Array | null): EmitSignature | undefined {
  if (bytes === null) return undefined;
  try {
    const spec = JSON.parse(new TextDecoder().decode(bytes)) as {
      inputs?: { name?: string; type?: string; optional?: boolean }[];
      outputs?: { type?: string }[];
      overloads?: {
        inputs?: { type?: string; optional?: boolean; rest?: boolean }[];
        output?: string;
      }[];
    };
    const inputs = (spec.inputs ?? []).map((i) => i.type ?? "unknown");
    // The parameters the contract has optional, which the emitter writes `x?: T` (#1667).
    const optional = (spec.inputs ?? []).map((i) => i.optional === true);
    // The parameters' names, which the TypeScript emitter writes them by (#2348).
    const names = (spec.inputs ?? []).map((i) => i.name);
    const output = spec.outputs?.[0]?.type;
    // The declared overloads, written above the implementation (#2348): each typed throughout.
    const overloads = (spec.overloads ?? []).map((o) => ({
      inputs: (o.inputs ?? []).map((i) => i.type ?? ""),
      optional: (o.inputs ?? []).map((i) => i.optional === true),
      rest: (o.inputs ?? []).map((i) => i.rest === true),
      output: o.output ?? "",
    }));
    const typedOverloads =
      overloads.length > 1 &&
      overloads.every((o) => o.output !== "" && o.inputs.every((t) => t !== ""));
    return {
      inputs,
      ...(output !== undefined ? { output } : {}),
      ...(typedOverloads ? { overloads } : {}),
      ...(names.some((n) => n !== undefined) ? { names } : {}),
      ...(optional.some((o) => o) ? { optional } : {}),
    };
  } catch {
    return undefined;
  }
}

/** The exported function's name in a block's source. */
function exportedName(source: string): string | undefined {
  for (const line of source.split("\n")) {
    const m = line.match(/^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[(<]/);
    if (m?.[1] !== undefined) return m[1];
  }
  return undefined;
}

/**
 * An implementation lifted from sloppy-mode source that does something whose meaning differs by
 * mode (#2348, the steward's (a) on #1667): refused, with why. Every emit is strict-mode code, so
 * emitting it would run it otherwise without saying so (refuse, do not guess).
 */
function refuseSloppy(row: DucImplementationRow): void {
  if (row.sloppy === undefined || row.sloppy === null) return;
  throw new Error(
    `${row.graphRoot.slice(0, 12)} was shaved from sloppy-mode source (CommonJS with no "use strict"), and ${row.sloppy}; every emit is strict, so it is refused`,
  );
}

/** A contract's implementations, in graph-root order (the order is the choice: deterministic). */
async function implementationsOf(
  registry: RegistryView,
  spec: string,
): Promise<{ row: DucImplementationRow; graph: DucGraph }[]> {
  const roots = [...(await registry.listDucImplementations(spec))].sort();
  const out: { row: DucImplementationRow; graph: DucGraph }[] = [];
  for (const root of roots) {
    const row = await registry.getDucImplementation(spec, root);
    if (row !== null) out.push({ row, graph: graphOf(row) });
  }
  return out;
}

/** The implementation chosen for a contract: the first closed one, else the first. */
function chosen<T extends { graph: DucGraph }>(impls: readonly T[]): T | undefined {
  return impls.find((i) => referencesOf(i.graph).unlinked.length === 0) ?? impls[0];
}

/**
 * Resolves a root given as text: a graph root, a contract (spec hash), `<spec>:<root>`, or a block
 * id (what `yakcc query`, `yakcc_resolve` and `yakcc_find_modules` print; #1819), each in full or by
 * a prefix that names one. A block id names the implementation stored with it. A root catalog id,
 * `<pkg>/<file>#<name>` (`bcryptjs@2.4.3/dist/bcrypt.js#compareSync`, the package with or without
 * its version), names the definition's atom in that module (#1958).
 */
/** The contract a root catalog record names as the root's own (#2437), if it names one. */
function recordContract(record: string | undefined): string | undefined {
  if (record === undefined) return undefined;
  try {
    const c = (JSON.parse(record) as { contract?: unknown }).contract;
    return typeof c === "string" && /^[0-9a-f]{64}$/.test(c) ? c : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why a root its catalog entry says has a declarations record cannot be emitted here
 * (DEC-CONTRACT-DECLARATIONS-001; the steward's ruling 1 on #1667, 09:45 UTC 12-27): the registry
 * does not hold the record the entry names. Undefined when the entry names none, or it is here. A
 * root whose record the shave refused (`declarationsRefused`, an overloaded declaration naming its
 * package's types) keeps the surface its contract states, until the steward rules otherwise.
 */
async function declarationsMissing(
  registry: RegistryView,
  record: string,
  contract: string,
): Promise<string | undefined> {
  let rec: { declarations?: unknown };
  try {
    rec = JSON.parse(record) as typeof rec;
  } catch {
    return undefined;
  }
  if (typeof rec.declarations !== "string") return undefined;
  const held = (await registry.getDucDeclarations?.(contract)) ?? null;
  if (held === null)
    return `declarations record missing: the catalog names ${rec.declarations.slice(0, 12)}, this registry holds none`;
  if (declarationsHash(held) !== rec.declarations)
    return `declarations record missing: the catalog names ${rec.declarations.slice(0, 12)}, this registry holds ${declarationsHash(held).slice(0, 12)}`;
  return undefined;
}

export async function resolveGraphRoot(
  registry: RegistryView,
  text: string,
): Promise<GraphRootRef> {
  if (text.includes("#")) {
    const rows = ((await registry.listRootNames?.()) ?? []).filter(
      (r) =>
        r.graphRoot !== null &&
        (`${r.pkg}/${r.id}` === text || `${r.pkg.replace(/(.)@[^@/]*$/, "$1")}/${r.id}` === text),
    );
    const pkgs = new Set(rows.map((r) => r.pkg));
    if (rows.length === 0) throw new Error(`no root ${text} in the root catalog`);
    if (pkgs.size > 1)
      throw new Error(`${text} names roots in ${pkgs.size} versions of the package`);
    const row = rows[0] as (typeof rows)[number];
    // The root's own contract, as its catalog record names it (#2437): the same whatever else the
    // registry stores for its graph root (another package's contract for the same graph, a stated
    // one), so the emitted bytes are the root's alone.
    const own = recordContract(row.record);
    const missing =
      own !== undefined ? await declarationsMissing(registry, row.record, own) : undefined;
    if (missing !== undefined) throw new Error(`${text}: ${missing}`);
    if (
      own !== undefined &&
      (registry.findDucImplementationsByRoot
        ? (await registry.findDucImplementationsByRoot(row.graphRoot as string)).some(
            (r) => r.specHash === own,
          )
        : (await registry.listDucImplementations(own)).includes(row.graphRoot as string))
    )
      return {
        specHash: own,
        graphRoot: row.graphRoot as string,
        module: `${row.pkg}/${row.file}`,
      };
    // A record from before (#2437): the contracts this root implements, first in order. By the root's index where the registry
    // has one: walking every contract read ~27,600 of them per call, about 25 s on the seed (#2346).
    const specs: string[] = registry.findDucImplementationsByRoot
      ? (await registry.findDucImplementationsByRoot(row.graphRoot as string))
          .map((r) => r.specHash)
          .sort()
      : [];
    if (!registry.findDucImplementationsByRoot)
      for (const spec of (await registry.enumerateDucSpecs()).slice().sort())
        if ((await registry.listDucImplementations(spec)).includes(row.graphRoot as string))
          specs.push(spec);
    if (specs[0] === undefined) throw new Error(`the root ${text} has no stored implementation`);
    return {
      specHash: specs[0],
      graphRoot: row.graphRoot as string,
      module: `${row.pkg}/${row.file}`,
    };
  }
  const [a, b] = text.includes(":") ? text.split(":", 2) : [text, undefined];
  const specs = await registry.enumerateDucSpecs();
  const all: GraphRootRef[] = [];
  for (const specHash of specs)
    for (const graphRoot of await registry.listDucImplementations(specHash))
      all.push({ specHash, graphRoot });
  if (b !== undefined) {
    const found = all.filter(
      (r) => r.specHash.startsWith(a as string) && r.graphRoot.startsWith(b),
    );
    if (found.length === 1) return found[0] as GraphRootRef;
    throw new Error(
      found.length === 0
        ? `no implementation ${text}`
        : `${text} names ${found.length} implementations`,
    );
  }
  const byRoot = all.filter((r) => r.graphRoot.startsWith(a as string));
  const rootsNamed = new Set(byRoot.map((r) => r.graphRoot));
  if (rootsNamed.size === 1) {
    // One graph root can implement more than one contract: a root's own, derived from its code, and
    // the one its author stated (`@requires`/`@ensures`), which says more. The one that states the
    // most conditions, then the first in order: not a contract's hash alone, which a change to what
    // a contract carries (its source names, DEC-CONTRACT-SOURCE-NAMES-001) reorders.
    const conditions = async (spec: string): Promise<number> => {
      const bytes = await registry.getDucContract(spec);
      if (bytes === null) return 0;
      try {
        const c = JSON.parse(new TextDecoder().decode(bytes)) as {
          preconditions?: unknown[];
          postconditions?: unknown[];
        };
        return (c.preconditions?.length ?? 0) + (c.postconditions?.length ?? 0);
      } catch {
        return 0;
      }
    };
    const ranked = await Promise.all(
      byRoot.map(async (r) => ({ r, n: await conditions(r.specHash) })),
    );
    ranked.sort((x, y) => y.n - x.n || (x.r.specHash < y.r.specHash ? -1 : 1));
    return (ranked[0] as (typeof ranked)[number]).r;
  }
  if (rootsNamed.size > 1) throw new Error(`${text} names ${rootsNamed.size} graph roots`);
  const bySpec = specs.filter((s) => s.startsWith(a as string));
  if (bySpec.length > 1) throw new Error(`${text} names ${bySpec.length} contracts`);
  const spec = bySpec[0];
  if (spec === undefined) {
    // A block id: the implementations stored with a block whose id it begins.
    const byBlock: GraphRootRef[] = [];
    const blocks = new Set<string>();
    for (const r of all) {
      const row = await registry.getDucImplementation(r.specHash, r.graphRoot);
      const block = row?.blockMerkleRoot;
      if (typeof block === "string" && block.startsWith(a as string)) {
        byBlock.push(r);
        blocks.add(block);
      }
    }
    if (blocks.size > 1) throw new Error(`${text} names ${blocks.size} blocks`);
    if (byBlock.length > 0)
      return [...byBlock].sort((x, y) =>
        x.specHash < y.specHash || (x.specHash === y.specHash && x.graphRoot < y.graphRoot)
          ? -1
          : 1,
      )[0] as GraphRootRef;
    throw new Error(`no graph root, contract or block ${text} in the registry`);
  }
  const impl = chosen(await implementationsOf(registry, spec));
  if (impl === undefined) throw new Error(`the contract ${text} has no implementation`);
  return { specHash: spec, graphRoot: impl.row.graphRoot };
}

export interface CollectOptions {
  /**
   * The names to export from roots that are modules (atoms of a module's statements, #1290): each
   * must be declared by one of them. Default: every name the root modules declare.
   */
  readonly exports?: readonly string[];
  /** The exports' types, by name, where their contracts do not give them (a module's names). */
  readonly signatures?: Readonly<Record<string, EmitSignature>>;
  /**
   * Given, a closure that is not closed is returned as far as it goes, its holes handed here,
   * instead of refused with ClosureHolesError: for a reader of the graph (an audit), never for
   * emit, which cannot lower a reference to nothing.
   */
  readonly onHoles?: (holes: readonly ClosureHole[]) => void;
  /**
   * Graph roots to collect in place of others (#1694 phase 2, improvements taken): wherever the
   * closure would take the implementation `improves` (a root given, or one a link chooses), it takes
   * the stored implementation of `by`. Only a function's graph is replaced by a function's; a module,
   * or a statement of one, as either side is refused (SubstitutionError): its names and its record
   * would have to be replaced with it, which is not built.
   */
  readonly substitutions?: ReadonlyMap<string, string>;
  /**
   * Leave out the class members no reached code reads, where that is proved
   * (DEC-EMIT-MEMBER-SLICE-001). Off by default: opt-in until a recorded benchmark shows a task it
   * moves.
   */
  readonly sliceMembers?: boolean;
  /** Told what the member slice left out, kept, or refused. */
  readonly onMemberSlice?: (slice: MemberSlice) => void;
}

/** A substitution the closure cannot make, with the reason. */
export class SubstitutionError extends Error {
  constructor(
    readonly improves: string,
    readonly by: string,
    reason: string,
  ) {
    super(`cannot take ${by.slice(0, 12)} in place of ${improves.slice(0, 12)}: ${reason}`);
    this.name = "SubstitutionError";
  }
}

/**
 * The closure of the roots: every atom they reference, transitively, each after the atoms it
 * references, under the name it is referenced by. A function root is exported under its block's
 * exported name (or the root catalog's name for its definition, its contract's name, or
 * `atom_<spec>`); a module root, the names it declares
 * (or those of them `options.exports` chooses). Throws ClosureHolesError when a reference has no
 * link, a linked contract no implementation, or a linked module does not declare the name.
 */
export async function collectClosure(
  registry: RegistryView,
  roots: readonly GraphRootRef[],
  options: CollectOptions = {},
): Promise<GraphClosure> {
  const atoms: ClosureAtom[] = [];
  const holes: ClosureHole[] = [];
  // Each atom (an implementation: its contract and its graph's identity, keyOf) and the name the
  // closure gives it. Two modules can share a contract and differ (lodash's _Map.js and _Set.js:
  // `module.exports = getNative(root, "Map")` and `"Set"`), so an atom is not its contract.
  const keyOf = (row: DucImplementationRow): string => `${row.specHash}:${row.graphIdentity}`;
  const named = new Map<string, string>();
  const done = new Set<string>();
  const visiting = new Set<string>();
  const exports: string[] = [];
  // A module's name: its contract's, and its identity's too for a second module of one contract.
  const moduleNames = new Map<string, string>();
  const moduleName = (row: DucImplementationRow): string => {
    const k = keyOf(row);
    const had = moduleNames.get(k);
    if (had !== undefined) return had;
    const base = `module_${row.specHash.slice(0, 12)}`;
    const n = [...moduleNames.values()].includes(base)
      ? `${base}_${row.graphIdentity.slice(0, 8)}`
      : base;
    moduleNames.set(k, n);
    return n;
  };

  // The root catalog's names (#1657): each definition's name, by the graph root covering it.
  let catalog: Map<string, string> | undefined;
  const catalogName = async (graphRoot: string): Promise<string | undefined> => {
    if (catalog === undefined) {
      catalog = new Map();
      for (const r of (await registry.listRootNames?.()) ?? [])
        if (r.graphRoot !== null && /^[A-Za-z_$][\w$]*$/.test(r.name) && !catalog.has(r.graphRoot))
          catalog.set(r.graphRoot, r.name);
    }
    return catalog.get(graphRoot);
  };

  const rootName = async (row: DucImplementationRow): Promise<string> => {
    if (row.blockMerkleRoot !== null && row.blockMerkleRoot !== undefined) {
      const block = await registry.getBlock(row.blockMerkleRoot as BlockMerkleRoot);
      const name = block !== null ? exportedName(block.implSource) : undefined;
      if (name !== undefined) return name;
    }
    const cataloged = await catalogName(row.graphRoot);
    if (cataloged !== undefined) return cataloged;
    // An implementation received over the wire has no block: its contract's name.
    const contract = await registry.getDucContract(row.specHash);
    if (contract !== null) {
      try {
        const n = (JSON.parse(new TextDecoder().decode(contract)) as { name?: unknown }).name;
        if (typeof n === "string" && /^[A-Za-z_$][\w$]*$/.test(n)) return n;
      } catch {
        // Not a contract's JSON: the default name.
      }
    }
    return `atom_${row.specHash.slice(0, 12)}`;
  };

  // The module records (#1290, #1712, #1882): each module atom's id, its `require`s and its ES
  // imports and exports, by the atom's contract and graph identity; each id's atom and record.
  let records:
    | {
        byAtom: Map<string, ModuleFacts>;
        byId: Map<string, { specHash: string; identity: string; facts: ModuleFacts }>;
        /** Modules stored as their statements (#1958), by id; each statement's module, by atom. */
        split: Map<string, SplitModule>;
        /** Each statement's places, by its contract: one statement can be several modules'. */
        bySpec: Map<string, { id: string; index: number }[]>;
      }
    | undefined;
  const recordsOf = async (): Promise<NonNullable<typeof records>> => {
    if (records === undefined) {
      const rows = (await registry.listDucModules?.()) ?? [];
      // Worked out once for the same rows (#2346): a caller that collects many closures over one
      // unchanging registry hands each the same rows, and the records are made from them alone.
      const known = recordsByRows.get(rows);
      if (known !== undefined) {
        records = known as NonNullable<typeof records>;
        return records;
      }
      records = { byAtom: new Map(), byId: new Map(), split: new Map(), bySpec: new Map() };
      recordsByRows.set(rows, records);
      const parsed: { moduleRoot: string; rec: StoredRecord; facts: ModuleFacts }[] = [];
      for (const r of rows) {
        const rec = parseRecord(r.record);
        if (rec === undefined) continue;
        const requires: Record<string, string> = {};
        for (const [k, v] of Object.entries(rec.requires ?? {}))
          if (typeof v === "string") requires[k] = v;
        parsed.push({
          moduleRoot: r.moduleRoot,
          rec,
          facts: { id: rec.id, requires, ...esmFacts(rec) },
        });
      }
      // The modules another ES module names.
      const requested = new Set(parsed.flatMap(({ facts }) => esmRequests(facts)));
      for (const { moduleRoot, rec, facts } of parsed) {
        const st = rec.statements;
        // A module stored as its statements (#1958): each its own atom. An ES module that is its one
        // function (#2128) is too: its statement's atom is the function, which reads the module's
        // imports as its statements do.
        // (Only an ES module's that imports a name or that another module names: one alone, a
        // CommonJS module and a C unit of one function are the function, stored whole.)
        const sole =
          st.length === 1 &&
          (st[0] as { kind?: unknown }).kind === "function" &&
          isEsm(facts) &&
          ((facts.imports?.length ?? 0) > 0 || requested.has(facts.id));
        // A module split into one statement (#2128): its statement says its effect, which a
        // module stored whole does not.
        const one = st.length === 1 && typeof (st[0] as { effect?: unknown }).effect === "string";
        if (st.length > 1 || sole || one) {
          // A module's one function reads no other statement of it, and declaring it does nothing.
          const statements = splitStatementsOf(
            sole ? [{ reads: [], effect: "none", ...(st[0] as object) }] : st,
          );
          if (statements === undefined) continue;
          records.split.set(rec.id, {
            moduleRoot,
            facts,
            statements,
            ...(typeof rec.exportsAlias === "string" ? { exportsAlias: rec.exportsAlias } : {}),
          });
          for (const [index, x] of statements.entries())
            records.bySpec.set(x.specHash, [
              ...(records.bySpec.get(x.specHash) ?? []),
              { id: rec.id, index },
            ]);
          continue;
        }
        // A module stored whole: one statement atom (DEC-SHAVE-MODULE-ATOMS-001).
        const { specHash, identity } = st[0] as { specHash?: unknown; identity?: unknown };
        if (typeof specHash !== "string" || typeof identity !== "string") continue;
        records.byAtom.set(`${specHash}:${identity}`, facts);
        records.byId.set(rec.id, { specHash, identity, facts });
      }
    }
    return records;
  };
  /** A module atom's record by the module a `require` reached it as, where several are that atom. */
  const reachedAs = new Map<string, string>();
  const recordOf = async (row: DucImplementationRow) => {
    const id = reachedAs.get(keyOf(row));
    const r = await recordsOf();
    return (
      (id !== undefined ? r.byId.get(id)?.facts : undefined) ??
      r.byAtom.get(`${row.specHash}:${row.graphIdentity}`)
    );
  };
  /**
   * A module's anonymous export (#1832: jsonwebtoken's `module.exports = function (jwt, options)
   * { … }`, stored as a root graph of its own): module statements that declare no name and write
   * `module.exports`, with no record. Emitted as a module of its own; its value is its exports.
   */
  const exportsAtom = async (row: DucImplementationRow, graph: DucGraph): Promise<boolean> =>
    declaredNamesOf(graph)?.length === 0 &&
    graph.nodes.some((n) => n.diamond?.symbol === "module") &&
    (await recordOf(row)) === undefined &&
    // (Not a statement of a module stored as its statements, #1958: that module's.)
    !(await recordsOf()).bySpec.has(row.specHash);
  // A root that is a module's anonymous export: the name it is exported as, by the atom.
  const exportedAs = new Map<string, string>();

  /**
   * A function's own module (#1651): the module atom with a record that it links to and that binds
   * the function's own name. Its definition is read from there, in the module's context.
   */
  const homeOf = async (
    impl: { row: DucImplementationRow; graph: DucGraph },
    own: string,
  ): Promise<{ row: DucImplementationRow; graph: DucGraph } | undefined> => {
    for (const spec of new Set(referencesOf(impl.graph).linked.values())) {
      const m = fixed.get(spec) ?? chosen(await implementationsOf(registry, spec));
      if (m === undefined || !(declaredNamesOf(m.graph) ?? []).includes(own)) continue;
      if ((await recordOf(m.row)) !== undefined) return m;
    }
    return undefined;
  };
  // Each atom's module facts: a module atom's own module, a definition's binding.
  const moduleOf = new Map<string, NonNullable<ClosureAtom["module"]>>();
  const bindingOf = new Map<string, NonNullable<ClosureAtom["binding"]>>();
  // The contracts' signatures of the roots a split module's statement binds, by name (#1667).
  const rootSignatures: Record<string, EmitSignature> = {};
  // Their declarations records, by the same names (DEC-CONTRACT-DECLARATIONS-001).
  const rootDeclarations: Record<string, DeclarationsRecord> = {};
  // A module's names an atom defined outside it reads (#1832), by the atom.
  const readsOf = new Map<string, Record<string, NonNullable<ClosureAtom["reads"]>[string]>>();
  // A module of its own's free names its source does not declare: its host's globals (#2128).
  const globalsOf = new Map<string, string[]>();
  const readFrom = (key: string, symbol: string, r: NonNullable<ClosureAtom["reads"]>[string]) =>
    readsOf.set(key, { ...(readsOf.get(key) ?? {}), [symbol]: r });

  const name = (key: string, n: string): void => {
    const had = named.get(key);
    if (had !== undefined && had !== n)
      throw new Error(
        `the contract ${short(key.split(":")[0] as string)} is referenced as both ${had} and ${n}`,
      );
    for (const [s, other] of named)
      if (other === n && s !== key)
        throw new Error(`two contracts of the closure are referenced as ${n}`);
    named.set(key, n);
  };

  /**
   * A function root's module by the root catalog (`GraphRootRef.module`), when it is stored whole,
   * declares the function, and sets members on it where it runs (#2396): the function's value is
   * its module's, though its own graph does not link to the module.
   */
  const catalogHome = async (
    own: string,
    module: string | undefined,
  ): Promise<{ row: DucImplementationRow; graph: DucGraph } | undefined> => {
    const target = module === undefined ? undefined : (await recordsOf()).byId.get(module);
    if (target === undefined) return undefined;
    const m = (await implementationsOf(registry, target.specHash)).find(
      (i) => i.row.graphIdentity === target.identity,
    );
    if (m === undefined || !(declaredNamesOf(m.graph) ?? []).includes(own)) return undefined;
    return setsMembersOf(m.graph, own) ? m : undefined;
  };

  /** A function atom read from its own module: its module visited, its binding recorded. */
  const fromHome = async (
    impl: {
      row: DucImplementationRow;
      graph: DucGraph;
    },
    /** The module the root catalog names it the definition in, for a root. */
    module?: string,
  ): Promise<boolean> => {
    // A definition lifted as statements (a class) declares exactly its own name and has no record.
    const declares = declaredNamesOf(impl.graph);
    if (
      declares !== undefined &&
      (declares.length !== 1 || (await recordOf(impl.row)) !== undefined)
    )
      return false;
    const own = declares?.[0] ?? (await rootName(impl.row));
    const home = (await homeOf(impl, own)) ?? (await catalogHome(own, module));
    if (home === undefined) return false;
    name(keyOf(home.row), moduleName(home.row));
    bindingOf.set(keyOf(impl.row), { module: moduleName(home.row), name: own });
    await visit(home.row, home.graph);
    return true;
  };

  /**
   * An ES module's module atom, by its record's id (#1882): named and visited, or a hole for the
   * atom that needs it.
   */
  const esmAtom = async (
    id: string,
    self: GraphRootRef,
    symbol: string,
    /**
     * What the import reads of a CommonJS module (#2128): the keys a named import reads, or all
     * of its exports (a default or namespace import, `export *`).
     */
    read: true | ReadonlySet<string> = true,
  ) => {
    // A module stored as its statements (#1958): what an import reads of it is kept.
    const split = (await recordsOf()).split.get(id);
    if (split !== undefined) {
      const n = await enterSplit(id, self, isEsm(split.facts) ? false : read);
      return n === undefined ? undefined : { name: n, facts: split.facts };
    }
    const target = (await recordsOf()).byId.get(id);
    const impl =
      target === undefined
        ? undefined
        : (await implementationsOf(registry, target.specHash)).find(
            (i) => i.row.graphIdentity === target.identity,
          );
    if (target === undefined || impl === undefined) {
      holes.push({
        atom: self,
        symbol,
        kind: target === undefined ? "unlinked" : "unimplemented",
        ...(target !== undefined ? { spec: target.specHash } : {}),
      });
      return undefined;
    }
    name(keyOf(impl.row), moduleName(impl.row));
    await visit(impl.row, impl.graph);
    return { name: moduleName(impl.row), facts: target.facts };
  };
  /**
   * The import of `symbol` by the ES module stored as its statements one of whose statements has
   * the contract `spec`, when it imports the name and declares none. (A module stored whole is read
   * as before: its name links to the function its import gives.)
   */
  const importThrough = async (
    spec: string,
    symbol: string,
  ): Promise<{ module: string; name: string } | undefined> => {
    const r = await recordsOf();
    const facts: ModuleFacts[] = [];
    for (const p of r.bySpec.get(spec) ?? []) {
      const m = r.split.get(p.id);
      if (m !== undefined && !m.statements.some((x) => x.declares.includes(symbol)))
        facts.push(m.facts);
    }
    const found = facts.flatMap((f) =>
      isEsm(f) ? (f.imports ?? []).filter((i) => i.local === symbol) : [],
    );
    const [one, ...rest] = found;
    return one !== undefined && rest.every((x) => x.module === one.module && x.name === one.name)
      ? { module: one.module, name: one.name }
      : undefined;
  };
  /**
   * Whether running an ES module may do something: a statement with an effect in it or in a module
   * it requests, or a module stored whole (whose effect is not known). A function root's module is
   * run before the root only then (#2128); otherwise the function alone is the same program.
   */
  /**
   * Whether a function reads a name its ES module imports (uuid's `validate` reading `REGEX`): the
   * name is its module's record's, read only through the module, so the module is entered though
   * nothing in it, or in what it requests, does anything (#1667).
   */
  const readsImport = (facts: ModuleFacts | undefined, graph: DucGraph): boolean => {
    if (facts === undefined || !isEsm(facts) || (facts.imports?.length ?? 0) === 0) return false;
    const free = referencesOf(graph).unlinked;
    return (facts.imports ?? []).some((i) => free.includes(i.local));
  };
  const requestsEffect = async (id: string, seen = new Set<string>()): Promise<boolean> => {
    if (seen.has(id)) return false;
    seen.add(id);
    const r = await recordsOf();
    const split = r.split.get(id);
    if (split === undefined) return r.byId.has(id);
    if (split.statements.some((x) => x.effect === "some")) return true;
    for (const next of esmRequests(split.facts)) if (await requestsEffect(next, seen)) return true;
    return false;
  };
  /**
   * Whether running any of the modules a statement of module `id` requires (by specifier) may do
   * something: a statement of one with an effect, or one it runs in turn; a module stored whole,
   * or not in the closure's records, is not known not to. A Node built-in runs nothing of the
   * program's.
   */
  const runsEffect = async (
    id: string,
    specs: readonly string[],
    seen = new Set<string>(),
  ): Promise<boolean> => {
    if (specs.length === 0) return false;
    const r = await recordsOf();
    const facts = r.split.get(id)?.facts ?? r.byId.get(id)?.facts;
    for (const spec of specs) {
      const target = facts?.requires[spec];
      if (target === undefined) {
        if (isBuiltin(spec)) continue;
        return true;
      }
      if (seen.has(target)) continue;
      seen.add(target);
      const split = r.split.get(target);
      if (split === undefined) return true;
      for (const st of split.statements) {
        if (await runsEffect(target, st.runs, seen)) return true;
        if (st.effect !== "some") continue;
        // A directive (`"use strict"`): kept with its module, it does nothing as it runs.
        const impl = (await implementationsOf(registry, st.specHash)).find(
          (x) => x.row.graphIdentity === st.identity,
        );
        const onlyLiterals =
          impl?.graph.nodes.every(
            (n) =>
              n.kind === "literal-source" ||
              (n.kind === "op" && n.inputs.length === 0 && n.label?.startsWith("declares:")),
          ) === true;
        // A write to its own exports alone (#2348): seen only by a reader of them, who keeps it.
        if (!onlyLiterals && !(impl !== undefined && writesOnlyOwnExports(impl.graph))) return true;
      }
    }
    return false;
  };
  /** A module's record by its id, stored whole or as its statements. */
  const factsOf = async (id: string): Promise<ModuleFacts | undefined> => {
    const r = await recordsOf();
    return r.byId.get(id)?.facts ?? r.split.get(id)?.facts;
  };
  /**
   * The names an ES module exports (#1882): its own and its re-exports', and those of the modules
   * it `export *`s, but `default` and a name two of those export differently (ECMAScript's
   * ambiguous star export, which a namespace leaves out).
   */
  const esmNames = async (id: string, seen = new Set<string>()): Promise<string[]> => {
    const facts = await factsOf(id);
    if (facts === undefined || seen.has(id)) return [];
    seen.add(id);
    const own = Object.keys(facts.exports ?? {});
    const starred = new Map<string, string[]>();
    for (const star of facts.exportStar ?? [])
      for (const n of await esmNames(star, new Set(seen)))
        if (n !== "default" && !own.includes(n)) starred.set(n, [...(starred.get(n) ?? []), star]);
    const out = [...own];
    for (const [n, from] of starred) if ((await starSource(n, from)) !== null) out.push(n);
    return out;
  };
  /** Which of the `export *` modules a name comes from: null when two give different bindings. */
  const starSource = async (n: string, from: readonly string[]): Promise<string | null> => {
    const origins = new Set<string>();
    for (const m of from) origins.add(await origin(m, n, new Set()));
    return origins.size === 1 ? (from[0] as string) : null;
  };
  /** The binding a module's export of a name is, as `<module id>#<local>`, for ambiguity. */
  const origin = async (id: string, n: string, seen: Set<string>): Promise<string> => {
    const facts = await factsOf(id);
    const key = `${id}#${n}`;
    if (facts === undefined || seen.has(key) || !isEsm(facts)) return key;
    seen.add(key);
    const own = ownExport(facts.exports, n);
    if (typeof own === "string") return `${id}#${own}`;
    if (own !== undefined) return origin(own.module, own.name, seen);
    for (const star of facts.exportStar ?? [])
      if ((await esmNames(star)).includes(n)) return origin(star, n, seen);
    return key;
  };
  /**
   * What reading an ES module's export reads (#1882): its own binding, a re-export's, a namespace,
   * or a CommonJS module's `module.exports`. A name it does not export, or exports ambiguously, is
   * refused.
   */
  const readOf = async (
    id: string,
    n: string,
    self: GraphRootRef,
    seen = new Set<string>(),
  ): Promise<ModuleRead | undefined> => {
    // A Node built-in (`import { randomFillSync } from "crypto"`, #2128): the host's module object,
    // or a member of it, as a `require` of it gives. Its namespace is not the module object.
    if (isBuiltin(id)) {
      if (n === "*") {
        holes.push({ atom: self, symbol: `import * from ${JSON.stringify(id)}`, kind: "unlinked" });
        return undefined;
      }
      return { host: { module: id.startsWith("node:") ? id : `node:${id}`, name: n } };
    }
    // Entered, it runs; what is read of it is kept where a statement reads the import (keepRead).
    const at = await esmAtom(id, self, `import ${n} from ${JSON.stringify(id)}`, new Set());
    if (at === undefined) return undefined;
    const { facts } = at;
    if (!isEsm(facts))
      return { exports: { module: at.name, ...(n !== "default" && n !== "*" ? { name: n } : {}) } };
    const key = `${id}#${n}`;
    if (seen.has(key)) throw new Error(`the module ${id} re-exports ${n} in a cycle`);
    seen.add(key);
    if (n === "*") {
      const namespace: Record<string, ModuleRead> = {};
      for (const e of await esmNames(id)) {
        const r = await readOf(id, e, self, new Set(seen));
        if (r === undefined) return undefined;
        namespace[e] = r;
      }
      return { namespace };
    }
    const own = ownExport(facts.exports, n);
    if (typeof own === "string") return { binding: { module: at.name, name: own } };
    if (own !== undefined) return readOf(own.module, own.name, self, seen);
    const from: string[] = [];
    if (n !== "default")
      for (const star of facts.exportStar ?? [])
        if ((await esmNames(star)).includes(n)) from.push(star);
    if (from.length === 0) throw new Error(`the module ${id} does not export ${n}`);
    const star = await starSource(n, from);
    if (star === null)
      throw new Error(`the module ${id} exports ${n} from two modules (an ambiguous export *)`);
    return readOf(star, n, self, seen);
  };
  /**
   * An ES module's module facts for emit (#1882): the modules it requests, in its order; what each
   * of its imports reads; and, for a root, what each name it exports reads.
   */
  const esmOf = async (
    facts: ModuleFacts,
    self: GraphRootRef,
    root: boolean,
  ): Promise<
    Pick<NonNullable<ClosureAtom["module"]>, "requests" | "imports" | "exports" | "esm">
  > => {
    if (!isEsm(facts) && facts.imports === undefined) return {};
    const requests: string[] = [];
    for (const id of requestOrder(facts)) {
      // A Node built-in runs nothing of the program's: its import line is the host reads'.
      if (isBuiltin(id)) continue;
      // Requested, it runs; what is read of it is each import's.
      const at = await esmAtom(id, self, `import ${JSON.stringify(id)}`, new Set());
      if (at !== undefined && !requests.includes(at.name)) requests.push(at.name);
    }
    const imports: { local: string; read: ModuleRead }[] = [];
    for (const i of facts.imports ?? []) {
      const read = await readOf(i.module, i.name, self);
      if (read !== undefined) imports.push({ local: i.local, read });
    }
    // The record, by atom names, for a backend that links modules itself.
    const atomOf = async (id: string, _n: string): Promise<string | undefined> =>
      (await esmAtom(id, self, `import ${JSON.stringify(id)}`, new Set()))?.name;
    const esmImports: Record<string, { module: string; name: string }> = {};
    for (const i of facts.imports ?? []) {
      // A Node built-in is no atom: a backend that links modules itself refuses its name.
      if (isBuiltin(i.module)) continue;
      const m = await atomOf(i.module, i.name);
      if (m !== undefined) esmImports[i.local] = { module: m, name: i.name };
    }
    const esmExports: Record<string, { local: string } | { module: string; name: string }> = {};
    for (const [n, e] of Object.entries(facts.exports ?? {})) {
      if (typeof e === "string") esmExports[n] = { local: e };
      else {
        const m = await atomOf(e.module, e.name);
        if (m !== undefined) esmExports[n] = { module: m, name: e.name };
      }
    }
    const stars: string[] = [];
    for (const id of facts.exportStar ?? []) {
      const m = await atomOf(id, "*");
      if (m !== undefined) stars.push(m);
    }
    let exported: Record<string, ModuleRead> | undefined;
    if (root && isEsm(facts)) {
      exported = {};
      for (const n of await esmNames(facts.id)) {
        const read = await readOf(facts.id, n, self);
        if (read !== undefined) exported[n] = read;
      }
    }
    return {
      ...(requests.length > 0 ? { requests } : {}),
      ...(imports.length > 0 ? { imports } : {}),
      ...(exported !== undefined ? { exports: exported } : {}),
      esm: { imports: esmImports, exports: esmExports, stars },
    };
  };

  /**
   * Each `require` a module's graph makes, to the closure's module its record names (#1651), into
   * `requires`; a hole for one it does not name.
   */
  const requiresOf = async (
    graph: DucGraph,
    record: ModuleFacts,
    self: GraphRootRef,
    requires: Record<string, string>,
    /** The module stored as its statements whose statement `graph` is (#2128). */
    within?: string,
  ): Promise<void> => {
    for (const s of requireSpecifiers(graph)) {
      if (s === null) {
        holes.push({ atom: self, symbol: "require(<computed>)", kind: "unlinked" });
        continue;
      }
      const id = record.requires[s];
      // A module stored as its statements (#1958): run, and of its exports what is read (#2128).
      if (id !== undefined && (await recordsOf()).split.has(id)) {
        const read = within === undefined ? true : await requireRead(within, graph, s, id);
        const n = await enterSplit(id, self, read);
        if (n !== undefined) requires[s] = n;
        continue;
      }
      if (Object.hasOwn(requires, s)) continue;
      // A Node built-in module (`require("crypto")`): the host's, not an atom (#1659). The
      // closure names it `node:<name>`, for a backend to give or refuse.
      if (id === undefined && isBuiltin(s)) {
        requires[s] = s.startsWith("node:") ? s : `node:${s}`;
        continue;
      }
      const target = id === undefined ? undefined : (await recordsOf()).byId.get(id);
      if (target === undefined) {
        holes.push({ atom: self, symbol: `require(${JSON.stringify(s)})`, kind: "unlinked" });
        continue;
      }
      const impl = (await implementationsOf(registry, target.specHash)).find(
        (i) => i.row.graphIdentity === target.identity,
      );
      if (impl === undefined) {
        holes.push({
          atom: self,
          symbol: `require(${JSON.stringify(s)})`,
          kind: "unimplemented",
          spec: target.specHash,
        });
        continue;
      }
      name(keyOf(impl.row), moduleName(impl.row));
      requires[s] = moduleName(impl.row);
      // The module the record names, of those its atom is (#2128: core-js ships the same
      // `_export.js` at `library/modules/` and `modules/library/`, one atom, and only the first
      // resolves its requires): its record is that module's.
      if (!reachedAs.has(keyOf(impl.row))) reachedAs.set(keyOf(impl.row), id as string);
      await visit(impl.row, impl.graph);
    }
  };

  /**
   * Modules stored as their statements (#1958), as the closure has them: each one's name, the
   * statements it keeps (each with its graph), its `require`s, and whether its exports are read.
   * A module the closure reaches runs, so it keeps every statement with an effect; of the others,
   * those that bind a name something kept reads, and a write to an object it keeps (to
   * `module.exports` when its exports are read). What a statement it keeps reads is kept too.
   */
  /**
   * A module's binding of a `require` of a module stored as its statements (#2128), by
   * `<module>\0<name>`: the module it requires. Each statement the module keeps that reads the
   * name says which of its exports are read.
   */
  const requireBindings = new Map<string, string>();
  /**
   * What a statement of `within` reads of the module `target` its `require(specifier)` runs: the
   * keys every use reads (#2128), or `true` when any use is not a member read by a constant key.
   */
  const requireRead = async (
    within: string,
    graph: DucGraph,
    specifier: string,
    target: string,
  ): Promise<true | Set<string>> => {
    const mod = (await recordsOf()).split.get(within) as SplitModule;
    const isStar = await importStarIn(within, mod);
    const use = requireUse(graph, specifier, (symbol) => isStar && symbol === "__importStar");
    if (use === "all") return true;
    if ("keys" in use) return use.keys;
    // One statement binds it, and none writes it.
    if (
      mod.statements.filter((x) => x.declares.includes(use.binding)).length !== 1 ||
      mod.statements.some((x) => x.writes.includes(use.binding))
    )
      return true;
    requireBindings.set(`${within}\0${use.binding}`, target);
    if (use.star === true) starBindings.add(`${within}\0${use.binding}`);
    const keys = new Set<string>();
    for (const { graph: g } of splits.get(within)?.kept.values() ?? []) {
      if (!diamondsOf(g).some((d) => d.symbol === use.binding)) continue;
      const k = memberKeysOfName(g, use.binding);
      if (k === undefined) return true;
      for (const x of k) keys.add(x);
    }
    if (use.star !== true) return keys;
    const star = starKeys(keys);
    return star === "all" ? true : star.keys;
  };
  /** The bindings of `requireBindings` made by `__importStar` (DEC-EMIT-IMPORT-STAR-001). */
  const starBindings = new Set<string>();
  /** What a graph reads of the module a binding requires: its member keys, or all of it. */
  const bindingRead = (key: string, g: DucGraph, symbol: string): true | Set<string> => {
    const keys = memberKeysOfName(g, symbol);
    if (keys === undefined) return true;
    if (!starBindings.has(key)) return keys;
    const star = starKeys(keys);
    return star === "all" ? true : star.keys;
  };
  /**
   * Whether `symbol` in module `within` is TypeScript's `__importStar`, with the two helpers it
   * calls (DEC-EMIT-IMPORT-STAR-001): each the one statement that binds its name, none written,
   * known by its graph (duc's `typeScriptHelperOf`), as the shave knows them
   * (DEC-SHAVE-TYPESCRIPT-HELPERS-001). Cached.
   */
  const importStarCache = new Map<string, boolean>();
  const importStarIn = async (within: string, mod: SplitModule): Promise<boolean> => {
    const cached = importStarCache.get(within);
    if (cached !== undefined) return cached;
    const helper = async (name: string): Promise<boolean> => {
      const binders = mod.statements.filter((x) => x.declares.includes(name));
      const st = binders.length === 1 ? binders[0] : undefined;
      if (st === undefined || st.declares.length !== 1) return false;
      if (mod.statements.some((x) => x.writes.includes(name))) return false;
      const impl = (await implementationsOf(registry, st.specHash)).find(
        (x) => x.row.graphIdentity === st.identity,
      );
      return impl !== undefined && typeScriptHelperOf(impl.graph, [name], within)?.name === name;
    };
    let known = true;
    for (const name of ["__importStar", "__createBinding", "__setModuleDefault"])
      if (!(await helper(name))) {
        known = false;
        break;
      }
    importStarCache.set(within, known);
    return known;
  };
  /** The keys a statement writes to its module's exports, by its graph (#2128); cached. */
  const exportKeysCache = new Map<string, Set<string> | undefined>();
  const exportKeysOf = async (id: string, i: number): Promise<Set<string> | undefined> => {
    const key = `${id}\0${i}`;
    if (exportKeysCache.has(key)) return exportKeysCache.get(key);
    const st = ((await recordsOf()).split.get(id) as SplitModule).statements[i];
    const impl =
      st === undefined
        ? undefined
        : (await implementationsOf(registry, st.specHash)).find(
            (x) => x.row.graphIdentity === st.identity,
          );
    const keys = impl === undefined ? undefined : exportKeysWritten(impl.graph);
    exportKeysCache.set(key, keys);
    return keys;
  };
  const splits = new Map<
    string,
    {
      name: string;
      self: GraphRootRef;
      kept: Map<number, { row: DucImplementationRow; graph: DucGraph }>;
      requires: Record<string, string>;
      /** All of its exports may be read (a `require` of it used whole, an ES import, a root). */
      exportsRead: boolean;
      /**
       * The keys its exports are read by, where every read is a member read with a constant key
       * (#2128): a write to its exports is kept when it writes one of them, or writes it is not
       * known what.
       */
      exportKeys: Set<string>;
      /** Its statements kept sliced to `exportKeys` (`module.exports = { … }`, #2128). */
      sliced: Set<number>;
      /** Keys of its own exports its kept statements read (`exports.default`). */
      ownKeys: Set<string>;
      /** The free names its kept statements read that none of its statements declares. */
      globals: Set<string>;
      esm?: Awaited<ReturnType<typeof esmOf>>;
      /** A root that is its anonymous export (`module.exports = function …`): its name. */
      exported?: string;
      /** Statements kept before its ES record was read, whose imports are kept once it is. */
      pending?: Set<number>;
    }
  >();
  /** A module stored as its statements, by its atom's name. */
  const splitByName = new Map<string, string>();
  /**
   * What an import reads of a module stored as its statements, kept (#2128): the statement that
   * binds an ES module's export, through an import it re-exports; a namespace's every export. A
   * CommonJS module's exports, and a host's, are kept where they are entered.
   */
  const keepRead = async (
    read: ModuleRead,
    from: GraphRootRef,
    /** For a CommonJS module's `module.exports` (a default import): the keys its uses read. */
    keys: true | ReadonlySet<string> = true,
  ): Promise<void> => {
    if ("namespace" in read) {
      for (const r of Object.values(read.namespace)) await keepRead(r, from);
      return;
    }
    if ("exports" in read) {
      const id = splitByName.get(read.exports.module);
      if (id !== undefined)
        await enterSplit(
          id,
          from,
          read.exports.name !== undefined ? new Set([read.exports.name]) : keys,
        );
      return;
    }
    if (!("binding" in read)) return;
    const id = splitByName.get(read.binding.module);
    if (id === undefined) return;
    if (await keepName(id, read.binding.name, from)) return;
    const via = splits.get(id)?.esm?.imports?.find((x) => x.local === read.binding.name);
    if (via !== undefined) await keepRead(via.read, from);
  };
  /** The imports an ES module's kept statement reads: what each reads of its module, kept. */
  const keepImports = async (id: string, i: number, from: GraphRootRef): Promise<void> => {
    const state = splits.get(id);
    const kept = state?.kept.get(i);
    if (state === undefined || kept === undefined) return;
    if (state.esm === undefined) {
      state.pending ??= new Set();
      state.pending.add(i);
      return;
    }
    const imports = state.esm.imports ?? [];
    if (imports.length === 0) return;
    const reads = new Set(diamondsOf(kept.graph).map((d) => d.symbol));
    const facts = (await recordsOf()).split.get(id)?.facts;
    for (const x of imports)
      if (reads.has(x.local))
        await keepRead(x.read, from, await importKeys(facts, x.local, kept.graph));
  };
  /**
   * The keys a default import of a CommonJS module is read by, in a graph (#2128): its uses' constant
   * member keys, or all of it. A named import reads its name; a namespace, all of it.
   */
  const importKeys = async (
    facts: ModuleFacts | undefined,
    local: string,
    graph: DucGraph,
  ): Promise<true | ReadonlySet<string>> => {
    const imp = facts?.imports?.find((i) => i.local === local);
    if (imp?.name !== "default") return true;
    const methods = new Set<string>();
    const keys = memberKeysOfName(graph, local, true, methods);
    if (keys === undefined) return true;
    // A method call passes the object as `this`: only where the function each key gives never
    // reads `this` is that nothing (#2128).
    for (const k of methods) if (!(await methodSafe(imp.module, k))) return true;
    return keys;
  };
  /**
   * Whether what module `id`'s exports give under `key` (the whole exports, with none) is a
   * function that never reads `this`: a function expression or declaration whose own graph has no
   * `this` and no `eval`, found through `require` and the module's own names. Anything else is not
   * shown.
   */
  const methodSafe = async (id: string, key: string | undefined, depth = 0): Promise<boolean> => {
    if (depth > 8) return false;
    const r = await recordsOf();
    const split = r.split.get(id);
    const whole = r.byId.get(id);
    const facts = split?.facts ?? whole?.facts;
    if (facts === undefined) return false;
    const graphs: DucGraph[] = [];
    for (const st of split?.statements ?? (whole !== undefined ? [whole] : [])) {
      const impl = (await implementationsOf(registry, st.specHash)).find(
        (x) => x.row.graphIdentity === st.identity,
      );
      if (impl === undefined) return false;
      graphs.push(impl.graph);
    }
    const noThis = (g: DucGraph): boolean =>
      !g.nodes.some(
        (n) => n.label === "this" || (n.kind === "diamond-source" && n.diamond?.symbol === "eval"),
      );
    const valueSafe = async (g: DucGraph, v: string): Promise<boolean> => {
      const p = g.nodes.find((n) => (n.outputs as readonly string[]).includes(v));
      if (p === undefined) return false;
      if (p.closure !== undefined) return noThis(p.closure);
      if (p.kind === "op" && p.label?.startsWith("CallExpression") === true) {
        const callee = g.nodes.find((n) =>
          (n.outputs as readonly string[]).includes(p.inputs[0] as string),
        );
        const arg = g.nodes.find((n) =>
          (n.outputs as readonly string[]).includes(p.inputs[1] as string),
        );
        if (callee?.diamond?.symbol !== "require" || arg?.kind !== "literal-source") return false;
        let spec: unknown;
        try {
          spec = JSON.parse(arg.label ?? "");
        } catch {
          return false;
        }
        const target = typeof spec === "string" ? facts.requires[spec] : undefined;
        return target !== undefined && methodSafe(target, undefined, depth + 1);
      }
      if (p.kind === "diamond-source" && split !== undefined) {
        const decl = split.statements.findIndex(
          (x) => x.kind === "function" && x.declares.includes(p.diamond?.symbol ?? ""),
        );
        if (decl >= 0) return noThis(graphs[decl] as DucGraph);
        // A statement binding the name alone (`const a = require("./a")`, `const f = (x) => …`,
        // #2128): the value it binds.
        const bound = split.statements.findIndex(
          (x) => x.declares.length === 1 && x.declares[0] === p.diamond?.symbol,
        );
        const bg = graphs[bound];
        const declared = bg?.nodes.find((n) => n.outputs.includes(bg.obs[0] as never));
        if (bg === undefined || declared === undefined || declared.inputs.length !== 1)
          return false;
        return valueSafe(bg, declared.inputs[0] as string);
      }
      // `_isEmail.default`, where `var _isEmail = _interopRequireDefault(require("./lib/isEmail"))`
      // (#2128): Babel's interop helper (known by its graph) gives the required module's exports,
      // or an object whose `default` is them; the function under the key in that module.
      const member = /^\.([\w$]+)$/.exec(p.label ?? "");
      if (p.kind === "op" && member !== null && split !== undefined) {
        const of = g.nodes.find((n) =>
          (n.outputs as readonly string[]).includes(p.inputs[0] as string),
        );
        const name = of?.kind === "diamond-source" ? of.diamond?.symbol : undefined;
        // The module's own `exports.k` (`module.exports = exports.default`): what it set under k.
        if (name === "exports" && of?.diamond?.spec === undefined)
          return methodSafe(id, member[1], depth + 1);
        const at = split.statements.findIndex(
          (x) => x.declares.length === 1 && x.declares[0] === name,
        );
        const sg = graphs[at];
        if (name === undefined || sg === undefined) return false;
        const declared = sg.nodes.find((n) => n.outputs.includes(sg.obs[0] as never));
        const call = sg.nodes.find((n) =>
          (n.outputs as readonly string[]).includes(declared?.inputs[0] as string),
        );
        if (call?.kind !== "op" || call.label?.startsWith("CallExpression") !== true) return false;
        const node = (v: unknown) =>
          sg.nodes.find((n) => (n.outputs as readonly string[]).includes(v as string));
        const helper = node(call.inputs[0]);
        const required = node(call.inputs[1]);
        const h = split.statements.findIndex(
          (x) => x.kind === "function" && x.declares.includes(helper?.diamond?.symbol ?? ""),
        );
        const helperIdentity = split.statements[h]?.identity;
        if (helperIdentity === undefined || knownHelper(helperIdentity)?.interop !== true)
          return false;
        if (required?.kind !== "op" || required.label?.startsWith("CallExpression") !== true)
          return false;
        const req = node(required.inputs[0]);
        const arg = node(required.inputs[1]);
        if (req?.diamond?.symbol !== "require" || arg?.kind !== "literal-source") return false;
        let spec: unknown;
        try {
          spec = JSON.parse(arg.label ?? "");
        } catch {
          return false;
        }
        const target = typeof spec === "string" ? facts.requires[spec] : undefined;
        // The key in the module's exports, and, where it may be the exports themselves (a
        // module that is no ES module: `{ default: e }`), every function the exports may be.
        return (
          target !== undefined &&
          (await methodSafe(target, member[1], depth + 1)) &&
          (member[1] !== "default" || (await methodSafe(target, undefined, depth + 1)))
        );
      }
      return false;
    };
    let found = false;
    for (const g of graphs) {
      const producer = (v: string) =>
        g.nodes.find((n) => (n.outputs as readonly string[]).includes(v));
      for (const n of g.nodes) {
        if (n.kind !== "op" || n.label !== ".exports=") continue;
        if (producer(n.inputs[0] as string)?.diamond?.symbol !== "module") continue;
        const value = n.inputs[1] as string;
        if (key === undefined) {
          found = true;
          if (!(await valueSafe(g, value))) return false;
          continue;
        }
        const obj = producer(value);
        if (obj?.kind !== "op" || obj.label?.startsWith("object:") !== true) continue;
        const entries = JSON.parse(obj.label.slice("object:".length)) as unknown[];
        const at = entries.indexOf(key);
        if (at < 0) continue;
        found = true;
        if (!(await valueSafe(g, obj.inputs[at] as string))) return false;
      }
      // `exports.key = f` (#2128: Babel's `exports.default = isEmail`).
      if (key !== undefined)
        for (const n of g.nodes) {
          if (n.kind !== "op" || n.label !== `.${key}=`) continue;
          if (producer(n.inputs[0] as string)?.diamond?.symbol !== "exports") continue;
          found = true;
          if (!(await valueSafe(g, n.inputs[1] as string))) return false;
        }
    }
    // The binding its exports are (`exportsAlias`): the key's entry in that object.
    if (key !== undefined && split?.exportsAlias !== undefined) {
      const at = split.statements.findIndex(
        (x) => x.declares.length === 1 && x.declares[0] === split.exportsAlias,
      );
      const g = graphs[at];
      const declared = g?.nodes.find((n) => n.outputs.includes(g.obs[0] as never));
      const obj = g?.nodes.find((n) =>
        (n.outputs as readonly string[]).includes(declared?.inputs[0] as string),
      );
      if (g !== undefined && obj?.label?.startsWith("object:") === true) {
        const entries = JSON.parse(obj.label.slice("object:".length)) as unknown[];
        const i = entries.indexOf(key);
        if (i >= 0) {
          found = true;
          if (!(await valueSafe(g, obj.inputs[i] as string))) return false;
        }
      }
    }
    return found;
  };
  const enterSplit = async (
    id: string,
    from: GraphRootRef,
    read: boolean | ReadonlySet<string>,
  ): Promise<string | undefined> => {
    const exportsRead = read === true;
    const keys = typeof read === "boolean" ? [] : [...read];
    const mod = (await recordsOf()).split.get(id) as SplitModule;
    let state = splits.get(id);
    if (state === undefined) {
      const n = `module_${mod.moduleRoot.slice(0, 12)}`;
      name(`split:${id}`, n);
      state = {
        name: n,
        self: { specHash: mod.statements[0]?.specHash ?? "", graphRoot: mod.moduleRoot },
        kept: new Map(),
        requires: {},
        exportsRead,
        exportKeys: new Set(keys),
        sliced: new Set(),
        ownKeys: new Set(),
        globals: new Set(),
      };
      splits.set(id, state);
      splitByName.set(n, id);
      state.esm = await esmOf(mod.facts, state.self, false);
      // Statements kept while its record was read (an import cycle): their imports now.
      for (const i of state.pending ?? []) await keepImports(id, i, from);
      state.pending?.clear();
      // A statement with an effect, or one that runs a module that may do something (`var a =
      // require("./b")` where b does): kept, since the module runs.
      for (const [i, st] of mod.statements.entries())
        if (st.effect === "some" || (await runsEffect(id, st.runs)))
          await keepStatement(id, i, from);
      // An ES module's exports are kept as they are read (#2128): an import of one keeps the
      // statement that binds it, so a package's entry of `export * from` keeps what is imported.
    } else {
      const wider =
        (exportsRead && !state.exportsRead) || keys.some((k) => !state?.exportKeys.has(k));
      if (exportsRead && !state.exportsRead) state.exportsRead = true;
      for (const k of keys) state.exportKeys.add(k);
      // A statement kept sliced to fewer keys is kept again, for what is read now.
      if (wider)
        for (const i of [...state.sliced]) {
          state.kept.delete(i);
          await keepStatement(id, i, from);
        }
    }
    await keepWrites(id, from);
    return state.name;
  };
  /** The statements of a module stored as its statements that bind a name: kept. */
  const keepName = async (id: string, n: string, from: GraphRootRef): Promise<boolean> => {
    const mod = (await recordsOf()).split.get(id) as SplitModule;
    let found = false;
    for (const [i, st] of mod.statements.entries())
      if (st.declares.includes(n)) {
        found = true;
        await keepStatement(id, i, from);
      }
    return found;
  };
  /** Its writes to what it keeps (`writes`), each kept once what it writes is. */
  const keepWrites = async (id: string, from: GraphRootRef): Promise<void> => {
    const mod = (await recordsOf()).split.get(id) as SplitModule;
    const state = splits.get(id);
    if (state === undefined) return;
    for (const [i, st] of mod.statements.entries()) {
      if (state.kept.has(i) || st.writes.length === 0) continue;
      let kept = false;
      for (const w of st.writes) {
        if (w !== "module.exports")
          kept ||= mod.statements.some((d, j) => state.kept.has(j) && d.declares.includes(w));
        else if (state.exportsRead) kept = true;
        else if (state.exportKeys.size > 0 || state.ownKeys.size > 0) {
          const written = await exportKeysOf(id, i);
          kept ||=
            (written === undefined && state.exportKeys.size > 0) ||
            [...(written ?? [])].some((k) => state.exportKeys.has(k) || state.ownKeys.has(k));
        }
      }
      if (kept) await keepStatement(id, i, from);
    }
  };
  const keepStatement = async (id: string, i: number, from: GraphRootRef): Promise<void> => {
    const mod = (await recordsOf()).split.get(id) as SplitModule;
    const state = splits.get(id);
    const st = mod.statements[i];
    if (state === undefined || st === undefined || state.kept.has(i)) return;
    let impl = (await implementationsOf(registry, st.specHash)).find(
      (x) => x.row.graphIdentity === st.identity,
    );
    if (impl === undefined) {
      holes.push({ atom: from, symbol: mod.facts.id, kind: "unimplemented", spec: st.specHash });
      return;
    }
    // `module.exports = { … }` while its exports are read by keys alone: only those properties
    // (#2128), until more are read.
    // Its exports' binding (`var validator = { … }`, the shave's `exportsAlias`), with no effect:
    // the object with only the keys read off the exports, and `default`, which the trailer reads.
    const alias =
      !state.exportsRead &&
      mod.exportsAlias !== undefined &&
      st.effect === "none" &&
      st.declares.length === 1 &&
      st.declares[0] === mod.exportsAlias;
    const sliced = state.exportsRead
      ? undefined
      : alias
        ? sliceDeclaredObject(impl.graph, state.exportKeys)
        : (sliceExportObject(impl.graph, state.exportKeys) ??
          sliceExportWrites(impl.graph, new Set([...state.exportKeys, ...state.ownKeys])));
    if (sliced !== undefined) {
      state.sliced.add(i);
      impl = { row: impl.row, graph: sameFormatAs(sliced, impl.graph) };
    } else state.sliced.delete(i);
    refuseSloppy(impl.row);
    state.kept.set(i, impl);
    const self = { specHash: impl.row.specHash, graphRoot: impl.row.graphRoot };
    const graphReads = new Set(diamondsOf(impl.graph).map((d) => d.symbol));
    // Its reads: the module's names, each kept where it is bound. A name it reads is the module's
    // binding where it runs, whatever its link names (a function statement is stored as its root's
    // graph, whose `cloneArrayBuffer` links to the function the module's `require` gives): a linked
    // name no statement of the module binds is refused.
    for (const r of sliced === undefined ? st.reads : st.reads.filter((x) => graphReads.has(x)))
      if (!(await keepName(id, r, self))) holes.push({ atom: self, symbol: r, kind: "undeclared" });
    const refs = referencesOf(impl.graph);
    // An ES module's imported names are its record's (#1882): its imports read them, whatever a
    // name links to.
    const imported = new Set((mod.facts.imports ?? []).map((x) => x.local));
    for (const [symbol, spec] of refs.linked) {
      if (imported.has(symbol)) continue;
      if (!mod.statements.some((x) => x.declares.includes(symbol)))
        holes.push({ atom: self, symbol, kind: "undeclared", spec });
      else await keepName(id, symbol, self);
    }
    // A name it reads unlinked is the module's too, where a statement binds it (bcryptjs's
    // `_crypt` reading `nextTick`).
    const free = freeNamesOf(impl.graph);
    for (const symbol of refs.unlinked) {
      if (MODULE_OWN.has(symbol) || symbol === "require" || imported.has(symbol)) continue;
      if (mod.statements.some((x) => x.declares.includes(symbol))) await keepName(id, symbol, self);
      // A free name no statement of the module declares: its host's global (#2128).
      else if (free.has(symbol)) state.globals.add(symbol);
      else holes.push({ atom: self, symbol, kind: "unlinked" });
    }
    await requiresOf(impl.graph, mod.facts, self, state.requires, id);
    // What it reads of the modules it imports (#2128).
    await keepImports(id, i, self);
    // What it reads of a module the module requires (#2128): each binding's member keys, or all.
    for (const symbol of new Set(diamondsOf(impl.graph).map((d) => d.symbol))) {
      const target = requireBindings.get(`${id}\0${symbol}`);
      if (target === undefined) continue;
      await enterSplit(target, self, bindingRead(`${id}\0${symbol}`, impl.graph, symbol));
    }
    // A statement that reads the module's `module` or `exports` (validator's `module.exports =
    // exports.default`, a function reading `exports.x`) reads what its writes to them set: those
    // are kept then, as when another module reads its exports. (A write to them alone, with pure
    // parts, reads nothing of them.)
    const readsExports = diamondsOf(impl.graph).some(
      (d) => d.spec === undefined && MODULE_OWN.has(d.symbol),
    );
    // Nor does one that only writes them by constant keys (`exports.k = void 0`, #2128), nor one
    // that reads `exports` only by constant keys (a function's `exports.pattern`, #2348): the
    // statements that write those keys are kept, below, and no others.
    const ownKeys = readsExports
      ? memberKeysOfName(impl.graph, "exports", false, undefined, true)
      : undefined;
    const readsModule = diamondsOf(impl.graph).some(
      (d) => d.spec === undefined && d.symbol === "module",
    );
    const wasRead = state.exportsRead;
    const ownWere = state.ownKeys.size;
    if (
      readsExports &&
      !(st.effect === "none" && st.writes.includes("module.exports")) &&
      exportKeysWritten(impl.graph) === undefined &&
      (ownKeys === undefined || readsModule)
    )
      state.exportsRead = true;
    // What it reads of the module's own exports by key (`module.exports = exports.default`): the
    // statements that write those keys are kept, as for a reader of the exports (#2128).
    if (ownKeys !== undefined) for (const k of ownKeys) state.ownKeys.add(k);
    // A statement kept sliced to fewer keys is kept again, for what is read now.
    if ((state.exportsRead && !wasRead) || state.ownKeys.size > ownWere)
      for (const j of [...state.sliced])
        if (j !== i) {
          state.kept.delete(j);
          await keepStatement(id, j, from);
        }
    await keepWrites(id, from);
  };
  /** The modules each graph root's definitions are in, by the root catalog (`<pkg>/<file>`). */
  let homes: Map<string, Set<string>> | undefined;
  let exportedHomes: Map<string, Set<string>> | undefined;
  const loadHomes = async (): Promise<void> => {
    if (homes !== undefined) return;
    homes = new Map();
    exportedHomes = new Map();
    for (const r of (await registry.listRootNames?.()) ?? [])
      if (r.graphRoot !== null)
        for (const m of r.exported ? [homes, exportedHomes] : [homes])
          m.set(r.graphRoot, new Set([...(m.get(r.graphRoot) ?? []), `${r.pkg}/${r.file}`]));
  };
  const homesOf = async (graphRoot: string, depth = 0): Promise<ReadonlySet<string>> => {
    await loadHomes();
    const own = homes?.get(graphRoot);
    if (own !== undefined || depth > 8) return own ?? new Set();
    // A specialized root (#2022) is its general root's definition with parameters bound, and reads
    // what it reads: its module's statements are the general root's module's.
    const s = await registry.getSpecialization?.(graphRoot);
    return s != null ? homesOf(s.fromRoot, depth + 1) : new Set();
  };
  /** The modules the roots are named from: each root's, else its one exported home. */
  let rootModuleSet: Set<string> | undefined;
  const rootModules = async (): Promise<ReadonlySet<string>> => {
    if (rootModuleSet === undefined) {
      await loadHomes();
      rootModuleSet = new Set();
      for (const root of roots) {
        const exported = exportedHomes?.get(root.graphRoot);
        const m = root.module ?? (exported?.size === 1 ? [...exported][0] : undefined);
        if (m !== undefined) rootModuleSet.add(m);
      }
    }
    return rootModuleSet;
  };
  /**
   * The statement of a module stored as its statements (#1958) that a contract names, for an atom:
   * one statement can be several modules' (bcryptjs's `var bcrypt = {}` is in three of its files),
   * so the one binding `symbol` (when given) in the module the atom is defined in, by the root
   * catalog, else in a module the closure has already, else the only one. Undefined: the contract
   * is no such statement. Ambiguous: refused.
   */
  const splitStatementOf = async (
    spec: string,
    from: GraphRootRef,
    symbol?: string,
  ): Promise<{ id: string; index: number } | undefined> => {
    const r = await recordsOf();
    const all = r.bySpec.get(spec);
    if (all === undefined) return undefined;
    const binding =
      symbol === undefined
        ? all
        : all.filter((p) => {
            const st = r.split.get(p.id)?.statements[p.index];
            return (
              st !== undefined &&
              (st.declares.includes(symbol) ||
                (st.declares.length === 0 && st.writes.includes("module.exports")))
            );
          });
    const ids = new Set(binding.map((p) => p.id));
    if (ids.size === 1) return binding[0];
    const home = await homesOf(from.graphRoot);
    const inHome = binding.filter((p) => home.has(p.id));
    if (new Set(inHome.map((p) => p.id)).size === 1) return inHome[0];
    // The atom is the same definition in several modules: the one the roots are named from.
    const rooted = await rootModules();
    const named = (inHome.length > 0 ? inHome : binding).filter((p) => rooted.has(p.id));
    if (new Set(named.map((p) => p.id)).size === 1) return named[0];
    const entered = binding.filter((p) => splits.has(p.id));
    if (new Set(entered.map((p) => p.id)).size === 1) return entered[0];
    if (binding.length === 0) return undefined;
    throw new Error(
      `the statement ${short(spec)}${symbol !== undefined ? ` (binding ${symbol})` : ""} is in ${ids.size} modules (${[...ids].join(", ")}), and which one ${short(from.graphRoot)} reads is not known`,
    );
  };

  /**
   * A definition outside a module of its own that calls `require` (#2128: Babel's
   * `exports.default = function (api) { … require("babel-plugin-syntax-…") … }`, a root of its
   * own): the `require` is its module's, as its other free names are. Where the root catalog puts
   * it in one module stored as its statements, that module runs, each specifier the definition
   * requires joins the module's table, and the definition reads the module's `require`. Otherwise
   * (no home, several, or a module stored whole) the name stays a hole.
   */
  const moduleRequire = async (
    key: string,
    row: DucImplementationRow,
    graph: DucGraph,
    self: GraphRootRef,
  ): Promise<boolean> => {
    const home = await homesOf(row.graphRoot);
    if (home.size !== 1) return false;
    const id = [...home][0] as string;
    const split = (await recordsOf()).split.get(id);
    if (split === undefined) {
      // A module stored whole: its record's table has every `require` its text makes, nested
      // functions' included; the module is visited, and the definition reads its `require`.
      const whole = (await recordsOf()).byId.get(id);
      if (whole === undefined) return false;
      const impl = (await implementationsOf(registry, whole.specHash)).find(
        (i) => i.row.graphIdentity === whole.identity,
      );
      if (impl === undefined) return false;
      // A specifier its record does not name (a package not installed, a computed one) is a hole of
      // its own, named, as it is in a module stored as its statements.
      for (const s of requireSpecifiers(graph))
        if (s === null) holes.push({ atom: self, symbol: "require(<computed>)", kind: "unlinked" });
        else if (!Object.hasOwn(whole.facts.requires, s) && !isBuiltin(s))
          holes.push({ atom: self, symbol: `require(${JSON.stringify(s)})`, kind: "unlinked" });
      const m = moduleName(impl.row);
      name(keyOf(impl.row), m);
      await visit(impl.row, impl.graph);
      readFrom(key, "require", { binding: { module: m, name: "require" } });
      return true;
    }
    const m = await enterSplit(id, self, false);
    const state = splits.get(id);
    if (m === undefined || state === undefined) return false;
    await requiresOf(graph, split.facts, self, state.requires, id);
    readFrom(key, "require", { binding: { module: m, name: "require" } });
    return true;
  };

  const visit = async (row: DucImplementationRow, graph: DucGraph): Promise<void> => {
    const key = keyOf(row);
    if (done.has(key) || visiting.has(key)) return;
    refuseSloppy(row);
    visiting.add(key);
    const self = { specHash: row.specHash, graphRoot: row.graphRoot };
    const refs = referencesOf(graph);
    // A module with its record: each `require` it makes, to the module the record names (#1651).
    const record = declaredNamesOf(graph) !== undefined ? await recordOf(row) : undefined;
    if (record !== undefined) {
      const requires: Record<string, string> = {};
      await requiresOf(graph, record, self, requires);
      const esm = await esmOf(record, self, fixed.get(row.specHash)?.row === row);
      // A module kept whole reads every import; a root, every export.
      for (const x of esm.imports ?? [])
        await keepRead(x.read, self, await importKeys(record, x.local, graph));
      for (const r of Object.values(esm.exports ?? {})) await keepRead(r, self);
      moduleOf.set(key, { id: record.id, requires, ...esm });
    } else if (await exportsAtom(row, graph)) {
      // A module's anonymous export: a module of its own, read as its exports (#1832).
      const as = exportedAs.get(key);
      moduleOf.set(key, {
        id: moduleName(row),
        requires: {},
        ...(as !== undefined
          ? { exports: { [as]: { exports: { module: moduleName(row) } } } }
          : {}),
      });
    }
    // An ES module's imported names are its record's, not references (#1882).
    const imported = new Set((record?.imports ?? []).map((i) => i.local));
    // A definition its own module binds: that module gives it (its links are the module's).
    const own = bindingOf.has(key);
    // A module of its own's free name, which its source does not declare: where the module runs,
    // its host's global (#2128). In a definition that is no module, the name may be its module's.
    const free = record !== undefined ? freeNamesOf(graph) : new Set<string>();
    if (!own)
      for (const symbol of refs.unlinked)
        if (!(record !== undefined && symbol === "require") && !imported.has(symbol)) {
          if (free.has(symbol)) globalsOf.set(key, [...(globalsOf.get(key) ?? []), symbol]);
          else if (
            symbol === "require" &&
            record === undefined &&
            (await moduleRequire(key, row, graph, self))
          )
            continue;
          else holes.push({ atom: self, symbol, kind: "unlinked" });
        }
    for (const [symbol, spec] of own ? [] : [...refs.linked].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (spec === row.specHash || imported.has(symbol)) continue;
      // A name the shave links to an ES module that imports it (a file's definitions link its
      // imported names to its module's atom, #1882): what that import reads (#2128).
      const via = await importThrough(spec, symbol);
      const read = via === undefined ? undefined : await readOf(via.module, via.name, self);
      if (via !== undefined && read !== undefined && ("binding" in read || "exports" in read)) {
        readFrom(key, symbol, read);
        await keepRead(
          read,
          self,
          via.name === "default" ? (memberKeysOfName(graph, symbol, true) ?? true) : true,
        );
        continue;
      }
      // A root's contract is the root's implementation, not one chosen.
      const picked = fixed.get(spec) ?? chosen(await implementationsOf(registry, spec));
      const impl = picked !== undefined ? ((await substituteFor(picked)) ?? picked) : undefined;
      if (impl === undefined) {
        holes.push({ atom: self, symbol, kind: "unimplemented", spec });
        continue;
      }
      // A statement of a module stored as its statements (#1958): the module keeps it, and the
      // atom reads the name from the module, as from a module of its own.
      const part = (await recordsOf()).bySpec.has(spec)
        ? await splitStatementOf(spec, self, symbol)
        : undefined;
      if ((await recordsOf()).bySpec.has(spec)) {
        const st =
          part === undefined
            ? undefined
            : (await recordsOf()).split.get(part.id)?.statements[part.index];
        if (part === undefined || st === undefined || record !== undefined) {
          holes.push({ atom: self, symbol, kind: "undeclared", spec });
          continue;
        }
        // A statement binding no name that sets `module.exports` (an anonymous export, ms's
        // `module.exports = function …`): the name reads the module's exports.
        const exportsOnly = !st.declares.includes(symbol);
        const m = await enterSplit(part.id, self, exportsOnly);
        if (m === undefined) continue;
        await keepStatement(part.id, part.index, self);
        // What it reads of a module the binding requires (#2022: a specialized root reading
        // `var _u = require("./util")` in its general root's module): those keys, or all of it,
        // as a statement of the module reading the binding would.
        const target = exportsOnly ? undefined : requireBindings.get(`${part.id}\0${symbol}`);
        if (target !== undefined)
          await enterSplit(target, self, bindingRead(`${part.id}\0${symbol}`, graph, symbol));
        readFrom(
          key,
          symbol,
          exportsOnly ? { exports: { module: m } } : { binding: { module: m, name: symbol } },
        );
        continue;
      }
      const declares = declaredNamesOf(impl.graph);
      const k = keyOf(impl.row);
      const single = declares === undefined || (declares.length === 1 && declares[0] === symbol);
      if (single && !done.has(k) && !visiting.has(k)) {
        visiting.add(k);
        const home = await fromHome(impl);
        visiting.delete(k);
        if (home) {
          name(k, symbol);
          done.add(k);
          atoms.push(atomOf(impl.row, impl.graph));
          continue;
        }
      }
      if (bindingOf.has(k)) {
        name(k, symbol);
        continue;
      }
      if (declares === undefined) name(k, symbol);
      else if (declares.includes(symbol)) {
        name(k, moduleName(impl.row));
        // A module of its own binds its names in its own scope (#1832): an atom not in it (a
        // function its module assigns to a property, `bcrypt.compareSync = function …`) reads
        // the name from it, where it reads it.
        if (record === undefined && (await recordOf(impl.row)) !== undefined)
          readFrom(key, symbol, { binding: { module: moduleName(impl.row), name: symbol } });
      } else if (
        record === undefined &&
        ((await recordOf(impl.row)) !== undefined || (await exportsAtom(impl.row, impl.graph)))
      ) {
        // A name linked to a module of its own that does not declare it (#1832: jsonwebtoken's
        // `verify` reads `timespan`, its module's `require("./lib/timespan")`): the shave links it
        // to the module it requires, and it reads that module's exports.
        name(k, moduleName(impl.row));
        readFrom(key, symbol, { exports: { module: moduleName(impl.row) } });
      } else {
        holes.push({ atom: self, symbol, kind: "undeclared", spec });
        continue;
      }
      await visit(impl.row, impl.graph);
    }
    visiting.delete(key);
    done.add(key);
    atoms.push(atomOf(row, graph, await registry.getDucContract(row.specHash)));
  };
  const atomOf = (
    row: DucImplementationRow,
    graph: DucGraph,
    contract: Uint8Array | null = null,
  ): ClosureAtom => {
    const n = named.get(keyOf(row)) as string;
    const mod = moduleOf.get(keyOf(row));
    const binding = bindingOf.get(keyOf(row));
    const reads = readsOf.get(keyOf(row));
    const globals = globalsOf.get(keyOf(row));
    const meaning = contractMeaningOf(contract);
    return {
      name: n,
      graph,
      ...(storedAtOlderFormat(graph) ? { older: true as const } : {}),
      specHash: row.specHash,
      graphRoot: row.graphRoot,
      ...(exports.includes(n) ? signatureFor(contract) : {}),
      ...(meaning !== undefined ? { meaning } : {}),
      ...(mod !== undefined ? { module: mod } : {}),
      ...(binding !== undefined ? { binding } : {}),
      ...(reads !== undefined ? { reads } : {}),
      ...(globals !== undefined ? { globals } : {}),
    };
  };
  const signatureFor = (bytes: Uint8Array | null): { signature?: EmitSignature } => {
    const s = signatureOf(bytes);
    return s !== undefined ? { signature: s } : {};
  };

  /** The stored implementation of a graph root that substitutes for another, and its graph. */
  const substituteFor = async (a: { row: DucImplementationRow; graph: DucGraph }): Promise<
    { row: DucImplementationRow; graph: DucGraph } | undefined
  > => {
    const to = options.substitutions?.get(a.row.graphRoot);
    if (to === undefined || to === a.row.graphRoot) return undefined;
    let rows: readonly DucImplementationRow[] =
      (await registry.findDucImplementationsByRoot?.(to)) ?? [];
    if (rows.length === 0) {
      const found: DucImplementationRow[] = [];
      for (const spec of await registry.enumerateDucSpecs())
        if ((await registry.listDucImplementations(spec)).includes(to)) {
          const r = await registry.getDucImplementation(spec, to);
          if (r !== null) found.push(r);
        }
      rows = found;
    }
    const [b] = rows;
    if (b === undefined) throw new SubstitutionError(a.row.graphRoot, to, "it is not stored");
    const graph = graphOf(b);
    if (declaredNamesOf(a.graph) !== undefined || declaredNamesOf(graph) !== undefined)
      throw new SubstitutionError(
        a.row.graphRoot,
        to,
        "one of them is a module or a module's statement; only a function's graph is replaced",
      );
    return { row: b, graph };
  };

  const rows: { row: DucImplementationRow; graph: DucGraph; module?: string }[] = [];
  const fixed = new Map<string, { row: DucImplementationRow; graph: DucGraph }>();
  const moduleExports: string[] = [];
  // Roots read from their own module: a function, or a definition lifted as statements (a class,
  // declaring exactly its own name, with no record) that a recorded module binds (#1832, ajv's
  // `Ajv2020`). Exported under its own name, not as module statements of their own.
  const definitions = new Set<string>();
  for (const r of roots) {
    const given = await registry.getDucImplementation(r.specHash, r.graphRoot);
    if (given === null) throw new Error(`no implementation ${r.specHash}:${r.graphRoot}`);
    const asGiven = { row: given, graph: graphOf(given) };
    const entry = (await substituteFor(asGiven)) ?? asGiven;
    const row = entry.row;
    // A root that is a statement of a module stored as its statements (#1958): its module keeps
    // it, and it is exported under the names it binds, read from the module.
    const self = { specHash: row.specHash, graphRoot: row.graphRoot };
    const part = await splitStatementOf(row.specHash, self);
    if (part !== undefined) {
      const st = (await recordsOf()).split.get(part.id)?.statements[part.index];
      // Its module's anonymous export (`module.exports = function …`, jsonwebtoken's `verify`):
      // exported under the catalog's name, as the module's exports.
      const anonymous = st !== undefined && st.declares.length === 0;
      const m = await enterSplit(part.id, self, anonymous);
      await keepStatement(part.id, part.index, self);
      if (anonymous && m !== undefined) {
        const n = await rootName(row);
        (splits.get(part.id) as { exported?: string }).exported = n;
        if (!exports.includes(n)) exports.push(n);
      }
      for (const n of st?.declares ?? []) if (!exports.includes(n)) exports.push(n);
      // Its contract's signature, by the one name it binds: its module's statement is written with
      // the contract's parameter names and types, as the root is where it is emitted on its own
      // (the steward's read of 12-27 07:45, #1667: the declared surface on every exported root).
      if (st?.declares.length === 1) {
        const s = signatureOf(await registry.getDucContract(row.specHash));
        if (s !== undefined) rootSignatures[st.declares[0] as string] = s;
        const rec = (await registry.getDucDeclarations?.(row.specHash)) ?? null;
        if (rec !== null) rootDeclarations[st.declares[0] as string] = rec;
      }
      continue;
    }
    // A function whose module, stored as its statements, declares it (#2128: an ES module's
    // function, which the shave stores apart from its statement): rooted through its module, which
    // runs as an import of it would, the modules it requests first, and gives the name.
    if (entry === asGiven && declaredNamesOf(entry.graph) === undefined) {
      const n = await rootName(row);
      const split = (await recordsOf()).split;
      const homes = [...(await homesOf(row.graphRoot))].filter((id) =>
        split.get(id)?.statements.some((x) => x.declares.includes(n)),
      );
      // The same definition in several modules (a package's CommonJS and ES builds): the one the
      // root catalog names it the definition in, so the closure does not depend on what else the
      // catalog holds.
      const home = r.module !== undefined && homes.includes(r.module) ? [r.module] : homes;
      // A function a statement binds (`let take = (n) => …`, #2128) may read and assign the other
      // statements' bindings (nanoid's `fillPool` assigning `pool`): read it from its module.
      const byStatement =
        home.length === 1 &&
        (split
          .get(home[0] as string)
          ?.statements.some(
            (x) => x.kind === "statement" && x.declares.length === 1 && x.declares[0] === n,
          ) ??
          false);
      if (
        home.length === 1 &&
        split
          .get(home[0] as string)
          ?.statements.some(
            (x) => x.declares.includes(n) && (x.kind === "function" || byStatement),
          ) &&
        (byStatement ||
          readsImport(split.get(home[0] as string)?.facts, entry.graph) ||
          (await requestsEffect(home[0] as string)))
      ) {
        const id = home[0] as string;
        const m = await enterSplit(id, self, false);
        await keepName(id, n, self);
        if (m !== undefined) {
          // Read from its module once that has run, as a definition its module binds (#1651).
          bindingOf.set(keyOf(row), { module: m, name: n });
          definitions.add(keyOf(row));
          name(keyOf(row), n);
          if (!exports.includes(n)) exports.push(n);
          rows.push({ ...entry, ...(r.module !== undefined ? { module: r.module } : {}) });
          fixed.set(row.specHash, entry);
          continue;
        }
      }
    }
    const declares = declaredNamesOf(entry.graph);
    const own = declares?.length === 1 ? declares[0] : undefined;
    if (
      own !== undefined &&
      (await recordOf(row)) === undefined &&
      (await homeOf(entry, own)) !== undefined
    ) {
      definitions.add(keyOf(row));
      name(keyOf(row), own);
      if (!exports.includes(own)) exports.push(own);
    } else if (declares?.length === 0 && (await exportsAtom(row, entry.graph))) {
      // A module's anonymous export as a root: exported under the catalog's name, its exports.
      const n = await rootName(row);
      name(keyOf(row), moduleName(row));
      exportedAs.set(keyOf(row), n);
      if (!exports.includes(n)) exports.push(n);
    } else if (declares !== undefined) {
      name(keyOf(row), moduleName(row));
      // An ES module exports what its record says, not every name it declares (#1882).
      const facts = await recordOf(row);
      moduleExports.push(
        ...(facts !== undefined && isEsm(facts) ? await esmNames(facts.id) : declares),
      );
    } else {
      const n = await rootName(row);
      name(keyOf(row), n);
      if (!exports.includes(n)) exports.push(n);
    }
    rows.push({ ...entry, ...(r.module !== undefined ? { module: r.module } : {}) });
    fixed.set(row.specHash, entry);
  }
  for (const n of options.exports ?? moduleExports) {
    if (!moduleExports.includes(n))
      throw new Error(`the export ${n} is not a name the root modules declare`);
    if (!exports.includes(n)) exports.push(n);
  }
  for (const { row, graph, module } of rows) {
    // A function root its own module binds: read from there.
    if (
      (declaredNamesOf(graph) === undefined || definitions.has(keyOf(row))) &&
      !done.has(keyOf(row))
    ) {
      visiting.add(keyOf(row));
      const home = await fromHome({ row, graph }, module);
      visiting.delete(keyOf(row));
      if (home) {
        done.add(keyOf(row));
        atoms.push(atomOf(row, graph, await registry.getDucContract(row.specHash)));
        continue;
      }
    }
    await visit(row, graph);
  }
  // The functions a static's initializer names (#2130: zlib's `configuration_table` names
  // `deflate_fast` and `deflate_slow`, which nothing else calls): in the closure too, under their
  // own names, until no static the closure reads names one it lacks.
  const sought = new Set<string>();
  for (;;) {
    const wanted = await staticFunctions(registry, atoms, done);
    const defined = new Set(named.values());
    const missing = wanted.filter((w) => !defined.has(w.name) && !sought.has(w.name));
    if (missing.length === 0) break;
    for (const w of missing) {
      sought.add(w.name);
      const impl = await unitFunction(registry, w);
      if (impl === null) continue;
      name(keyOf(impl.row), w.name);
      await visit(impl.row, impl.graph);
    }
  }
  // The modules stored as their statements, each one atom of the statements it keeps (#1958).
  for (const [id, state] of splits) {
    const mod = (await recordsOf()).split.get(id) as SplitModule;
    const parts: ModulePart[] = [];
    for (const [i, impl] of [...state.kept].sort(([a], [b]) => a - b)) {
      const st = mod.statements[i] as SplitModule["statements"][number];
      // Its contract's names, for the emitter to write (DEC-CONTRACT-SOURCE-NAMES-001).
      const contract = await registry.getDucContract(impl.row.specHash);
      const names = contractNamesOf(contract);
      const meaning = contractMeaningOf(contract);
      parts.push({
        kind: st.kind,
        declares: st.declares,
        graph: impl.graph,
        ...(storedAtOlderFormat(impl.graph) ? { older: true as const } : {}),
        ...(st.inert ? { inert: true } : {}),
        ...(names !== undefined ? { names } : {}),
        ...(meaning !== undefined ? { meaning } : {}),
      });
    }
    const declared = parts.flatMap((p) => p.declares);
    // Its ES imports that a statement it keeps reads, or that it exports: one nothing reads would
    // read a statement of its module that no import keeps (#1667: uuid's `stringify.js` requests
    // `validate.js`, whose `REGEX` reads `regex.js`'s `export default`, which runs nothing).
    const partReads = new Set(parts.flatMap((p) => diamondsOf(p.graph).map((d) => d.symbol)));
    const exportedLocals = new Set(
      Object.values(state.esm?.esm?.exports ?? {}).flatMap((e) => ("local" in e ? [e.local] : [])),
    );
    const readImport = (local: string): boolean =>
      partReads.has(local) || exportedLocals.has(local);
    const { imports: allImports, ...esmRest } = state.esm ?? {};
    const imports = (allImports ?? []).filter((i) => readImport(i.local));
    const esm =
      state.esm?.esm === undefined
        ? state.esm
        : {
            ...esmRest,
            ...(imports.length > 0 ? { imports } : {}),
            esm: {
              ...state.esm.esm,
              imports: Object.fromEntries(
                Object.entries(state.esm.esm.imports).filter(([local]) => readImport(local)),
              ),
              exports: Object.fromEntries(
                Object.entries(state.esm.esm.exports).filter(
                  ([, e]) =>
                    !("local" in e) ||
                    declared.includes(e.local) ||
                    Object.hasOwn(state.esm?.esm?.imports ?? {}, e.local),
                ),
              ),
            },
          };
    atoms.push({
      name: state.name,
      // Its names, declared (its statements are its parts). `default` is not a variable: a default
      // export declares it (#2348: uuid's `export default /^…$/i`, split).
      graph: liftAtom(
        declared.length > 0
          ? declared
              .map((n) => (n === "default" ? "export default void 0;" : `var ${n};`))
              .join("\n")
          : "void 0;",
      ),
      specHash: state.self.specHash,
      graphRoot: state.self.graphRoot,
      ...(state.globals.size > 0 ? { globals: [...state.globals].sort() } : {}),
      module: {
        id: mod.facts.id,
        requires: state.requires,
        ...esm,
        ...(state.exported !== undefined
          ? {
              exports: {
                ...esm?.exports,
                [state.exported]: { exports: { module: state.name } },
              },
            }
          : {}),
      },
      parts,
    });
  }
  if (holes.length > 0) {
    if (options.onHoles === undefined) throw new ClosureHolesError(holes);
    options.onHoles(holes);
  }
  esmCycles(atoms);
  // Each atom's contract's names (DEC-CONTRACT-SOURCE-NAMES-001), for the emitter to write; a
  // module of its own stored as its statements has them on its parts.
  for (const [i, a] of atoms.entries()) {
    if (a.parts !== undefined || a.specHash === undefined || a.names !== undefined) continue;
    const names = contractNamesOf(await registry.getDucContract(a.specHash));
    if (names !== undefined) atoms[i] = { ...a, names };
  }
  const statics = atoms.some((a) =>
    (a.parts?.map((p) => p.graph) ?? [a.graph]).some((g) => staticKeys(g).length > 0),
  )
    ? await closureStatics(registry, done)
    : undefined;
  // An exported atom's own declarations record, where its contract has one.
  for (const a of atoms)
    if (
      exports.includes(a.name) &&
      a.specHash !== undefined &&
      !Object.hasOwn(rootDeclarations, a.name)
    ) {
      const rec = (await registry.getDucDeclarations?.(a.specHash)) ?? null;
      if (rec !== null) rootDeclarations[a.name] = rec;
    }
  // The signatures given override the roots' own contracts' and their records'.
  const signatures = { ...rootSignatures, ...options.signatures };
  const declarations = Object.fromEntries(
    Object.entries(rootDeclarations).filter(
      ([n]) => options.signatures === undefined || !Object.hasOwn(options.signatures, n),
    ),
  );
  const collected: GraphClosure = {
    atoms,
    exports,
    ...(Object.keys(signatures).length > 0 ? { signatures } : {}),
    ...(Object.keys(declarations).length > 0 ? { declarations } : {}),
    ...(statics !== undefined ? { statics } : {}),
  };
  // A class keeps the members its closure reads, where that is proved (DEC-EMIT-MEMBER-SLICE-001).
  if (options.sliceMembers !== true) return collected;
  const sliced = sliceClassMembers(collected);
  options.onMemberSlice?.(sliced);
  return sliced.closure;
}

/**
 * The functions named by the initializers of the statics a closure's atoms read, and of the statics
 * those reach, each with the static that names it (#2130).
 */
async function staticFunctions(
  registry: RegistryView,
  atoms: readonly ClosureAtom[],
  done: ReadonlySet<string>,
): Promise<{ name: string; static: string }[]> {
  const read = atoms.flatMap((a) =>
    (a.parts?.map((p) => p.graph) ?? [a.graph]).flatMap(staticKeys),
  );
  if (read.length === 0) return [];
  const defs = await closureStatics(registry, done);
  const seen = new Set<string>();
  const out: { name: string; static: string }[] = [];
  const queue = [...new Set(read)];
  while (queue.length > 0) {
    const k = queue.pop() as string;
    if (seen.has(k)) continue;
    seen.add(k);
    for (const item of defs.get(k)?.init ?? []) {
      if ("fn" in item) out.push({ name: item.fn, static: k });
      else if ("static" in item) queue.push(item.static);
    }
  }
  return out;
}

/**
 * The function a C unit's record declares by this name, with its graph: of the unit that defines
 * the static naming it, else of the one unit that declares it. Null when none does, or several.
 */
async function unitFunction(
  registry: RegistryView,
  wanted: { name: string; static: string },
): Promise<{ row: DucImplementationRow; graph: DucGraph } | null> {
  const found: { own: boolean; specHash: string; identity: string }[] = [];
  for (const r of (await registry.listDucModules?.()) ?? []) {
    let rec: {
      kind?: unknown;
      statements?: { specHash?: unknown; identity?: unknown; declares?: unknown }[];
      statics?: unknown;
    };
    try {
      rec = JSON.parse(r.record);
    } catch {
      continue;
    }
    if (rec.kind !== "c-unit" || !Array.isArray(rec.statements)) continue;
    const st = rec.statements.find(
      (x) => Array.isArray(x.declares) && x.declares.includes(wanted.name),
    );
    if (st === undefined) continue;
    const own =
      rec.statics !== null && typeof rec.statics === "object" && wanted.static in rec.statics;
    found.push({ own, specHash: String(st.specHash), identity: String(st.identity) });
  }
  const owners = found.filter((f) => f.own);
  const pick = owners.length === 1 ? owners[0] : found.length === 1 ? found[0] : undefined;
  if (pick === undefined) return null;
  for (const root of await registry.listDucImplementations(pick.specHash)) {
    const row = await registry.getDucImplementation(pick.specHash, root);
    if (row !== null && row.graphIdentity === pick.identity) return { row, graph: graphOf(row) };
  }
  return null;
}

/**
 * The statics a closure's raised C and C++ atoms read (#1652): the C library's, whose atoms a shave
 * stores with a unit (DEC-CLI-SHAVE-RAISED-LIBC-001), and those of each unit with an atom in the
 * closure, from the unit's record (a module record of kind `c-unit`, DEC-DUC-C-UNIT-RECORD-001).
 * Called for a closure whose atoms read a static. A unit whose
 * globals a constructor makes at startup (C++'s initializers) is refused: a closure does not run
 * them yet. Two units defining one key differently are refused.
 */
async function closureStatics(
  registry: RegistryView,
  atomKeys: ReadonlySet<string>,
): Promise<Map<string, StaticDef>> {
  const out = new Map<string, StaticDef>(Object.entries(C_LIBRARY.statics));
  for (const r of (await registry.listDucModules?.()) ?? []) {
    let rec: {
      id?: unknown;
      kind?: unknown;
      statements?: { specHash?: unknown; identity?: unknown }[];
      statics?: unknown;
      initializers?: unknown;
    };
    try {
      rec = JSON.parse(r.record);
    } catch {
      continue;
    }
    if (rec.kind !== "c-unit" || !Array.isArray(rec.statements)) continue;
    if (!rec.statements.some((st) => atomKeys.has(`${String(st.specHash)}:${String(st.identity)}`)))
      continue;
    if (Array.isArray(rec.initializers) && rec.initializers.length > 0)
      throw new Error(
        `the unit ${String(rec.id)} makes its globals with constructors at startup (${rec.initializers.length}), which a closure does not run yet`,
      );
    const own =
      rec.statics !== null && typeof rec.statics === "object"
        ? staticsFromRecord(rec.statics as Record<string, unknown>)
        : new Map<string, StaticDef>();
    for (const [k, d] of own) {
      const had = out.get(k);
      if (had !== undefined && !sameStatic(had, d))
        throw new Error(`the static ${k} is defined differently by two units of the closure`);
      out.set(k, d);
    }
  }
  return out;
}

const sameStatic = (a: StaticDef, b: StaticDef): boolean =>
  JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)) ===
  JSON.stringify(b, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));

/**
 * A module's own export of a name, from its record's `exports` (a plain object parsed from JSON):
 * `exports["toString"]` found the prototype's method where the module has no such export (#1667).
 */
function ownExport<T>(
  exports: Readonly<Record<string, T>> | undefined,
  name: string,
): T | undefined {
  return exports !== undefined && Object.hasOwn(exports, name) ? exports[name] : undefined;
}
