// SPDX-License-Identifier: Apache-2.0
/**
 * Emitting a closure (#1651): a set of atoms that reference each other by name, the closure of one
 * or more roots, written by one backend as one library. Each backend is `{ target, lower(closure) }`
 * over the graph emitters that take one graph: every atom is emitted under the name the atoms that
 * reference it use, and the roots are the library's exports.
 *
 * The closure is collected from a registry by the caller (`collectClosure` in @yakcc/compile); here
 * it is only graphs and names, so a backend is a pure function of its closure: the same closure
 * gives the same bytes.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ts } from "ts-morph";
import { LIBC_ATOM_SOURCES, LIBC_STATICS } from "./atoms/libc.js";
import { ECMASCRIPT, NODE, primitiveReport } from "./base-set.js";
import { graphIdentity } from "./canonical.js";
import { codeLines, filterCodeLines, mapCodeLines } from "./code-lines.js";
import { type DeclarationsRecord, fileDeclarations } from "./emit-declarations.js";
import { emitGo } from "./emit-go.js";
import { emitJvm } from "./emit-jvm.js";
import { type NativeModule, emitNativeModules } from "./emit-llvm-boxed.js";
import { PY_PRELUDE, emitPython } from "./emit-py.js";
import { emitRust, referenceName } from "./emit-rust.js";
import {
  type EmitSignature,
  type RequireWritten,
  emitTypeScript,
  freeNamesOf,
  keptTypeNames,
  writtenFreeNames,
} from "./emit-ts.js";
import { emitWasmGc } from "./emit-wasm-gc.js";
import { ExportsBindingsRefusal, exportsAsBindings } from "./exports-bindings.js";
import { C_LEAF_TEXTS, C_MEMORY_TEXT, RUNTIME_TEXTS } from "./function-texts.js";
import { GO_PRELUDE } from "./go-prelude.js";
import { type Signature, declaredTypeScript } from "./infer-types.js";
import { isLeafFunction } from "./leaves.js";
import { declaredNamesOf, liftAtom } from "./lift.js";
import { needsLibcStartup, staticKeys, undefinedStatics, withStatics } from "./native-statics.js";
import { NATIVE_TARGETS, compileObject, compileRuntime } from "./native.js";
import { C_LEAVES_JS, C_MEMORY_LEAVES, type StaticDef } from "./raise-c.js";
import * as duc_runtime from "./runtime.js";
import { RUST_PRELUDE } from "./rust-prelude.js";
import { storedAtOlderFormat } from "./store.js";
import type { DucGraph, DucNode, ValueId } from "./types.js";

/**
 * One atom of a closure: its graph, and the name the closure's atoms reference it by. An atom is a
 * function, or a module's statements (#1290), which declare names of their own (declaredNamesOf):
 * the closure's atoms reference those names, and a module atom's `module` and `exports` are its
 * own CommonJS bindings.
 */
export interface ClosureAtom {
  readonly name: string;
  readonly graph: DucGraph;
  /** Its graph was read from a graph format before the current one (as ModulePart's `older`). */
  readonly older?: true;
  /** Its contract's types, when the closure knows them (the roots' boundary). */
  readonly signature?: EmitSignature;
  /**
   * The source's names for its values, its inner functions' included, by the emitter's own names:
   * its contract's `names` (#2348, ruling 3 of 12-23). Names are not identity.
   */
  readonly names?: Readonly<Record<string, string>>;
  /**
   * Its contract's types, by which the shave chose its operations (`byMeaning`): an emit's text is
   * lifted back with them to compare with `graph` (#2348, `liftBack`).
   */
  readonly meaning?: Signature;
  /** Where it came from, when it came from a registry. */
  readonly specHash?: string;
  readonly graphRoot?: string;
  /**
   * A module atom that is a module of its own (a CommonJS module with its record, #1651): its id,
   * and each `require` specifier its statements make to the closure's atom that is that module. Its
   * names are its own, not the closure's: an atom reads one through `binding`.
   */
  readonly module?: {
    readonly id: string;
    readonly requires: Readonly<Record<string, string>>;
    /**
     * An ES module's (#1882): the closure's module atoms it requests, each run before its own
     * statements, in the order the module requests them (its imports and re-exports).
     */
    readonly requests?: readonly string[];
    /** An ES module's imports, in the order it declares them: each local name and what it reads. */
    readonly imports?: readonly { readonly local: string; readonly read: ModuleRead }[];
    /** An ES module that is a root: each name it exports and what it reads. */
    readonly exports?: Readonly<Record<string, ModuleRead>>;
    /**
     * An ES module's record, its modules by their atoms' names (#1882), for a backend that links
     * modules itself (native's NativeEsm): each imported local, each export, the `export *`s.
     */
    readonly esm?: {
      readonly imports: Readonly<
        Record<string, { readonly module: string; readonly name: string }>
      >;
      readonly exports: Readonly<
        Record<
          string,
          { readonly local: string } | { readonly module: string; readonly name: string }
        >
      >;
      readonly stars: readonly string[];
    };
  };
  /**
   * A definition its own module binds (#1651): the atom is that module's top-level binding `name`,
   * read where the module has run, and not lowered on its own (its module gives it its context).
   */
  readonly binding?: { readonly module: string; readonly name: string };
  /**
   * A module of its own's free names that none of its statements declares (#2128): read where it
   * runs, they are its host's globals (lodash's UMD probe `typeof define == "function"`). A target
   * that runs on a JavaScript host reads them as the module did; any other refuses them.
   */
  readonly globals?: readonly string[];
  /**
   * A module of its own stored as its top-level statements (#1958): the statements the closure
   * keeps, in the module's order, each its own graph. `graph` then only declares their names.
   */
  readonly parts?: readonly ModulePart[];
  /**
   * Free names an atom defined outside a module of its own reads from it (#1832), each read where
   * it is read: the module's own top-level binding (bcryptjs's `bcrypt.compareSync = function () {
   * … bcrypt.hashSync … }` reads `bcrypt`), or its `module.exports` (jsonwebtoken's `verify` reads
   * `timespan`, which is `require("./lib/timespan")`).
   */
  readonly reads?: Readonly<Record<string, ClosureRead>>;
  /**
   * Set by the emitter, never stored (#2022): a module of its own's names that a function of the
   * module assigns and the closure reads from outside it. The module binds each to its cell (the
   * lifter's `{ value }`), and a read from outside reads the cell's value where it is read, so it is
   * live as Node's is.
   */
  readonly cells?: readonly string[];
}

/** One top-level statement of a module stored as its statements (#1958). */
export interface ModulePart {
  readonly kind: "function" | "statement";
  readonly declares: readonly string[];
  readonly graph: DucGraph;
  /** The source's names for its values, by the emitter's own: its contract's `names` (#2348). */
  readonly names?: Readonly<Record<string, string>>;
  /** Its contract's types, as an atom's `meaning` (#2348). */
  readonly meaning?: Signature;
  /**
   * Its record says every name it binds is a value the shave computed from data nothing changes
   * (DEC-SHAVE-STATIC-DATA-001): running it as the file loads cannot be told apart.
   */
  readonly inert?: boolean;
  /**
   * Kept whatever reads it (withoutUnread): TypeScript's helpers, which R writes as statements
   * (DEC-EMIT-EXPORTS-AS-BINDINGS-001, the steward's ruling item 4 of 12-23).
   */
  readonly kept?: boolean;
  /**
   * Its graph was read from a graph format before the current one (storedAtOlderFormat). Carried on
   * the part, which every rewrite of the closure copies, since a rewritten graph is a new object.
   */
  readonly older?: true;
}

/** A signature with the source's names for values added (#2348). */
function withNames(
  signature: EmitSignature | undefined,
  names: Readonly<Record<string, string>> | undefined,
): EmitSignature | undefined {
  if (names === undefined) return signature;
  return { ...(signature ?? { inputs: [] }), values: names };
}

/**
 * The closure without the module parts that make only names nothing reads (#2348): a function
 * declaration, or a statement its record calls inert (DEC-SHAVE-STATIC-DATA-001), whose names no
 * other part of any module, no other atom and no export reads. Making one runs nothing, so leaving
 * it out cannot be told apart. Applied to R's flat closure, where a key R no longer writes leaves
 * the function it held (rolldown's getters, email-validator's `providerOfEmail`) read by nothing.
 * Repeated until nothing more goes: what only a part left out read goes too. A name is counted read
 * where any module reads it, so a name two modules declare is kept for both. `alsoKept` names are
 * kept besides (an ES module's names its imports and exports name, esModuleNames).
 */
export function withoutUnread(
  closure: GraphClosure,
  alsoKept: Iterable<string> = [],
): GraphClosure {
  const keep = new Set<string>([...closure.exports, ...alsoKept]);
  for (const a of closure.atoms) if (a.binding !== undefined) keep.add(a.binding.name);
  let atoms = closure.atoms;
  let changed = false;
  for (;;) {
    // Each name's readers: the parts (by atom and index) and atoms whose graphs read it.
    const readers = new Map<string, Set<string>>();
    const read = (name: string, by: string) => {
      let r = readers.get(name);
      if (r === undefined) {
        r = new Set();
        readers.set(name, r);
      }
      r.add(by);
    };
    atoms.forEach((a, ai) => {
      if (a.parts === undefined) for (const n of freeNamesOf(a.graph)) read(n, `${ai}`);
      else
        a.parts.forEach((p, pi) => {
          for (const n of freeNamesOf(p.graph)) read(n, `${ai}:${pi}`);
        });
    });
    const kinds = valueKinds(atoms);
    const unread = (n: string, self: string) =>
      !keep.has(n) && [...(readers.get(n) ?? [])].every((r) => r === self);
    let gone = false;
    const next = atoms.map((a, ai) => {
      if (a.parts === undefined) return a;
      let edited = false;
      const parts = a.parts.flatMap((p, pi): ModulePart[] => {
        const self = `${ai}:${pi}`;
        // R's bindings, declared without a value (`let a, b;`): only those something reads.
        const header = bareLet(p);
        if (header !== undefined) {
          const left = header.filter((n) => !unread(n, self));
          if (left.length === header.length) return [p];
          edited = true;
          return left.length === 0
            ? []
            : [{ ...p, declares: left, graph: liftAtom(`let ${left.join(", ")};`) }];
        }
        const droppable =
          p.kept !== true &&
          (p.kind === "function" || p.inert === true || makesOnly(p.graph, kinds));
        const names = [...p.declares, ...writtenFreeNames(p.graph)];
        if (!droppable || names.length === 0 || !names.every((n) => unread(n, self))) return [p];
        edited = true;
        return [];
      });
      if (edited) gone = true;
      return edited ? { ...a, parts } : a;
    });
    if (!gone) break;
    atoms = next;
    changed = true;
  }
  return changed ? { ...closure, atoms } : closure;
}

/** The names a part declares without a value and does nothing else (`let a, b;`); else undefined. */
function bareLet(p: ModulePart): readonly string[] | undefined {
  if (p.kind !== "statement" || p.declares.length === 0) return undefined;
  const [only, ...rest] = p.graph.nodes;
  return rest.length === 0 &&
    only?.kind === "op" &&
    only.inputs.length === 0 &&
    only.label === `declares:${JSON.stringify(p.declares)}`
    ? p.declares
    : undefined;
}

/**
 * Whether running a statement only makes values and binds them: literals, reads of names,
 * functions and arrows, a class that runs nothing as it is made (no static field or block), object
 * and array literals of these, `void` of one, and `new RegExp(…)` of literals (a regular expression
 * literal, as the lift reads one). Also `typeof` of one, a strict comparison of two (`str.ne`, `f64.eq`, `bool.ne` where `byMeaning` typed it), and a select
 * between them (`typeof atob !== "undefined" ? f : g`, b2a's); and `new` of a constructor that runs
 * no code of the program and cannot throw on what it is given: `TextEncoder`, `Map`, `Set`,
 * `WeakMap` or `WeakSet` with no argument, a typed array or `ArrayBuffer` with none or a
 * non-negative integer literal under 2^24 (`new TextEncoder()`, pure-xxhash's). Nothing it does is a
 * call, a spread or a member read, which could run code; reading a name the program read as it
 * loaded did not throw there either.
 */
function makesOnly(
  g: DucGraph,
  kinds: ReadonlyMap<string, ValueKind> = new Map(),
  captured: readonly (ValueKind | undefined)[] = [],
): boolean {
  if (g.branches !== undefined && g.branches.length > 0) return false;
  const made = new Map<string, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) made.set(v as string, n);
  const kindOf = (v: string | undefined): ValueKind | undefined =>
    valueKind(made, v, kinds, captured);
  // A closure handed to a method that calls it: its body is checked as the statement's own.
  const callback = (v: string | undefined): boolean => {
    const c = made.get(v ?? "");
    if (c?.kind !== "op" || c.label !== "closure" || c.closure === undefined) return false;
    return makesOnly(
      c.closure,
      kinds,
      c.inputs.map((i) => kindOf(i as string)),
    );
  };
  return g.nodes.every((n) => {
    if (n.kind === "literal-source" || n.kind === "diamond-source") return true;
    // A closure's own parameters and what it captures: values, read.
    if (n.kind === "param-source") return true;
    if (n.kind === "op" && n.region === undefined && n.loop === undefined) {
      const label = n.label ?? "";
      // A spread of a value known to be an array, a Map or Set, or one of their iterators, as the
      // language defines iterating them: it runs no code of the program.
      if (label === "...") return kindOf(n.inputs[0] as string) !== undefined;
      // A method read off a receiver of a known kind, called below; or a property of a standard
      // global, read (`Number.MAX_SAFE_INTEGER`, semver-ts's).
      if (/^\.[A-Za-z_$][\w$]*$/.test(label)) {
        const receiver = made.get(n.inputs[0] as string);
        if (
          receiver?.kind === "diamond-source" &&
          READABLE_GLOBALS.has(receiver.diamond?.symbol ?? "")
        )
          return true;
        const kind = kindOf(n.inputs[0] as string);
        return kind !== undefined && METHODS[kind].has(label.slice(1));
      }
      if (label === "CallExpression") {
        const callee = made.get(n.inputs[0] as string);
        const method = callee?.label?.slice(1) ?? "";
        const kind = kindOf(callee?.inputs[0] as string);
        if (callee?.kind !== "op" || kind === undefined || !METHODS[kind].has(method)) return false;
        // The inputs: the callee, the arguments, and last the order the lift keeps.
        const args = n.inputs.slice(1, -1) as string[];
        if (CALLING.has(method)) return args.length === 1 && callback(args[0]);
        if (method === "concat") return args.every((a) => kindOf(a) === "array");
        if (method === "slice") return args.every((a) => made.get(a)?.kind === "literal-source");
        return true;
      }
      // `!`, `||` and `&&`, as the lift or `byMeaning` writes them: ToBoolean runs no code.
      if (/^(js|bool)\.(not|or|and)$/.test(label)) return true;
    }
    if (n.kind === "sel") return n.region === undefined && n.loop === undefined;
    if (n.kind !== "op" || n.region !== undefined || n.loop !== undefined) return false;
    const label = n.label ?? "";
    if (label.startsWith("declares:") || label === "js.void" || label === "ArrayLiteral")
      return true;
    // An assignment to a name (`crc32 = l`): binds, runs nothing.
    if (label === "binding=") return made.get(n.inputs[0] as string)?.kind === "diamond-source";
    if (label === "closure" || label === "async closure" || label === "function")
      return n.closure !== undefined;
    if (label.startsWith("object:")) return /^object:\[("[^"]*",?)*\]$/.test(label);
    if (label.startsWith("class:")) {
      const entries = JSON.parse(label.slice("class:".length)) as unknown[][];
      return !entries.some((e) => e[0] === "block" || (e[0] === "field" && e[2] === true));
    }
    if (label === "NewExpression") {
      const callee = made.get(n.inputs[0] as string);
      if (callee?.kind !== "diamond-source") return false;
      const symbol = callee.diamond?.symbol ?? "";
      const args = n.inputs.slice(1).map((v) => made.get(v as string));
      if (symbol === "RegExp") return args.every((a) => a?.kind === "literal-source");
      if (NEW_WITHOUT_ARGUMENTS.has(symbol)) return args.length === 0;
      if (SIZED.has(symbol)) {
        if (args.length === 0) return true;
        const [size] = args;
        // A literal's label is its text: a decimal integer here (`256`).
        const text = size?.kind === "literal-source" ? (size.label ?? "") : "";
        return args.length === 1 && /^\d{1,7}$/.test(text) && Number(text) < 2 ** 24;
      }
      return false;
    }
    if (
      label === "js.typeof" ||
      label === "js.strict_eq" ||
      label === "js.strict_ne" ||
      /^(str|f64|bool)\.(eq|ne)$/.test(label)
    )
      return true;
    return false;
  });
}

/**
 * What a value is known to be, where the language alone defines what reading, iterating and the
 * methods of METHODS do on it: an array, a Map or Set, or an iterator of one (#1667, the unread
 * bindings of 17:40).
 */
type ValueKind = "array" | "map" | "set" | "iterator";

/** The methods makesOnly takes on each kind: none runs code of the program but a callback. */
const METHODS: Record<ValueKind, ReadonlySet<string>> = {
  array: new Set([
    "filter",
    "map",
    "flatMap",
    "some",
    "every",
    "find",
    "findIndex",
    "includes",
    "indexOf",
    "slice",
    "concat",
    "keys",
    "values",
    "entries",
  ]),
  map: new Set(["keys", "values", "entries", "has", "get"]),
  set: new Set(["keys", "values", "entries", "has"]),
  iterator: new Set(),
};

/** Of METHODS, those that call the function they are given (a closure makesOnly checks). */
const CALLING = new Set(["filter", "map", "flatMap", "some", "every", "find", "findIndex"]);

/** Standard globals whose properties makesOnly reads (`Number.MAX_SAFE_INTEGER`): data, no getter. */
const READABLE_GLOBALS = new Set(["Number", "Math"]);

/** The kind of a value of a graph (`made` maps a value to the node that makes it), if known. */
function valueKind(
  made: ReadonlyMap<string, DucNode>,
  v: string | undefined,
  kinds: ReadonlyMap<string, ValueKind>,
  captured: readonly (ValueKind | undefined)[] = [],
): ValueKind | undefined {
  const n = made.get(v ?? "");
  if (n === undefined) return undefined;
  if (n.kind === "diamond-source") return kinds.get(n.diamond?.symbol ?? "");
  if (n.kind === "param-source")
    return (n.origin as { kind?: string } | undefined)?.kind === "Capture"
      ? captured[Number(n.label)]
      : undefined;
  if (n.kind !== "op") return undefined;
  if (n.label === "ArrayLiteral") return "array";
  if (n.label === "NewExpression") {
    const symbol = made.get(n.inputs[0] as string)?.diamond?.symbol;
    return symbol === "Map" ? "map" : symbol === "Set" ? "set" : undefined;
  }
  if (n.label === "CallExpression") {
    const callee = made.get(n.inputs[0] as string);
    const method = callee?.label?.slice(1) ?? "";
    const kind = valueKind(made, callee?.inputs[0] as string, kinds, captured);
    if (kind === undefined || !METHODS[kind].has(method)) return undefined;
    if (method === "keys" || method === "values" || method === "entries") return "iterator";
    if (kind === "array" && ["filter", "map", "flatMap", "slice", "concat"].includes(method))
      return "array";
  }
  return undefined;
}

/**
 * The kinds of the names module parts bind once (`const X = [...]`, `const M = new Map(…)`): a part
 * that declares one name, whose value is of a known kind, and which no other part or atom writes.
 * What made the value ran as the program loaded; whatever it was given, it made one of these.
 */
function valueKinds(atoms: readonly ClosureAtom[]): Map<string, ValueKind> {
  const written = new Map<string, number>();
  const graphs = atoms.flatMap((a) =>
    a.parts === undefined ? [a.graph] : a.parts.map((p) => p.graph),
  );
  for (const g of graphs)
    for (const n of writtenFreeNames(g)) written.set(n, (written.get(n) ?? 0) + 1);
  const kinds = new Map<string, ValueKind>();
  for (let round = 0; round < 8; round++) {
    let more = false;
    for (const a of atoms)
      for (const p of a.parts ?? []) {
        const [name, ...rest] = p.declares;
        if (name === undefined || rest.length > 0 || kinds.has(name) || written.has(name)) continue;
        const made = new Map<string, DucNode>();
        for (const n of p.graph.nodes) for (const v of n.outputs) made.set(v as string, n);
        const decl = p.graph.nodes.find((n) => n.label === `declares:${JSON.stringify([name])}`);
        const kind = valueKind(made, decl?.inputs[0] as string | undefined, kinds);
        if (kind !== undefined && kind !== "iterator") {
          kinds.set(name, kind);
          more = true;
        }
      }
    if (!more) break;
  }
  return kinds;
}

/** Constructors makesOnly takes with no argument: each makes an empty object and runs nothing else. */
const NEW_WITHOUT_ARGUMENTS = new Set(["TextEncoder", "Map", "Set", "WeakMap", "WeakSet"]);

/** Constructors makesOnly takes with no argument or one small non-negative integer: a buffer of it. */
const SIZED = new Set([
  "ArrayBuffer",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);

/** An atom's graphs: its own, or its parts' (a module stored as its statements, #1958). */
const graphsOf = (a: ClosureAtom): readonly DucGraph[] =>
  a.parts !== undefined ? a.parts.map((p) => p.graph) : [a.graph];

/**
 * What a closure reaches beyond the language (#2348), for the provenance a team reads: each global
 * its graphs read that is not one of ECMAScript's own (a host global: `TextEncoder`, `process`,
 * `Buffer`), or that is one labelled nondeterministic or with a capability (`Date`,
 * `Math.random`), written by its name, or by `name.member` for a labelled member. Sorted; empty for
 * a closure that reads none.
 */
export function closureReaches(closure: GraphClosure): string[] {
  const out = new Set<string>();
  for (const a of closure.atoms)
    for (const g of graphsOf(a))
      for (const use of primitiveReport(g, NODE).uses) {
        const own = ECMASCRIPT.primitives[use.symbol];
        if (own === undefined || own.capability !== undefined || own.nondeterministic) {
          out.add(use.symbol);
          continue;
        }
        for (const m of use.members) {
          const labels = own.members?.[m];
          if (labels?.capability !== undefined || labels?.nondeterministic)
            out.add(`${use.symbol}.${m}`);
        }
      }
  return [...out].sort();
}

/**
 * The free names a module of its own's functions write (#2128), which they may do once its block has
 * ended: a function statement's own writes, and those of each function its statements make. A write
 * a statement makes as the block runs is not one.
 */
const laterWrites = (a: ClosureAtom): string[] =>
  (a.parts ?? [{ kind: "statement" as const, graph: a.graph }]).flatMap((p) =>
    p.kind === "function"
      ? writtenFreeNames(p.graph)
      : p.graph.nodes.flatMap((n) => (n.closure !== undefined ? writtenFreeNames(n.closure) : [])),
  );

/** What a free name an atom reads from a module of its own is (#1832): a binding, or its exports. */
export type ClosureRead =
  | { readonly binding: { readonly module: string; readonly name: string } }
  | { readonly exports: { readonly module: string } };

const readModule = (r: ClosureRead): string =>
  "binding" in r ? r.binding.module : r.exports.module;

/**
 * A record's entry for a source's name, its own only: a name that is an `Object.prototype` member
 * (`toString`, `constructor`) is not found on the prototype (#1667).
 */
const own = <T>(record: Readonly<Record<string, T>> | undefined, name: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, name) ? record[name] : undefined;

/** A record's entry written as its own property: a name `__proto__` does not set its prototype (#1667). */
const put = <T>(record: Record<string, T>, name: string, value: T): void => {
  Object.defineProperty(record, name, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
};

/**
 * What an ES module's import reads (#1882), resolved through the exporters' records: a module's own
 * binding; a CommonJS module's `module.exports`, or a member of it; or a namespace, each name it
 * exports and what that reads. An import reads only a binding that does not change once its module
 * has run (the shave leaves an import of one that does out), so its value read once its module has
 * run is the binding's.
 */
export type ModuleRead =
  | { readonly binding: { readonly module: string; readonly name: string } }
  | { readonly exports: { readonly module: string; readonly name?: string } }
  | { readonly namespace: Readonly<Record<string, ModuleRead>> }
  /** A Node built-in's module object (`default`), or a member of it (#2128). */
  | { readonly host: { readonly module: string; readonly name: string } };

/**
 * A closure: its atoms, each after the atoms it references, and the names it exports (its roots,
 * or names a root module declares).
 */
export interface GraphClosure {
  readonly atoms: readonly ClosureAtom[];
  readonly exports: readonly string[];
  /** The exports' types, by name, where an atom's own signature does not give them. */
  readonly signatures?: Readonly<Record<string, EmitSignature>>;
  /**
   * The exports' declarations records, by name (DEC-CONTRACT-DECLARATIONS-001): the TypeScript
   * backend writes their declarations once above the file and each export's surface from its
   * record's signature, in place of its contract's.
   */
  readonly declarations?: Readonly<Record<string, DeclarationsRecord>>;
  /**
   * The statics its raised C and C++ atoms read through `__ykStatic`, by key: their units' (their
   * records', DEC-DUC-C-UNIT-RECORD-001) and the C library's (#1652). For the native lowering.
   */
  readonly statics?: ReadonlyMap<string, StaticDef>;
}

/**
 * The functions of a closure that an emit writes as functions of the file, each by its name there,
 * with its stored graph and contract's types: what the written TypeScript is lifted back against
 * (#2348, `liftBack`). A function atom, and a function statement of a module stored as its
 * statements; a definition its module binds is written as that module's statement, not on its own.
 */
export function storedFunctions(closure: GraphClosure): {
  name: string;
  graph: DucGraph;
  meaning?: Signature;
  reads?: Record<string, string>;
  names?: Readonly<Record<string, string>>;
  older?: true;
  bound?: true;
}[] & {
  readonly statements: readonly { name: string; graph: DucGraph; meaning?: Signature }[];
} {
  const out: {
    name: string;
    graph: DucGraph;
    meaning?: Signature;
    reads?: Record<string, string>;
    names?: Readonly<Record<string, string>>;
    older?: true;
    bound?: true;
  }[] = [];
  const add = (
    name: string | undefined,
    graph: DucGraph,
    meaning: Signature | undefined,
    own?: ClosureAtom["reads"],
    names?: ClosureAtom["names"],
    older?: true,
    bound?: true,
  ): void => {
    if (name === undefined) return;
    const reads = importReads(closure, graph, own);
    out.push({
      name,
      graph,
      ...(bound === true ? { bound } : {}),
      ...(meaning !== undefined ? { meaning } : {}),
      ...(Object.keys(reads).length > 0 ? { reads } : {}),
      ...(names !== undefined ? { names } : {}),
      ...(older || storedAtOlderFormat(graph) ? { older: true as const } : {}),
    });
  };
  for (const a of closure.atoms) {
    // A definition its module binds is written as that module's statement; where that statement
    // writes it as a function (`const md5 = (bytes) => {…}`), the function is checked as stored,
    // with its contract's types (#2348, lane:core 12-30 11:21; lane:c's detailedDiff at 12:00).
    if (a.binding !== undefined) {
      add(a.binding.name, a.graph, a.meaning, a.reads, a.names, a.older, true);
      continue;
    }
    if (a.parts !== undefined) {
      for (const p of a.parts)
        if (p.kind === "function" && p.declares.length === 1)
          add(p.declares[0], p.graph, p.meaning, undefined, p.names, p.older);
      continue;
    }
    if (a.module !== undefined || moduleDeclares(a) !== undefined) continue;
    add(a.name, a.graph, a.meaning, a.reads, a.names, a.older);
  }
  // And, carried on the list, the statements of a module stored as its statements that bind one
  // name each, stored at the current graph format: what statementsLiftBack checks a written
  // statement against (the steward, #1667 01-02 03:30). Carried on the list so that every caller
  // that passes it to readableText checks the same, the emit, the fetch and the seed's texts alike.
  const statements: { name: string; graph: DucGraph; meaning?: Signature }[] = [];
  for (const a of closure.atoms)
    for (const p of a.parts ?? [])
      if (
        p.kind === "statement" &&
        p.declares.length === 1 &&
        a.older !== true &&
        p.older !== true &&
        !storedAtOlderFormat(p.graph)
      )
        statements.push({
          name: p.declares[0] as string,
          graph: p.graph,
          ...(p.meaning !== undefined ? { meaning: p.meaning } : {}),
        });
  return Object.assign(out, { statements });
}

/**
 * The names a function reads from a module (#2348, `liftBack`), as its record (`reads`) or an ES
 * module of the closure that imports them links them: each keyed by the emitter's read of it
 * (`<module>.b.<name>`, `<module>.exports`, `<module>.exports.<name>`), to the local name the
 * stored graph reads.
 */
function importReads(
  closure: GraphClosure,
  graph: DucGraph,
  own: ClosureAtom["reads"],
): Record<string, string> {
  const out: Record<string, string> = {};
  // An atom defined outside a module that reads the module's names (#1832): its own record.
  for (const [local, read] of Object.entries(own ?? {}))
    out[
      "binding" in read
        ? `${read.binding.module}.b.${read.binding.name}`
        : `${read.exports.module}.exports`
    ] = local;
  const visit = (g: DucGraph): void => {
    for (const n of g.nodes) {
      const { reason, symbol, spec } = n.diamond ?? {};
      if (reason === "free-identifier" && symbol !== undefined && spec !== undefined)
        for (const m of closure.atoms) {
          if (m.specHash !== spec) continue;
          const read = m.module?.imports?.find((i) => i.local === symbol)?.read;
          if (read === undefined) continue;
          if ("binding" in read) out[`${read.binding.module}.b.${read.binding.name}`] = symbol;
          else if ("exports" in read)
            out[
              read.exports.name === undefined
                ? `${read.exports.module}.exports`
                : `${read.exports.module}.exports.${read.exports.name}`
            ] = symbol;
        }
      if (n.closure !== undefined) visit(n.closure);
    }
  };
  visit(graph);
  return out;
}

/** The names a module atom declares, or undefined for a function atom. */
export const moduleDeclares = (a: ClosureAtom): readonly string[] | undefined =>
  declaredNamesOf(a.graph);

/** Each name the closure binds, to the atom that binds it: a function's name, a module's names. */
function bindings(closure: GraphClosure): Map<string, ClosureAtom> {
  const out = new Map<string, ClosureAtom>();
  for (const a of closure.atoms) for (const n of moduleDeclares(a) ?? [a.name]) out.set(n, a);
  return out;
}

/** A file a backend writes, by its path relative to the output directory. */
export interface EmittedFile {
  readonly path: string;
  readonly contents: string | Uint8Array;
  /**
   * TypeScript's: the closure the text is written from, R's (exports as bindings) where R was
   * taken (#2348). Its functions are what the text lifts back to (`storedFunctions`, `liftBack`).
   */
  readonly from?: GraphClosure;
  /**
   * TypeScript's, where a root's declarations record wrote its surface: the text as its contracts
   * type it. Written in its place where the body does not type-check against the declared signature
   * (DEC-CONTRACT-DECLARATIONS-001 point 6).
   */
  readonly undeclared?: string;
}

export const EMIT_TARGETS = [
  "ts",
  "llvm",
  "native",
  "wasm-gc",
  "jvm",
  "python",
  "go",
  "rust",
] as const;
export type EmitTarget = (typeof EMIT_TARGETS)[number];

export interface BackendOptions {
  /** The library's name: the base of the files written. Default: `closure`. */
  readonly name?: string;
  /** For `native`: the target (a key of NATIVE_TARGETS). Default: x86_64-linux. */
  readonly nativeTarget?: string;
  /**
   * For `native`: `obj` stops at the relocatable objects (the closure's and the runtime's), for the
   * caller to link into its own program; the default links them into one relocatable object.
   */
  readonly emit?: "obj" | "linked";
  /**
   * For `ts`, a probe's emit (#2022 rule 7): each function an atom's graph makes carries its origin
   * in a non-enumerable `__yakccNode` property, `<atom>:<node path>`, so a function a run gives back
   * is found in the closure. Not for code anyone keeps.
   */
  readonly tagFunctions?: boolean;
}

/** A backend: a closure lowered to files. A construct the backend cannot lower is refused. */
export interface GraphBackend {
  readonly target: EmitTarget;
  lower(closure: GraphClosure, options?: BackendOptions): readonly EmittedFile[];
}

/** A closure a backend refuses, with the reason. */
export class ClosureEmitError extends Error {
  constructor(
    readonly target: EmitTarget,
    message: string,
  ) {
    super(`${target}: ${message}`);
    this.name = "ClosureEmitError";
  }
}

/** Checks a closure is well formed: names unique and identifiers, exports among its atoms. */
function checked(target: EmitTarget, closure: GraphClosure): GraphClosure {
  const names = new Set<string>();
  for (const a of closure.atoms) {
    // A host's global is read where the program runs: only a JavaScript host has it to give.
    if (target !== "ts" && a.globals !== undefined && a.globals.length > 0)
      throw new ClosureEmitError(
        target,
        `${a.name} reads ${a.globals.map((g) => JSON.stringify(g)).join(", ")}, its host's global, which ${target} has no host to give`,
      );
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(a.name))
      throw new ClosureEmitError(target, `the atom name ${JSON.stringify(a.name)} is not a name`);
    if (names.has(a.name))
      throw new ClosureEmitError(target, `two atoms of the closure are named ${a.name}`);
    names.add(a.name);
  }
  // A module of its own binds its names in its own scope: only an export reads them.
  const bound = new Set<string>();
  const own = new Set<string>();
  for (const a of closure.atoms) {
    if (a.module !== undefined) {
      for (const n of moduleDeclares(a) ?? []) own.add(n);
      for (const n of Object.keys(a.module.exports ?? {})) own.add(n);
      // An ES import is read once its exporter has run (#2128): a binding a function of the
      // exporter assigns later is not read live yet.
      for (const i of a.module.imports ?? []) {
        if (!("binding" in i.read)) continue;
        const { module, name } = i.read.binding;
        const m = closure.atoms.find((b) => b.name === module);
        if (m !== undefined && (cellHeld(m.graph, name) || laterWrites(m).includes(name)))
          throw new ClosureEmitError(
            target,
            `${a.name} imports ${name} of ${module}, which a function of that module assigns: an import of it is not read live yet`,
          );
      }
      continue;
    }
    if (a.binding !== undefined && !names.has(a.binding.module))
      throw new ClosureEmitError(
        target,
        `${a.name} is bound by ${a.binding.module}, not in the closure`,
      );
    for (const [n, r] of Object.entries(a.reads ?? {})) {
      const m = closure.atoms.find((b) => b.name === readModule(r));
      if (m?.module === undefined)
        throw new ClosureEmitError(
          target,
          `${a.name} reads ${n} from ${readModule(r)}, which is not a module of the closure`,
        );
      if (!("binding" in r)) continue;
      // Its module's `require` (#2128): a function of a CommonJS module, defined outside it, calls
      // the module's own. Only a loader has one to give; the other targets refuse it.
      if (r.binding.name === "require" && !(moduleDeclares(m) ?? []).includes("require")) {
        if (target !== "ts")
          throw new ClosureEmitError(
            target,
            `${a.name} calls the require of ${r.binding.module}, which only a JavaScript host's loader gives`,
          );
        continue;
      }
      if (!(moduleDeclares(m) ?? []).includes(r.binding.name))
        throw new ClosureEmitError(
          target,
          `${a.name} reads ${n} as ${r.binding.name} of ${r.binding.module}, which does not bind it`,
        );
      // A name a closure of the module assigns is held in a cell: what the module gives for it is
      // its value when the module ran, not the cell, so a read from outside would be stale. The
      // backends that read it live (withCells) take it; the others refuse it.
      if (cellHeld(m.graph, r.binding.name) && !(LIVE_CELLS.has(target) && cellsLive(m, target)))
        throw new ClosureEmitError(
          target,
          `${a.name} reads ${n} of ${r.binding.module}, which a function of that module assigns: read from outside the module, it is not read live yet`,
        );
    }
    for (const n of moduleDeclares(a) ?? [a.name]) {
      if (bound.has(n)) throw new ClosureEmitError(target, `two atoms of the closure bind ${n}`);
      bound.add(n);
    }
  }
  for (const e of closure.exports)
    if (!bound.has(e) && !own.has(e))
      throw new ClosureEmitError(target, `the export ${e} is not in the closure`);
  return LIVE_CELLS.has(target) ? withCells(closure, target) : closure;
}

/**
 * A function type's annotation, from the contract's signature, for a root read off its module's
 * object (`const filetypename: (bytes: …) => string = M.b.filetypename`), so the export states its
 * declared surface as a function declaration would (#1667); none without a signature.
 */
export function functionTypeOf(signature: EmitSignature | undefined): string {
  if (signature === undefined || signature.output === undefined) return "";
  const kept = keptTypeNames(signature);
  const params = signature.inputs.map((t, i) => {
    const name = signature.names?.[i];
    const q = signature.optional?.[i] === true ? "?" : "";
    return `${name !== undefined && /^[A-Za-z_$][\w$]*$/.test(name) ? name : `a${i}`}${q}: ${declaredTypeScript(t, false, kept)}`;
  });
  return `: ${signature.typeParameters ?? ""}(${params.join(", ")}) => ${declaredTypeScript(signature.output, false, kept)}`;
}

/** The backends that read a module's cell-held names live from outside it (#2022). */
const LIVE_CELLS: ReadonlySet<EmitTarget> = new Set(["ts", "llvm", "native"]);

/**
 * Whether a module's cell-held names can be read live from outside it: a module of its own stored
 * as one statement, whose declared values only its loader's getters (TypeScript) or its bindings
 * (native) give out, an ES module's namespace too (#2128), which native links itself. A module stored
 * as its statements reads its names across them: it is not rewritten.
 */
const cellsLive = (m: ClosureAtom, target: EmitTarget): boolean =>
  m.module !== undefined &&
  m.parts === undefined &&
  (m.module.esm === undefined || target === "ts");

/**
 * The closure with each module's cell-held names that the closure reads from outside it bound to
 * their cells (#2022): the module's declared value for such a name is the cell, not the value read
 * from it when the module ends, and `cells` names them, for a read from outside to read the cell's
 * value where it is read. Only the emitted copy changes: the stored graph and its identity do not.
 */
function withCells(closure: GraphClosure, target: EmitTarget): GraphClosure {
  const read = bindingReads(closure);
  let changed = false;
  const atoms = closure.atoms.map((m) => {
    if (!cellsLive(m, target)) return m;
    const names = [...(read.get(m.name) ?? [])].filter((n) => cellHeld(m.graph, n)).sort();
    if (names.length === 0) return m;
    changed = true;
    return { ...m, graph: boundToCells(m.graph, names), cells: names };
  });
  return changed ? { ...closure, atoms } : closure;
}

/** A module statement's graph with each of `names` declared as its cell, not the cell's value. */
function boundToCells(g: DucGraph, names: readonly string[]): DucGraph {
  const declared = declaredNamesOf(g) ?? [];
  const producer = new Map<string, DucGraph["nodes"][number]>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const declares = producer.get(g.obs[0] as string);
  if (declares === undefined) return g;
  const inputs = declares.inputs.map((v, k) => {
    if (!names.includes(declared[k] as string)) return v;
    // cellHeld held: the value is `.value` of the cell object.
    return producer.get(v)?.inputs[0] ?? v;
  });
  return {
    ...g,
    nodes: g.nodes.map((n) => (n === declares ? { ...n, inputs } : n)),
  };
}

/**
 * Whether a module statement's declared name is held in a cell (the lifter's `{ value }` object,
 * for a binding a closure reads or assigns) that a function the module makes writes: its declared
 * value is the cell's value read when the module ends, which that function may change later. A cell
 * only the module's own statements write holds, when they end, the value it keeps (#2128).
 */
function cellHeld(g: DucGraph, name: string): boolean {
  const k = (declaredNamesOf(g) ?? []).indexOf(name);
  if (k < 0) return false;
  const producer = new Map<string, DucGraph["nodes"][number]>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const declares = producer.get(g.obs[0] as string);
  const value = producer.get(declares?.inputs[k] as string);
  const cell = value?.inputs[0] as string;
  return (
    value?.kind === "op" &&
    value.label === ".value" &&
    producer.get(cell)?.label === 'object:["value"]' &&
    writtenInside(g, cell, false)
  );
}

/** Whether a function `g` makes (or `g` itself, `inside` one) writes the cell `cell` (#2128). */
function writtenInside(g: DucGraph, cell: string, inside: boolean): boolean {
  // The cell as each loop's body reads it.
  const same = new Set([cell]);
  for (const n of g.nodes) {
    if (n.loop !== undefined) {
      const offset = n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0);
      n.loop.invariant.forEach((v, j) => {
        if (same.has(n.inputs[offset + j] as string)) same.add(v);
      });
    }
    if (inside && n.kind === "op" && n.label === ".value=" && same.has(n.inputs[0] as string))
      return true;
    const f = n.closure;
    if (
      f !== undefined &&
      n.inputs.some((v, j) => same.has(v) && writtenInside(f, f.values[j] as string, true))
    )
      return true;
  }
  return false;
}

/** Runs an emitter, its refusal as the backend's. */
function refusing<T>(target: EmitTarget, atom: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ClosureEmitError) throw e;
    throw new ClosureEmitError(target, `${atom}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The leaf functions a graph calls (`__ykLoad32`, `__ykStatic`, …), its closures' too. */
function leafCalls(g: DucGraph, out = new Set<string>()): Set<string> {
  for (const n of g.nodes) {
    const s = n.diamond?.symbol;
    if (n.diamond?.reason === "free-identifier" && s !== undefined && isLeafFunction(s)) out.add(s);
    if (n.closure !== undefined) leafCalls(n.closure, out);
  }
  return out;
}

/**
 * A source backend writes a leaf call as a call of its reserved name and defines none: the leaves
 * (memory, statics, the C library's system calls) are the host's, and an emitted file has no host
 * (#1852). A closure that calls one is refused, naming it, as wasm-gc refuses; llvm and native
 * define them.
 */
function noLeaves(
  target: EmitTarget,
  closure: GraphClosure,
  defines: (leaf: string) => boolean = () => false,
): GraphClosure {
  for (const a of closure.atoms) {
    const leaves = [...graphsOf(a).reduce((out, g) => leafCalls(g, out), new Set<string>())]
      .filter((l) => !defines(l))
      .sort();
    if (leaves.length > 0)
      throw new ClosureEmitError(
        target,
        `${a.name} calls the leaf function${leaves.length > 1 ? "s" : ""} ${leaves.join(", ")}, which this backend does not define (emit to llvm or native)`,
      );
  }
  return closure;
}

const baseName = (options: BackendOptions | undefined): string => options?.name ?? "closure";

/**
 * The C leaves a source backend defines (#2130 ask 5): the fixed-width value leaves, which need no
 * host. Each is written into the output as `C_LEAVES_JS` defines it, in its text as tsc builds it
 * (function-texts.ts), as the DUC runtime's primitives are. Memory, statics and the C library's system
 * calls are a host's, and a closure that calls one is still refused.
 */
const definesValueLeaf = (leaf: string): boolean => Object.hasOwn(C_LEAF_TEXTS, leaf);

/** The definitions of the value leaves a closure calls, first in its file; none when it calls none. */
function valueLeavesText(closure: GraphClosure): string | undefined {
  const used = new Set<string>();
  for (const a of closure.atoms) for (const g of graphsOf(a)) leafCalls(g, used);
  return leavesText([...used].filter(definesValueLeaf));
}

/** Each value leaf named, defined from its function's own text; none when none is named. */
function leavesText(names: readonly string[]): string | undefined {
  const defined = [...names].sort().map((n) => `const ${n} = ${C_LEAF_TEXTS[n]};`);
  return defined.length > 0
    ? ["// The C value leaves this closure calls (#2130 ask 5).", ...defined].join("\n")
    : undefined;
}

/**
 * The definitions of the C value leaves a TypeScript text calls and does not declare, as
 * `valueLeavesText` writes them; none when it calls none. For a closure served as text, not as
 * graphs: a raised C root's source in the commons' catalog (#2130).
 */
export function cValueLeavesFor(source: string): string | undefined {
  const used = new Set(source.match(/\b__yk[A-Za-z0-9_]+(?=\s*\()/g) ?? []);
  return leavesText(
    [...used].filter(
      (n) =>
        definesValueLeaf(n) && !new RegExp(`\\b(const|let|var|function)\\s+${n}\\b`).test(source),
    ),
  );
}

const MEMORY_LEAVES: ReadonlySet<string> = new Set(C_MEMORY_LEAVES);

/** The C leaves the TypeScript backend defines: the value leaves, and memory with its statics. */
const definesCLeaf = (leaf: string): boolean => definesValueLeaf(leaf) || MEMORY_LEAVES.has(leaf);

/** A value as a JavaScript literal: JSON's, with a bigint as `123n` (a static's 64-bit values). */
function literal(v: unknown): string {
  if (typeof v === "bigint") return `${v}n`;
  if (Array.isArray(v)) return `[${v.map(literal).join(", ")}]`;
  if (v !== null && typeof v === "object")
    return `{ ${Object.entries(v)
      .map(([k, x]) => `${JSON.stringify(k)}: ${literal(x)}`)
      .join(", ")} }`;
  return JSON.stringify(v);
}

/**
 * The C memory a closure reads and writes (#2130 ask 5): `createCMemory`, the model the evidence
 * runs C atoms on, written from its own text, the memory leaves the closure calls taken from it,
 * and each static it reads defined in it, with the functions their initializers name. None when it
 * calls no memory leaf. What the C library's startup sets (`__libc`, the thread pointer) is not
 * there without that startup, which this backend does not run: such a closure is refused.
 */
function memoryText(closure: GraphClosure): string | undefined {
  const used = new Set<string>();
  for (const a of closure.atoms) for (const g of graphsOf(a)) leafCalls(g, used);
  const memory = [...used].filter((l) => MEMORY_LEAVES.has(l)).sort();
  if (memory.length === 0) return undefined;
  const statics = closure.statics ?? new Map<string, StaticDef>();
  const keys = [
    ...new Set(closure.atoms.flatMap((a) => graphsOf(a).flatMap((g) => staticKeys(g)))),
  ];
  for (let i = 0; i < keys.length; i++)
    for (const item of statics.get(keys[i] as string)?.init ?? [])
      if ("static" in item && !keys.includes(item.static)) keys.push(item.static);
  if (keys.includes("__libc") || used.has("__yk_tp"))
    throw new ClosureEmitError(
      "ts",
      "the closure reads what the C library's startup sets (__libc, the thread pointer), which this backend does not run (emit to llvm or native)",
    );
  const missing = keys.filter((k) => !statics.has(k)).sort();
  if (missing.length > 0)
    throw new ClosureEmitError(
      "ts",
      `the static${missing.length > 1 ? "s" : ""} ${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no definition in the closure's units`,
    );
  const names = new Set(closure.atoms.map((a) => a.name));
  const taken = ["ykBytes", "ykRead"].filter((n) => names.has(n));
  if (taken.length > 0)
    throw new ClosureEmitError(
      "ts",
      `the closure defines ${taken.join(", ")}, the names its memory's helpers are written under`,
    );
  const fns = new Set<string>();
  for (const k of keys)
    for (const item of statics.get(k)?.init ?? []) if ("fn" in item) fns.add(item.fn);
  const unknown = [...fns].filter((f) => !names.has(f)).sort();
  if (unknown.length > 0)
    throw new ClosureEmitError(
      "ts",
      `a static's initializer names ${unknown.join(", ")}, which the closure does not define`,
    );
  return [
    "// The C memory this closure reads and writes, and its statics (#2130 ask 5).",
    // (In a function of its own: its `process` is the host's where there is one, and the file's
    // own names are not touched.)
    `const __ykMem = ((process) => {\nclass CMemoryTrap extends Error {}\nconst createCMemory = ${C_MEMORY_TEXT};\nreturn createCMemory();\n})(typeof process === "undefined" ? { env: {} } : process);`,
    `const { ${memory.join(", ")} } = __ykMem.leaves;`,
    ...keys
      .sort()
      .map((k) => `__ykMem.defineStatic(${JSON.stringify(k)}, ${literal(statics.get(k))});`),
    ...(fns.size > 0
      ? [`__ykMem.resolveFunctions((name) => ({ ${[...fns].sort().join(", ")} })[name]);`]
      : []),
    // What a caller's bytes are to a C function's pointer parameter: copied in, their address
    // passed; and a result's bytes read back out. (Plain JavaScript, as the rest of this block.)
    "/** Bytes copied into the C memory: their address, for a pointer parameter. */",
    "export const ykBytes = (bytes) => __ykMem.put(bytes);",
    "/** The bytes at an address in the C memory, copied out. */",
    "export const ykRead = (address, length) => __ykMem.get(address, length);",
  ].join("\n");
}

/** TypeScript: one module, each atom a function under its name, the roots exported. */
export const tsClosureBackend: GraphBackend = {
  target: "ts",
  lower(input, options) {
    const records = input.declarations ?? {};
    const { declarations: _, ...bare } = input;
    // The record is checked against the contract when it is stored (assignable both ways at each
    // position), so what is written is the contract's type under its declared names. Types feed no
    // graph: each rewrite proves itself on its text with the annotations erased.
    // Its own keys only: a root named as an `Object.prototype` member (deep-object-diff's
    // `hasOwnProperty`) found the prototype's method here, and the backend called itself forever.
    const declared = input.exports.filter(
      (n) => Object.hasOwn(records, n) && records[n] !== undefined,
    );
    if (declared.length > 0) {
      // The file as its contracts type it first: the names it takes, which a declaration may not.
      const [first] = tsClosureBackend.lower(bare, options);
      const text = typeof first?.contents === "string" ? first.contents : "";
      const taken = new Set<string>(text.match(/[A-Za-z_$][\w$]*/g) ?? []);
      const files = fileDeclarations(
        declared.map((n) => records[n] as DeclarationsRecord),
        taken,
      );
      const signatures: Record<string, EmitSignature> = { ...input.signatures };
      declared.forEach((n, i) => {
        put(signatures, n, files.signatures[i] as EmitSignature);
      });
      const typed: GraphClosure = {
        ...bare,
        // An atom that carries its own signature takes the record's; a module's statement takes
        // it by the name it binds, from `signatures`, and keeps its form.
        atoms: bare.atoms.map((a) =>
          a.signature !== undefined && declared.includes(a.name)
            ? { ...a, signature: signatures[a.name] as EmitSignature }
            : a,
        ),
        signatures,
      };
      return tsClosureBackend
        .lower(typed, options)
        .map((f) =>
          typeof f.contents === "string" && files.text !== ""
            ? { ...f, contents: withPreamble(f.contents, files.text), undeclared: text }
            : f,
        );
    }
    const closure = noLeaves("ts", checked("ts", input), definesCLeaf);
    // Its modules of their own in one scope where nothing can tell (#2124), else each in a loader.
    let contents: string | undefined;
    let from = closure;
    const tag = options?.tagFunctions === true;
    // Flat where nothing can tell (#2348): each module's statements in the file's own scope, no
    // module object; else each module a block; else each in a loader.
    // First with each module's export object as bindings (#2348, DEC-EMIT-EXPORTS-AS-BINDINGS-001),
    // flat: R's graph, checked part by part; where R refuses, the closure as it is. Either way
    // without the parts that make only names nothing reads: a module with no export object (an ES
    // or TypeScript module, pure-xxhash's `encoder`) has them too.
    if (hoistable(closure))
      try {
        const rewritten = withoutUnread(exportsAsBindings(closure));
        if (rewritten !== closure) {
          contents = tsClosureText(rewritten, true, tag, true);
          from = rewritten;
        }
      } catch (e) {
        if (!(e instanceof ExportsBindingsRefusal || e instanceof ClosureEmitError)) throw e;
      }
    // Where R refuses (an ES module), without the parts that make only names nothing reads, every
    // name a module's imports or exports name counted read (pure-xxhash's `encoder`, #2348).
    const esNames = contents === undefined ? esModuleNames(closure) : undefined;
    const pruned = esNames !== undefined ? withoutUnread(closure, esNames) : closure;
    if (hoistable(closure) && contents === undefined)
      for (const flat of [true, false]) {
        try {
          contents = tsClosureText(pruned, true, tag, flat);
          from = pruned;
          break;
        } catch (e) {
          if (!(e instanceof ClosureEmitError)) throw e;
        }
      }
    const text = contents ?? tsClosureText(closure, false, tag);
    const blocks = [valueLeavesText(closure), memoryText(closure)].filter(
      (b): b is string => b !== undefined,
    );
    return [
      {
        path: `${baseName(options)}.ts`,
        contents: blocks.length === 0 ? text : withPreamble(text, blocks.join("\n")),
        from,
      },
    ];
  },
};

/** A file with a block written after its imports, before everything else. */
function withPreamble(text: string, block: string): string {
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && /^import\s/.test(lines[i] as string)) i++;
  const head = lines.slice(0, i);
  const rest = lines.slice(i).join("\n").replace(/^\n+/, "");
  return [...head, ...(head.length > 0 ? [""] : []), block, "", rest].join("\n");
}

/**
 * Every name an ES closure's module records name (#2348): each import's local and what it reads,
 * each export's name and local, for withoutUnread to keep. Undefined where a name could be read
 * that no record names: a module re-exported whole (`export *`), a namespace read, a module stored
 * whole, a name read from outside its module, or a module with no ES record (R's, not this).
 */
function esModuleNames(closure: GraphClosure): Set<string> | undefined {
  const modules = closure.atoms.filter((a) => a.module !== undefined);
  if (modules.length === 0) return undefined;
  const names = new Set<string>();
  let refused = false;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k === "namespace") refused = true;
        if ((k === "name" || k === "local") && typeof x === "string") names.add(x);
        walk(x);
      }
    }
  };
  for (const a of modules) {
    const m = a.module as NonNullable<ClosureAtom["module"]>;
    if (a.parts === undefined || m.esm === undefined || m.esm.stars.length > 0) return undefined;
    for (const [name, e] of Object.entries(m.esm.exports)) {
      names.add(name);
      walk(e);
    }
    walk(m.esm.imports);
    for (const local of Object.keys(m.esm.imports)) names.add(local);
    walk(m.imports ?? []);
    if (m.exports !== undefined)
      for (const [name, e] of Object.entries(m.exports)) {
        names.add(name);
        walk(e);
      }
  }
  for (const a of closure.atoms) {
    if (a.reads !== undefined && Object.keys(a.reads).length > 0) return undefined;
    if (a.binding !== undefined) names.add(a.binding.name);
  }
  return refused ? undefined : names;
}

/** Whether a closure has modules of their own, to write as blocks of one scope (#2124). */
const hoistable = (closure: GraphClosure): boolean =>
  closure.atoms.some((a) => a.module !== undefined);

/**
 * A closure in TypeScript. With `hoist` (#2124), each module of its own is a block, written where
 * the module first runs (its first `require`, or the first statement that reads it as the file
 * loads), and its `require` calls are its modules' objects: what each loader would have done, in
 * the same order. Throws a ClosureEmitError where that cannot be shown; the loaders are then kept.
 * With `flat` too (#2348), a module's statements are the file's own, where its block would run:
 * no module object, its names read by name. Throws where a module reads its CommonJS wrapper, has
 * ES imports, runs lazily, or a name it declares is another's in the file.
 */
function tsClosureText(closure: GraphClosure, hoist: boolean, tag = false, flat = false): string {
  const exported = new Set(closure.exports);
  const imports: string[] = [];
  const bodies: string[] = [];
  let usesModule = false;
  let usesLoader = false;
  const ownBound = new Set<string>();
  const readFromOutside = bindingReads(closure);
  // Flat, every module's statements share the file's scope, so their carriers are kept apart
  // across modules, not only within one: two that each bound a function reading itself declared
  // `__yakccDeclared0` twice in the file (deep-object-diff's added, deleted and updated, #1667).
  const fileCarriers = flat ? new Set<string>() : undefined;
  // Where a module of its own is run: its loader's call, or (hoisted) its block, written there.
  const run = (m: string): string => (hoist ? `${LOAD}${m}` : `${m}()`);
  // A module read where it is read, inside a function: it has run as the file loaded (hoisted).
  const read = (m: string): string => `${READ}${m}`;
  const blocks = new Map<string, HoistedModule>();
  // A binding no function of its module writes, read once the module has run (hoisted): its value
  // no longer changes (#2128).
  const later = new Map(
    closure.atoms.map((a) => [a.name, new Set([...(a.cells ?? []), ...laterWrites(a)])]),
  );
  const settled = (m: string, n: string): boolean => hoist && later.get(m)?.has(n) === false;
  for (const a of closure.atoms) {
    const declares = moduleDeclares(a);
    // A CommonJS module's own file and directory (`__filename`, `__dirname`): the emitted file is
    // neither, and none of the closure's modules has a file of its own here (#2128:
    // eslint-plugin-jest lists its rules directory at load). Refused, naming it, rather than
    // emitted to throw where the module loads.
    const fileName = graphsOf(a)
      .flatMap((g) => [...freeNamesOf(g)])
      .find((n) => (n === "__dirname" || n === "__filename") && !(declares ?? []).includes(n));
    if (fileName !== undefined)
      throw new ClosureEmitError(
        "ts",
        `${a.name} reads ${fileName}, its source file's ${fileName === "__dirname" ? "directory" : "path"}, which an emitted module does not have`,
      );
    if (a.binding !== undefined) {
      // A definition read from its own module, once that module has run (#1651).
      const typed = exported.has(a.name) ? functionTypeOf(a.signature) : "";
      const line = `const ${a.name}${typed} = ${run(a.binding.module)}.b.${a.binding.name};`;
      bodies.push(exported.has(a.name) ? `${line}\nexport { ${a.name} };` : line);
      ownBound.add(a.name);
      continue;
    }
    // A module's names it reads, each where it is read, once the module has run (#1832).
    const reads =
      a.reads === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(a.reads).map(([n, r]) => [n, readText(r, hoist ? read : run)]),
          );
    const requires = hoist && a.module !== undefined ? requireText(a.module.requires) : undefined;
    const code = refusing("ts", a.name, () =>
      a.parts !== undefined
        ? partsText(
            a.parts,
            requires,
            tag ? a.name : undefined,
            boundSignatures(closure, a),
            fileCarriers,
          )
        : emitTypeScript(a.graph, withNames(a.signature, a.names), {
            name: a.name,
            tryStatements: true,
            ...(reads !== undefined ? { reads } : {}),
            ...(requires !== undefined ? { requires } : {}),
            ...(tag ? { tag: a.name } : {}),
          }),
    );
    if (a.module !== undefined) {
      // A CommonJS module of its own: run at its first require, its bindings read by name.
      usesLoader ||= !hoist;
      // Its ES imports are bound in its loader (#1882): an import line of only those is not kept.
      const bound = new Set((a.module.imports ?? []).map((i) => i.local));
      for (const { line, literal } of codeLines(code)) {
        if (literal || !/^import\s/.test(line) || imports.includes(line)) continue;
        const names = /^import \{ ([\w$, ]+) \} from /.exec(line)?.[1]?.split(", ");
        if (names?.every((n) => bound.has(n))) continue;
        imports.push(line);
      }
      // A Node built-in it requires or imports (#2128): the host's module object.
      const hosts = [
        ...Object.values(a.module.requires).filter((m) => m.startsWith("node:")),
        ...[
          ...(a.module.imports ?? []).map((i) => i.read),
          ...Object.values(a.module.exports ?? {}),
        ].flatMap(hostModules),
      ];
      for (const m of hosts) {
        const line = `import ${hostModuleName(m)} from ${JSON.stringify(m)};`;
        if (!imports.includes(line)) imports.push(line);
      }
      if (hoist) {
        const imported = (a.module.imports ?? []).map((i) => i.local);
        if (flat) {
          // A name held in a cell is read through it (`.value`), which a read by name is not.
          if ((a.cells ?? []).length > 0)
            throw new ClosureEmitError("ts", `${a.name} holds ${a.cells?.[0]} in a cell`);
          // Its ES requests run first, then its imports read what they import, by name (#1882).
          const text = [
            ...(a.module.requests ?? []).map((r) => `${run(r)};`),
            ...(a.module.imports ?? []).map(
              (i) => `const ${i.local} = ${readText(i.read, run, settled)};`,
            ),
            flatText(a.name, moduleText(code).text, declares ?? []),
          ].join("\n");
          blocks.set(a.name, {
            text,
            inert: inertModule(a),
            esm:
              (a.module.requests ?? []).length > 0 ||
              (a.module.imports ?? []).length > 0 ||
              a.module.exports !== undefined,
            free: new Set(
              graphsOf(a)
                .flatMap((g) => [...freeNamesOf(g), ...writtenFreeNames(g)])
                .filter((n) => !(declares ?? []).includes(n) && !imported.includes(n)),
            ),
          });
          continue;
        }
        blocks.set(a.name, {
          text: hoistedText(
            a.name,
            moduleText(code).text,
            [...new Set([...(declares ?? []), ...imported])],
            readFromOutside.get(a.name) ?? new Set(),
            new Set(a.cells ?? []),
            // A name a function writes, which may run once the block has ended (#2128): a write the
            // block makes as it runs is in the value the block ends with.
            new Set(laterWrites(a)),
            // An ES module's requests run first, in its order, then its imports read them, as in
            // its loader (#1882).
            [
              ...(a.module.requests ?? []).map((r) => `${run(r)};`),
              ...(a.module.imports ?? []).map(
                (i) => `const ${i.local} = ${readText(i.read, run, settled)};`,
              ),
            ],
          ),
          // Its own names, which its statements read free when it is stored as them, are its own.
          free: new Set(
            graphsOf(a)
              .flatMap((g) => [...freeNamesOf(g), ...writtenFreeNames(g)])
              .filter((n) => !(declares ?? []).includes(n) && !imported.includes(n)),
          ),
        });
        continue;
      }
      bodies.push(
        loaderText(
          a.name,
          moduleText(code).text,
          declares ?? [],
          a.module,
          readFromOutside.get(a.name) ?? new Set(),
          new Set(a.cells ?? []),
        ),
      );
      continue;
    }
    if (declares !== undefined) {
      // A module's statements: its names, exported where the closure exports them.
      const { text, readsModule } = moduleText(code);
      usesModule ||= readsModule;
      for (const { line, literal } of codeLines(code))
        if (!literal && /^import\s/.test(line) && !imports.includes(line)) imports.push(line);
      const out = declares.filter((n) => exported.has(n));
      bodies.push(out.length > 0 ? `${text}\nexport { ${out.join(", ")} };` : text);
      continue;
    }
    const body: string[] = [];
    for (const { line, literal } of codeLines(code)) {
      if (!literal && /^import\s/.test(line)) {
        if (!imports.includes(line)) imports.push(line);
      } else body.push(line);
    }
    let text = body.join("\n").trim();
    // The function and its overload declarations, each a line of its own (#2348).
    if (!exported.has(a.name)) text = text.replace(/^export\s+/gm, "");
    else ownBound.add(a.name);
    bodies.push(text);
  }
  // An export a module of its own declares (a module root's name): read from it, unless the
  // closure has the function itself and it exports itself (buffer-crc32's `crc32`, a root that
  // reads its module's names, which its module also declares).
  for (const n of closure.exports) {
    if (ownBound.has(n)) continue;
    // An ES module root's export (#1882): what its record says it reads, once it has run.
    const esm = closure.atoms.find((a) => own(a.module?.exports, n) !== undefined);
    const read = own(esm?.module?.exports, n);
    if (esm !== undefined && read !== undefined) {
      const local = `__yk_export_${n}`;
      bodies.push(
        `${run(esm.name)};\nconst ${local} = ${readText(read, run, settled)};\nexport { ${local} as ${n} };`,
      );
      continue;
    }
    const owner = closure.atoms.find(
      (a) => a.module !== undefined && (moduleDeclares(a) ?? []).includes(n),
    );
    if (owner !== undefined)
      bodies.push(
        `const ${n}${functionTypeOf(own(closure.signatures, n))} = ${run(owner.name)}.b.${n};\nexport { ${n} };`,
      );
  }
  if (flat) flatNames(closure);
  if (hoist) hoisted(bodies, blocks, flat);
  // A module's own CommonJS object, for the module atoms that write it.
  if (usesModule) bodies.unshift("const module = { exports: {} };");
  if (usesLoader)
    bodies.unshift(
      [
        "// The modules of their own, each run once, at its first require (CommonJS's cache).",
        "const __yk_modules: Record<string, { exports: any; b: any }> = {};",
        "",
        REQUIRE_TEXT,
      ].join("\n"),
    );
  const merged = mergedImports(withoutRuntimeImports(imports, bodies));
  return withoutEmptyBlocks(
    [...merged, ...(merged.length > 0 ? [""] : []), bodies.join("\n\n"), ""].join("\n"),
  ).replace(/^\n+/, "");
}

/**
 * The text without its empty statement blocks (a statement of a module that writes nothing,
 * `"use strict"`): a block of no statements whose parent is the file or another block, which runs
 * nothing. Found by parsing, so a template's text is never touched; each goes with its line.
 */
function withoutEmptyBlocks(text: string): string {
  let out = text;
  for (let was = ""; was !== out; ) {
    was = out;
    const sf = ts.createSourceFile("closure.ts", out, ts.ScriptTarget.Latest, true);
    const cuts: [number, number][] = [];
    const visit = (n: ts.Node): void => {
      if (
        ts.isBlock(n) &&
        n.statements.length === 0 &&
        (ts.isSourceFile(n.parent) || ts.isBlock(n.parent))
      ) {
        const start = out.lastIndexOf("\n", n.getStart(sf) - 1) + 1;
        const end = out.indexOf("\n", n.end);
        // Alone on its lines, or left as it is.
        if (out.slice(start, n.getStart(sf)).trim() === "" && out.slice(n.end, end).trim() === "")
          cuts.push([start, end + 1]);
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    for (const [a, b] of cuts.reverse()) out = out.slice(0, a) + out.slice(b);
  }
  return out;
}

/**
 * The closure's imports without the DUC runtime's (#2004): `@yakcc/duc/runtime` is not published, so
 * each primitive the closure uses is written into it instead, first, as the runtime module itself
 * defines it, and only those used: its text as tsc builds it (function-texts.ts), not its
 * `toString()`, which is the running build's and differs in the packed CLI's bundle.
 */
function withoutRuntimeImports(imports: readonly string[], bodies: string[]): string[] {
  const used = new Set<string>();
  const kept: string[] = [];
  const from = JSON.stringify(duc_runtime.RUNTIME_MODULE);
  for (const line of imports) {
    const m = /^import \{ ([\w$, ]+) \} from ("[^"]*");$/.exec(line);
    if (m?.[2] !== from) {
      kept.push(line);
      continue;
    }
    for (const n of (m[1] as string).split(", ")) used.add(n);
  }
  const defined = [...used].sort().map((n) => {
    const f = RUNTIME_TEXTS[n];
    if (f === undefined) throw new Error(`the DUC runtime has no primitive ${n}`);
    return f;
  });
  if (defined.length > 0)
    bodies.unshift(["// The DUC runtime's primitives this closure uses.", ...defined].join("\n\n"));
  return kept;
}

/**
 * A module stored as its statements (#1958), in TypeScript: each kept statement in the module's
 * order, a function statement as its declaration (hoisted, as it is in the module), with the import
 * lines first, as one atom's code is. Two statements binding one name are refused: their
 * declarations would clash where the whole module's do not.
 */
function partsText(
  parts: readonly ModulePart[],
  requires?: (specifier: string, topLevel: boolean) => RequireWritten,
  /** A probe's emit: each part's functions tagged `<tag>#<part>:<path>`, a function part `<tag>#<part>:`. */
  tag?: string,
  /** The contracts' signatures of the closure's definitions this module binds, by name. */
  signatures?: ReadonlyMap<string, EmitSignature>,
  /** The carriers the file's scope already has, where the module's statements share it (flat). */
  shared?: Set<string>,
): string {
  const bound = new Set<string>();
  const imports: string[] = [];
  const body: string[] = [];
  // The emitter's carriers (`__yakccDeclared<k>`) the statements written so far declare.
  const carriers = shared ?? new Set<string>();
  for (const [i, p] of parts.entries()) {
    for (const n of p.declares) {
      if (bound.has(n)) throw new Error(`two statements of the module bind ${n}`);
      bound.add(n);
    }
    const tagged = tag !== undefined ? { tag: `${tag}#${i}` } : {};
    const code =
      p.kind === "function"
        ? emitTypeScript(p.graph, withNames(signatures?.get(p.declares[0] as string), p.names), {
            name: p.declares[0] as string,
            tryStatements: true,
            ...(requires !== undefined ? { requires } : {}),
            ...tagged,
          })
        : emitTypeScript(p.graph, withNames(undefined, p.names), {
            tryStatements: true,
            ...(requires !== undefined ? { requires } : {}),
            ...tagged,
          });
    const lines: string[] = [];
    const written =
      p.kind === "statement" && tag === undefined
        ? boundFunctionStatement(
            code,
            p.graph,
            parts.some(
              (q) => q !== p && writtenFreeNames(q.graph).some((n) => p.declares.includes(n)),
            ),
            p.declares.length === 1 ? signatures?.get(p.declares[0] as string) : undefined,
          )
        : code;
    for (const { line, literal } of codeLines(written))
      if (!literal && /^import\s/.test(line)) {
        if (!imports.includes(line)) imports.push(line);
      } else lines.push(line);
    const text = carriersApart(moduleText(lines.join("\n")).text, carriers);
    body.push(p.kind === "function" ? text.replace(/^export\s+/gm, "") : text);
    if (tag !== undefined && p.kind === "function")
      body.push(
        `Object.defineProperty(${p.declares[0] as string}, "__yakccNode", { value: ${JSON.stringify(`${tag}#${i}:`)} });`,
      );
  }
  return [...imports, ...body].join("\n");
}

/**
 * A statement's text with its carriers (`__yakccDeclared<k>`, which the emitter numbers within one
 * statement: `let __yakccDeclared0; { … } let g = __yakccDeclared0;`) apart from those an earlier
 * statement of the same scope declared: each one already taken is renamed to the next number no
 * statement has used, and the text is otherwise as written. Two statements that each bind a function
 * reading itself (`const a = (n) => a(n - 1)`, then `const b = …`) declared `__yakccDeclared0` twice,
 * which does not parse (#1667 12-29). Where nothing is taken, the text is unchanged.
 */
function carriersApart(text: string, carriers: Set<string>): string {
  const own = [...new Set(text.match(/\b__yakccDeclared\d+\b/g) ?? [])];
  const taken = own.filter((c) => carriers.has(c));
  let out = text;
  if (taken.length > 0) {
    const used = new Set([...carriers, ...own]);
    let next = 0;
    const rename = new Map<string, string>();
    for (const c of taken) {
      while (used.has(`__yakccDeclared${next}`)) next++;
      const fresh = `__yakccDeclared${next}`;
      used.add(fresh);
      rename.set(c, fresh);
    }
    out = text.replace(/\b__yakccDeclared\d+\b/g, (c) => rename.get(c) ?? c);
  }
  for (const c of out.match(/\b__yakccDeclared\d+\b/g) ?? []) carriers.add(c);
  return out;
}

/**
 * A statement that binds a name to a function, written as that binding (#2348): `let X; { const
 * $v1 = void 0; X = ({ X: (a) => .. })["X"]; }` is `void 0;` then `const X = (a) => ..;`, the
 * function named by the binding as by the key. The block's other values, read nowhere, are written
 * as expression statements; `let` where another of the module's statements writes the name. Kept
 * only where the text lifts to the graph the statement as emitted does; otherwise as emitted.
 */
/**
 * A module statement with its function, `({ X: <function> })["X"]`, given the signature where it
 * stands: the parameters' and the result's types, as `signed` writes them.
 */
function typedInPlace(code: string, sf: ts.SourceFile, signature: EmitSignature): string {
  let found: ts.ArrowFunction | ts.FunctionExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    if (
      ts.isElementAccessExpression(node) &&
      ts.isParenthesizedExpression(node.expression) &&
      ts.isObjectLiteralExpression(node.expression.expression) &&
      ts.isStringLiteral(node.argumentExpression)
    ) {
      const [entry, ...more] = node.expression.expression.properties;
      const key = node.argumentExpression.text;
      if (
        entry !== undefined &&
        more.length === 0 &&
        ts.isPropertyAssignment(entry) &&
        (ts.isStringLiteral(entry.name) || ts.isIdentifier(entry.name)) &&
        entry.name.text === key &&
        (ts.isArrowFunction(entry.initializer) ||
          (ts.isFunctionExpression(entry.initializer) && entry.initializer.name === undefined))
      ) {
        found = entry.initializer;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (found === undefined) return code;
  const typed = signed(found, sf, signature);
  return `${code.slice(0, found.getStart(sf))}${typed}${code.slice(found.getEnd())}`;
}

/**
 * A function that reads itself by its own name (`const f = (n) => … f(…)`, the lifter's
 * `function-self`), as the emitter writes its statement: carried out of the block in which it is
 * made, `let C; { const f = <function>; … C = …; }`, then `let f = C;` (#1667 12-29, magic-bytes'
 * `createComplexNode` and `merge`, once R reads their `exports.f` as `f`). Its function is given
 * the contract's signature where it stands, as typedInPlace gives one in its object: types feed no
 * graph, so the text lifts as the emitted one does. The readable passes take it out of its block
 * (constAtLoad). Undefined where the statement is not of that shape.
 */
function typedCarried(
  code: string,
  sf: ts.SourceFile,
  signature: EmitSignature,
): string | undefined {
  const [decl, block, after, ...rest] = sf.statements;
  if (
    decl === undefined ||
    !ts.isVariableStatement(decl) ||
    block === undefined ||
    !ts.isBlock(block) ||
    after === undefined ||
    !ts.isVariableStatement(after) ||
    !rest.every((st) => ts.isExportDeclaration(st))
  )
    return undefined;
  const one = (st: ts.Statement | undefined): ts.VariableDeclaration | undefined => {
    if (st === undefined || !ts.isVariableStatement(st)) return undefined;
    const [d, ...more] = st.declarationList.declarations;
    return d !== undefined && more.length === 0 && ts.isIdentifier(d.name) ? d : undefined;
  };
  const carrier = one(decl);
  const bound = one(after);
  if (carrier === undefined || carrier.initializer !== undefined || bound === undefined)
    return undefined;
  const c = (carrier.name as ts.Identifier).text;
  if (!/^__yakccDeclared\d+$/.test(c)) return undefined;
  if (bound.initializer === undefined || !ts.isIdentifier(bound.initializer)) return undefined;
  if (bound.initializer.text !== c) return undefined;
  const name = (bound.name as ts.Identifier).text;
  const fn = one(block.statements[0]);
  const value = fn?.initializer;
  if (fn === undefined || (fn.name as ts.Identifier).text !== name || value === undefined)
    return undefined;
  if (!(ts.isArrowFunction(value) || ts.isFunctionExpression(value))) return undefined;
  if (ts.isFunctionExpression(value) && value.name !== undefined) return undefined;
  const typed = signed(value, sf, signature);
  return `${code.slice(0, value.getStart(sf))}${typed}${code.slice(value.getEnd())}`;
}

/** Where boundFunctionStatement's binding is written, until it is written typed or plain. */
const OWN = "\u0000own\u0000";

function boundFunctionStatement(
  code: string,
  graph: DucGraph,
  reassigned: boolean,
  signature?: EmitSignature,
): string {
  const sf = ts.createSourceFile("part.ts", code, ts.ScriptTarget.Latest, true);
  const [decl, block, ...rest] = sf.statements;
  // Where the statement is not written as its binding, its function is still given the signature
  // where it stands (the steward, #1667 12-27 18:45: iso8601-duration's `parse`): types feed no
  // graph, so the text lifts as the statement as emitted does.
  // A contract's surface as a declarations record's (DEC-CONTRACT-DECLARATIONS-001): the readable
  // passes take the typed function out of its object as they do the untyped one, since their checks
  // erase the types with each primitive mark kept (primitivesMarked; react-native-uuid's
  // `unsafeStringify`, whose `offset: number` the transpiler would otherwise make untyped).
  const fallback = signature === undefined ? code : typedInPlace(code, sf, signature);
  const carried = signature === undefined ? undefined : typedCarried(code, sf, signature);
  if (carried !== undefined) return carried;
  if (
    decl === undefined ||
    !ts.isVariableStatement(decl) ||
    decl.declarationList.declarations.length !== 1 ||
    block === undefined ||
    !ts.isBlock(block) ||
    !rest.every((st) => ts.isExportDeclaration(st))
  )
    return fallback;
  const [binding] = decl.declarationList.declarations;
  if (binding === undefined || binding.initializer !== undefined || !ts.isIdentifier(binding.name))
    return fallback;
  const name = binding.name.text;
  const body = [...block.statements];
  const last = body.pop();
  if (
    last === undefined ||
    !ts.isExpressionStatement(last) ||
    !ts.isBinaryExpression(last.expression) ||
    last.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isIdentifier(last.expression.left) ||
    last.expression.left.text !== name
  )
    return fallback;
  // The value: the key-named function itself, or a const of the block holding it.
  const uses = (n: string): number =>
    (code.match(new RegExp(`(?<![\\w$])${n.replace(/\$/g, "\\$")}(?![\\w$])`, "g")) ?? []).length;
  let value: ts.Expression = last.expression.right;
  // The value: the key-named function itself, or the one const of the block holding it.
  let holder: ts.Statement | undefined;
  if (ts.isIdentifier(value)) {
    const held = value.text;
    holder = body.find(
      (st) =>
        ts.isVariableStatement(st) &&
        st.declarationList.declarations.length === 1 &&
        ts.isIdentifier(st.declarationList.declarations[0]?.name as ts.Node) &&
        (st.declarationList.declarations[0]?.name as ts.Identifier).text === held,
    );
    const init = (holder as ts.VariableStatement | undefined)?.declarationList.declarations[0]
      ?.initializer;
    if (init === undefined || uses(held) !== 2) return fallback;
    value = init;
  }
  // `({ X: <function> })["X"]`
  if (!ts.isElementAccessExpression(value) || !ts.isParenthesizedExpression(value.expression))
    return fallback;
  const object = value.expression.expression;
  const key = value.argumentExpression;
  const [entry, ...more] = ts.isObjectLiteralExpression(object) ? object.properties : [];
  if (
    entry === undefined ||
    more.length > 0 ||
    !ts.isStringLiteral(key) ||
    key.text !== name ||
    !ts.isPropertyAssignment(entry) ||
    // The key as a string or, written bare (#2348, item 8), as an identifier.
    !(ts.isStringLiteral(entry.name) || ts.isIdentifier(entry.name)) ||
    entry.name.text !== name ||
    !(ts.isArrowFunction(entry.initializer) || ts.isFunctionExpression(entry.initializer)) ||
    (ts.isFunctionExpression(entry.initializer) && entry.initializer.name !== undefined)
  )
    return fallback;
  const fn = signed(entry.initializer, sf, signature).replace(/\n {2}/g, "\n");
  const own = `${reassigned ? "let" : "const"} ${name} = ${fn};`;
  // The same statement without the signature: the text with its annotations erased and its
  // parameters marked as the emitter marks them, which is what the lift reads of it (types feed no
  // graph; liftBack reads a typed text the same way, the steward, #1667 12-27 18:45).
  const plain = `${reassigned ? "let" : "const"} ${name} = ${entry.initializer.getText(sf).replace(/\n {2}/g, "\n")};`;
  // The block's other values, read nowhere, are statements of their own, in the block's order.
  const statements: string[] = [];
  for (const st of body) {
    if (st === holder) {
      statements.push(OWN);
      continue;
    }
    const d = ts.isVariableStatement(st) ? st.declarationList.declarations : undefined;
    const only = d?.length === 1 ? d[0] : undefined;
    if (
      only === undefined ||
      !ts.isIdentifier(only.name) ||
      only.initializer === undefined ||
      uses(only.name.text) !== 1
    )
      return fallback;
    const text = only.initializer.getText(sf);
    statements.push(
      /^(?:\{|function\b|class\b|let\s*\[|async\s+function\b)/.test(text)
        ? `(${text});`
        : `${text};`,
    );
  }
  if (holder === undefined) statements.push(OWN);
  const joined = [...statements, ...rest.map((st) => st.getText(sf))].join("\n");
  const candidate = joined.replace(OWN, () => own);
  const proof = joined.replace(OWN, () => plain);
  // The same graph as the statement's, or as the text it replaces where that lifts to another;
  // or, where the shave typed the stored graph (its contract's types applied, which no untyped text
  // lifts to), the typed text lifting to it.
  const want = graphIdentity(graph);
  const lifts = (text: string): string | undefined => {
    try {
      return graphIdentity(liftAtom(text));
    } catch {
      return undefined;
    }
  };
  const id = lifts(proof);
  if (id !== undefined && (id === want || id === lifts(code))) return `${candidate}\n`;
  return lifts(candidate) === want ? `${candidate}\n` : fallback;
}

/**
 * A function's text with its contract's parameter names and types (#2348), where it has one, as a
 * function declaration bound to the name is written: each parameter a plain name, the contract's a
 * name the function does not already read. Otherwise its text as it is.
 */
function signed(
  fn: ts.ArrowFunction | ts.FunctionExpression,
  sf: ts.SourceFile,
  signature: EmitSignature | undefined,
): string {
  const text = fn.getText(sf);
  if (
    signature === undefined ||
    (fn.modifiers ?? []).length > 0 ||
    (ts.isFunctionExpression(fn) && fn.asteriskToken !== undefined) ||
    fn.parameters.length !== signature.inputs.length ||
    fn.typeParameters !== undefined
  )
    return text;
  const word = (n: string): RegExp =>
    new RegExp(`(?<![\\w$])${n.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
  let body = fn.body.getText(sf);
  const params: string[] = [];
  const kept = keptTypeNames(signature);
  for (const [i, p] of fn.parameters.entries()) {
    if (!ts.isIdentifier(p.name) || p.dotDotDotToken !== undefined) return text;
    const own = p.name.text;
    const name = signature.names?.[i];
    const renamed =
      name !== undefined && name !== own && bindable(name) && !word(name).test(text) ? name : own;
    if (renamed !== own) body = body.replace(word(own), renamed);
    const t = signature.inputs[i] as string;
    // A parameter with a default keeps it, typed as declared (`offset: number = 0`), as the shave
    // gave the source its declared types (#1667). The default reads no other parameter: a renamed
    // one would not be renamed in it.
    const given = p.initializer?.getText(sf);
    if (given !== undefined && fn.parameters.some((q) => word(q.name.getText(sf)).test(given)))
      return text;
    const q = given === undefined && signature.optional?.[i] === true ? "?" : "";
    // A record's optional parameter with a default admits `undefined`, as a contract's states it.
    const written = declaredTypeScript(t, false, kept);
    const admits =
      given !== undefined &&
      signature.declared !== undefined &&
      signature.optional?.[i] === true &&
      !/(?<![\w$])undefined(?![\w$])/.test(t);
    const type = !admits
      ? written
      : /=>/.test(written)
        ? `(${written}) | undefined`
        : `${written} | undefined`;
    params.push(`${renamed}${q}: ${type}${given !== undefined ? ` = ${given}` : ""}`);
  }
  const result =
    signature.output !== undefined ? `: ${declaredTypeScript(signature.output, false, kept)}` : "";
  const tps = signature.typeParameters ?? "";
  return ts.isArrowFunction(fn)
    ? `${tps}(${params.join(", ")})${result} => ${body}`
    : `function ${tps}(${params.join(", ")})${result} ${body}`;
}

/** A name a parameter can be written with. */
const bindable = (name: string): boolean =>
  /^[A-Za-z_$][\w$]*$/.test(name) && !/^\$/.test(name) && !RESERVED_WORDS.has(name);

const RESERVED_WORDS = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends " +
    "false finally for function if import in instanceof new null return super switch this throw " +
    "true try typeof var void while with yield let static implements interface package private " +
    "protected public await arguments eval undefined NaN Infinity"
  ).split(" "),
);

/**
 * The signatures of the closure's definitions a module binds (#2348), by the name it binds: its
 * function declaration is written with its contract's parameter names and types, as the definition
 * is where it is emitted on its own. Names do not feed the graph: the text lifts to the same one.
 */
function boundSignatures(closure: GraphClosure, module: ClosureAtom): Map<string, EmitSignature> {
  const out = new Map<string, EmitSignature>();
  for (const a of closure.atoms)
    if (a.binding?.module === module.name && a.signature !== undefined)
      out.set(a.binding.name, a.signature);
  // A root its statement binds, with no atom of its own: the closure's signature for the name it is
  // exported by (its contract's, #1667).
  for (const p of module.parts ?? [])
    for (const n of p.declares) {
      const s = own(closure.signatures, n);
      if (s !== undefined && !out.has(n) && closure.exports.includes(n)) out.set(n, s);
    }
  return out;
}

/**
 * The atoms' import lines, one per module: two atoms importing from one module (one `__yakccTry`,
 * another `__yakccTry, __yakccTryAsync`) would otherwise import a name twice, which is an error
 * (#1832). Other import forms are kept as they are, once each.
 */
function mergedImports(lines: readonly string[]): string[] {
  const named = new Map<string, Set<string>>();
  const out: string[] = [];
  for (const line of lines) {
    const m = /^import \{ ([\w$, ]+) \} from ("[^"]*");$/.exec(line);
    if (m === null) {
      if (!out.includes(line)) out.push(line);
      continue;
    }
    const from = m[2] as string;
    if (!named.has(from)) {
      named.set(from, new Set());
      out.push(from);
    }
    for (const n of (m[1] as string).split(", ")) named.get(from)?.add(n);
  }
  return out.map((l) => {
    const names = named.get(l);
    return names === undefined ? l : `import { ${[...names].sort().join(", ")} } from ${l};`;
  });
}

/**
 * A module's own declaration of `exports` or `module` at its top level: in CommonJS that is a `var`
 * of the wrapper's parameter, the same binding (a `let` or `const` of it is Node's SyntaxError), so
 * `var exports = module.exports = f` assigns the wrapper's `exports` (core-js's `_for-of.js`, #2128).
 * Its declaration line is dropped and its writes are the loader's binding's. Declared any other way
 * at its top level (a function of the name), or declaring `require`, it is refused as before.
 */
function wrapperDeclared(
  name: string,
  text: string,
  declares: readonly string[],
): { text: string; declares: readonly string[] } {
  const own: readonly string[] = declares.filter((n) => n === "module" || n === "exports");
  const lines = codeLines(text).flatMap(({ line, literal }) => {
    const m = literal ? null : /^let ([\w$]+(?:, [\w$]+)*);$/.exec(line);
    if (m === null) return [line];
    const kept = (m[1] as string).split(", ").filter((n) => !own.includes(n));
    return kept.length > 0 ? [`let ${kept.join(", ")};`] : [];
  });
  const wrapper = declares.find(
    (n) =>
      n === "require" ||
      ((n === "module" || n === "exports") &&
        lines.some((l) => new RegExp(`^(?:let|const|var|class|function\\*?)\\s+${n}\\b`).test(l))),
  );
  if (wrapper !== undefined)
    throw new ClosureEmitError(
      "ts",
      `${name} declares ${wrapper}, the CommonJS wrapper's own name`,
    );
  return { text: lines.join("\n"), declares: declares.filter((n) => !own.includes(n)) };
}

/**
 * A CommonJS module of its own, in TypeScript (#1651): a function that runs it once (its `module`,
 * `exports` and `require` its own; a `require` the closure's module it names), and gives its module
 * object and its bindings, read live by name. A cycle reads the exports so far, as Node's does.
 */
function loaderText(
  name: string,
  source: string,
  declared: readonly string[],
  module: NonNullable<ClosureAtom["module"]>,
  readable: ReadonlySet<string>,
  cells: ReadonlySet<string> = new Set(),
): string {
  const { text, declares } = wrapperDeclared(name, source, declared);
  const { requires } = module;
  const imports = module.imports ?? [];
  // Its names, read live by name: those it declares (`default` under the emitter's own name, as
  // emitTypeScript writes it) and those it imports.
  const names = [...new Set([...declares, ...imports.map((i) => i.local)])];
  // The loader's own names are `__yk_`'s, which no module name may shadow (#1832: ms's `var m`).
  const reserved = names.find((n) => n.startsWith("__yk_"));
  if (reserved !== undefined)
    throw new ClosureEmitError("ts", `${name} declares ${reserved}, a name the loader reserves`);
  // The module runs in its loader itself (#1958), as in a function of its own (the shave refuses
  // a top-level `return`): its own `var exports` is the loader's (wrapperDeclared).
  // A getter for each name read from outside the module (#1958): one nothing reads is not made.
  // A cell-held name is bound to its cell (withCells): its getter reads the cell's value (#2022).
  // Its `require`, where a function of it defined outside it calls it (#2128).
  const givesRequire = readable.has("require");
  const getters = [
    ...names
      .filter((n) => readable.has(n))
      .map(
        (n) =>
          `${n}: { get: () => ${n === "default" ? "__yakccExportDefault" : n}${cells.has(n) ? ".value" : ""} }`,
      ),
    ...(givesRequire ? ["require: { get: () => require }"] : []),
  ].join(", ");
  const bindings = getters.length > 0 ? [`Object.defineProperties(__yk_m.b, { ${getters} });`] : [];
  // An ES module (#1882): the modules it requests run first, in its order, then its imports read
  // what they export (each a binding that does not change once its module has run).
  const prelude = [
    ...(module.requests ?? []).map((r) => `  ${r}();`),
    ...imports.map((i) => `  const ${i.local} = ${readText(i.read)};`),
  ];
  // A Node built-in (`node:<name>`, #1659): the host's module object, as `require` gives it.
  const table = Object.entries(requires)
    .map(([s, m]) =>
      m.startsWith("node:")
        ? `${JSON.stringify(s)}: () => ({ exports: ${hostModuleName(m)} })`
        : `${JSON.stringify(s)}: ${m}`,
    )
    .join(", ");
  // Its `require`: the one shared function over its table (#1958), where it reads `require` free
  // (not `freeModule.require`, not in a string).
  const requiresTable =
    givesRequire ||
    Object.keys(requires).length > 0 ||
    /(?<![.\w$])require\b/.test(text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""'));
  return [
    `function ${name}(): { exports: any; b: any } {`,
    `  const __yk_cached = __yk_modules[${JSON.stringify(name)}];`,
    "  if (__yk_cached !== undefined) return __yk_cached;",
    "  const __yk_m: { exports: any; b: any } = { exports: {}, b: {} };",
    `  __yk_modules[${JSON.stringify(name)}] = __yk_m;`,
    ...(requiresTable
      ? [`  const __yk_requires: Record<string, () => { exports: any }> = { ${table} };`]
      : []),
    ...prelude,
    // Assignable, as the wrapper's parameters are (semver: `exports = module.exports = {}`).
    "  let module: { exports: any } = __yk_m;",
    "  let exports: any = __yk_m.exports;",
    ...(requiresTable ? ["  let require = __yk_require(__yk_requires);"] : []),
    ...bindings.map((l) => `  ${l}`),
    mapCodeLines(text, (l) => (l.length > 0 ? `  ${l}` : l)),
    "  return __yk_m;",
    "}",
  ].join("\n");
}

/**
 * An ES import's read, in TypeScript (#1882), where the modules it reads have run. A namespace is
 * the object ECMAScript makes: no prototype, each export in order, `Symbol.toStringTag` "Module",
 * not extensible. Its member is its binding's value where `settled` says the binding no longer
 * changes once its module has run (#2128); otherwise a getter that reads it.
 */
function readText(
  r: ModuleRead,
  run: (m: string) => string = (m) => `${m}()`,
  settled: (module: string, name: string) => boolean = () => false,
): string {
  if ("binding" in r) return `${run(r.binding.module)}.b[${JSON.stringify(r.binding.name)}]`;
  if ("host" in r)
    return r.host.name === "default"
      ? hostModuleName(r.host.module)
      : `${hostModuleName(r.host.module)}[${JSON.stringify(r.host.name)}]`;
  if ("exports" in r)
    return r.exports.name === undefined
      ? `${run(r.exports.module)}.exports`
      : `${run(r.exports.module)}.exports[${JSON.stringify(r.exports.name)}]`;
  const members = Object.keys(r.namespace)
    .sort()
    .map((n) => {
      const m = r.namespace[n] as ModuleRead;
      const text = readText(m, run, settled);
      const value =
        ("binding" in m && settled(m.binding.module, m.binding.name)) || "namespace" in m
          ? `value: ${text}`
          : `get: () => ${text}`;
      return `${JSON.stringify(n)}: { ${value}, enumerable: true }`;
    });
  return `Object.preventExtensions(Object.defineProperties(Object.create(null), { ${[
    ...members,
    '[Symbol.toStringTag]: { value: "Module" }',
  ].join(", ")} }))`;
}

/** The text a module first runs at, hoisted (#2124): its block is written before the statement. */
const LOAD = "__yk_load_";
/** The text a module is read at inside a function, hoisted: it has run by then. */
const READ = "__yk_read_";

/** A module of its own as a block of the file's scope (#2124), and the free names it reads. */
interface HoistedModule {
  readonly text: string;
  readonly free: ReadonlySet<string>;
  /** Running it does nothing but make its own values (`inert`): it may run as the file loads. */
  readonly inert?: boolean;
  /**
   * An ES module (its requests, imports or exports): it runs when it is imported, after the
   * modules it requests, whatever reads it, so it may run as the file loads (#1667 12-29, is-ip's
   * `const parser = new Parser()`).
   */
  readonly esm?: boolean;
}

/** Arithmetic of numbers: it neither throws nor runs anything (no `valueOf` of a number). */
const ARITHMETIC = new Set([
  "js.add",
  "js.sub",
  "js.mul",
  "js.div",
  "js.rem",
  "js.neg",
  "f64.add",
  "f64.sub",
  "f64.mul",
  "f64.div",
  "f64.neg",
]);

/**
 * Whether running a module stored as its statements does nothing a later run would not (#2348):
 * each statement declares a function, or makes values of literals, array and object literals, a
 * negated literal, the module's own names, `new RegExp` of literal strings that compile, and
 * arithmetic (`+ - * / %`, negation) of numbers: number literals and the names an earlier statement
 * of the module made a number this way (ms's `MIN = SEC * 60`, #1667). Such a module run as the
 * file loads, rather than where a function first reads it, cannot be told apart: it reads nothing
 * that could change before, and nothing can throw. Arithmetic of any other value is not taken: an
 * object's `valueOf` runs there.
 */
export function inertModule(a: ClosureAtom): boolean {
  if (a.parts === undefined) return false;
  const own = new Set(a.parts.flatMap((p) => p.declares));
  // The module's names an earlier statement made a number, in the order the statements run.
  const numbers = new Set<string>();
  return a.parts.every((p) => {
    if (p.kind === "function") return true;
    // Not a number by it: its value may be an object, whose `valueOf` arithmetic would run.
    if (p.inert === true) return true;
    const at = new Map(p.graph.nodes.flatMap((n) => n.outputs.map((v) => [v, n] as const)));
    const numeric = (v: ValueId, depth = 0): boolean => {
      const n = at.get(v);
      if (n === undefined || depth > 64) return false;
      if (n.kind === "literal-source") {
        try {
          return n.label !== undefined && typeof JSON.parse(n.label) === "number";
        } catch {
          return false;
        }
      }
      if (n.kind === "diamond-source") return numbers.has(n.diamond?.symbol ?? "");
      return (
        n.kind === "op" &&
        ARITHMETIC.has(n.label ?? "") &&
        n.inputs.length > 0 &&
        n.inputs.every((i) => numeric(i, depth + 1))
      );
    };
    const made = p.graph.nodes.every(
      (n) =>
        (n.kind === "op" && n.label?.startsWith("declares:") === true) ||
        n.outputs.every((v) => numeric(v)),
    );
    if (made && p.declares.length === 1) numbers.add(p.declares[0] as string);
    const literal = (v: ValueId): string | undefined => {
      const n = at.get(v);
      if (n?.kind !== "literal-source" || n.label === undefined) return undefined;
      try {
        const x: unknown = JSON.parse(n.label);
        return typeof x === "string" ? x : undefined;
      } catch {
        return undefined;
      }
    };
    return p.graph.nodes.every((n) => {
      if (n.kind === "literal-source") return true;
      if (n.kind === "diamond-source") {
        const symbol = n.diamond?.symbol;
        if (symbol !== undefined && own.has(symbol)) return true;
        // `RegExp`, only as the constructor of a regular expression of literals (below).
        return (
          symbol === "RegExp" &&
          p.graph.nodes.every(
            (m) => !m.inputs.includes(n.outputs[0] as ValueId) || m.label === "NewExpression",
          )
        );
      }
      if (n.kind !== "op" || n.label === undefined) return false;
      if (n.label === "ArrayLiteral") return true;
      if (n.label === "js.neg" || n.label === "f64.neg")
        return (
          at.get(n.inputs[0] as ValueId)?.kind === "literal-source" ||
          n.outputs.every((v) => numeric(v))
        );
      if (n.label.startsWith("object:") || n.label.startsWith("declares:")) return true;
      if (ARITHMETIC.has(n.label)) return n.outputs.every((v) => numeric(v));
      if (n.label !== "NewExpression") return false;
      const [callee, ...args] = n.inputs;
      if (at.get(callee as ValueId)?.diamond?.symbol !== "RegExp") return false;
      const strings = args.map((v) => literal(v));
      if (strings.length === 0 || strings.length > 2 || strings.some((x) => x === undefined))
        return false;
      try {
        new RegExp(strings[0] as string, strings[1]);
        return true;
      } catch {
        return false;
      }
    });
  });
}

/**
 * A module's `require` calls, hoisted (#2124): a Node built-in is the host's module object, as its
 * loader gives it; a module of the closure is its object, where the call is a statement of the
 * module's own top level, which runs once, in order. A `require` inside a function, or of a module
 * the closure has not, is not hoisted.
 */
const requireText =
  (requires: Readonly<Record<string, string>>) =>
  (specifier: string, topLevel: boolean): RequireWritten => {
    const m = own(requires, specifier);
    // Not in its table: what its loader's `require` throws (a branch Node never takes, jwa's).
    if (m === undefined) return { missing: specifier };
    if (m.startsWith("node:")) return hostModuleName(m);
    if (!topLevel)
      throw new ClosureEmitError("ts", `require of ${specifier} where it may run later, or again`);
    return `${LOAD}${m}.exports`;
  };

/**
 * A module's name read from its object (`<run>M.b.x`, `<run>M.b["x"]`), as the name itself: in a flat
 * closure (#2348) the module's statements declare it in the file's scope.
 */
function byName(text: string, run: string): string {
  const local = (n: string): string => (n === "default" ? "__yakccExportDefault" : n);
  // A read the emit put in parentheses (a free name read through another, `(M.b.x)`) is the name
  // bare: a name needs none wherever it is written (#2348, item 8).
  return text
    .replace(
      new RegExp(
        `\\(${run}[\\w$]+\\.b(?:\\.([A-Za-z_$][\\w$]*)|\\["([A-Za-z_$][\\w$]*)"\\])\\)`,
        "g",
      ),
      (_t, a: string | undefined, b: string | undefined) => local((a ?? b) as string),
    )
    .replace(new RegExp(`${run}[\\w$]+\\.b\\.([A-Za-z_$][\\w$]*)`, "g"), (_t, n: string) =>
      local(n),
    )
    .replace(new RegExp(`${run}[\\w$]+\\.b\\["([A-Za-z_$][\\w$]*)"\\]`, "g"), (_t, n: string) =>
      local(n),
    );
}

/**
 * The first of `words` emitted code reads: not as a member (`o.require`), and not as an object's
 * key written bare (`{ require: inc }`, #2348), which reads nothing.
 */
function readOf(code: string, words: string): string | undefined {
  for (const m of code.matchAll(new RegExp(`(?<![.\\w$])(${words})\\b`, "g"))) {
    const at = m.index ?? 0;
    const before = code.slice(Math.max(0, at - 200), at).trimEnd();
    const after = code.slice(at + m[0].length).trimStart();
    if (/[{,]$/.test(before) && after.startsWith(":")) continue;
    return m[1];
  }
  return undefined;
}

/**
 * A CommonJS module's statements in the file's own scope (#2348): only where it never reads its
 * wrapper (`module`, `exports`, `require`), which a flat file does not have.
 */
function flatText(name: string, source: string, declared: readonly string[]): string {
  const reserved = declared.find((n) => n.startsWith("__yk_"));
  if (reserved !== undefined)
    throw new ClosureEmitError("ts", `${name} declares ${reserved}, a name the loader reserves`);
  // A module required only to run it (exports as bindings, #2348): `M;`, run where it is.
  // A statement that only runs it is `M;` in the file's scope, its block gone, so the module's
  // names, written where it runs, are the file's.
  const text = wrapperDeclared(name, source, declared)
    .text.replace(/^(\s*)(?:const [\w$]+ = )?(__yk_load_[\w$]+)\.exports;$/gm, "$1$2;")
    .replace(/^\{\n\s*(__yk_load_[\w$]+);\n\}$/gm, "$1;");
  const code = text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/^\s*__yk_load_[\w$]+;$/gm, "");
  const wrapper = readOf(code, "module|exports|require|__yk_load_[\\w$]+");
  if (wrapper !== undefined)
    throw new ClosureEmitError("ts", `${name} reads ${wrapper}, which a flat file does not have`);
  return text;
}

/**
 * The names a flat closure's modules declare in the file's one scope (#2348): each declared once,
 * by one module, and read free by no other atom unless it reads that module's.
 */
function flatNames(closure: GraphClosure): void {
  const owner = new Map<string, string>();
  for (const a of closure.atoms) {
    if (a.module === undefined) continue;
    // An import under another name than its binding's declares that name in the file too.
    const renamed = (a.module.imports ?? [])
      .filter((i) => !("binding" in i.read) || i.read.binding.name !== i.local)
      .map((i) => i.local);
    // The names its written parts declare (a part withoutUnread left out declares none in the
    // file), else the module's.
    const declared = a.parts?.flatMap((p) => p.declares) ?? moduleDeclares(a) ?? [];
    for (const n of [...declared, ...renamed]) {
      const had = owner.get(n);
      if (had !== undefined && had !== a.name)
        throw new ClosureEmitError("ts", `${n} is declared by ${had} and by ${a.name}`);
      owner.set(n, a.name);
    }
  }
  for (const a of closure.atoms) {
    if (a.module !== undefined) continue;
    // A name it reads from a module is written as that read, not free.
    const reads = (n: string): boolean => own(a.reads, n) !== undefined;
    if (a.binding === undefined && owner.has(a.name))
      throw new ClosureEmitError("ts", `${a.name} is an atom's name and ${owner.get(a.name)}'s`);
    if (a.binding !== undefined && a.binding.name !== a.name && owner.has(a.name))
      throw new ClosureEmitError("ts", `${a.name} is read from one module and declared by another`);
    for (const n of graphsOf(a).flatMap((g) => [...freeNamesOf(g)]))
      if (owner.has(n) && !reads(n) && a.binding === undefined)
        throw new ClosureEmitError(
          "ts",
          `${a.name} reads ${n} free, which ${owner.get(n)} declares`,
        );
  }
}

/**
 * A CommonJS module of its own as a block (#2124): its `module` and `exports` its own, as its
 * loader's are, and the names read from outside it given out as it ends. A name that can change
 * after it ends (a cell, or a name a statement or a function assigns) is a getter, read when read,
 * as its loader's are.
 */
function hoistedText(
  name: string,
  source: string,
  declared: readonly string[],
  readable: ReadonlySet<string>,
  cells: ReadonlySet<string>,
  written: ReadonlySet<string>,
  prelude: readonly string[] = [],
): string {
  const reserved = declared.find((n) => n.startsWith("__yk_"));
  if (reserved !== undefined)
    throw new ClosureEmitError("ts", `${name} declares ${reserved}, a name the loader reserves`);
  const { text, declares } = wrapperDeclared(name, source, declared);
  // Its `require` read from outside it (#2128): a block has none to give; its loader does.
  if (readable.has("require"))
    throw new ClosureEmitError("ts", `${name}'s require is called from outside it`);
  // Its code, its strings' contents left out (lodash's template source holds `"var __t"`).
  const code = text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  // A `var` would be the file's, not the block's.
  if (/\bvar\s/.test(code)) throw new ClosureEmitError("ts", `${name} declares a var`);
  // Its `require` calls are written as their modules: `require` read any other way has no loader.
  if (readOf(code, "require") !== undefined)
    throw new ClosureEmitError("ts", `${name} reads \`require\` other than as a call`);
  const local = (n: string): string => (n === "default" ? "__yakccExportDefault" : n);
  const read = declares.filter((n) => readable.has(n));
  const live = (n: string): boolean => cells.has(n) || written.has(n);
  const getters = read
    .filter(live)
    .map((n) => `${n}: { get: () => ${local(n)}${cells.has(n) ? ".value" : ""} }`);
  return [
    "{",
    ...prelude.map((l) => `  ${l}`),
    `  let module: { exports: any } = ${name};`,
    `  let exports: any = ${name}.exports;`,
    ...(getters.length > 0
      ? [`  Object.defineProperties(${name}.b, { ${getters.join(", ")} });`]
      : []),
    mapCodeLines(text, (l) => (l.length > 0 ? `  ${l}` : l)),
    ...read.filter((n) => !live(n)).map((n) => `  ${name}.b[${JSON.stringify(n)}] = ${local(n)};`),
    "}",
  ].join("\n");
}

/** The names a text declares, anywhere in it: more than its own scope's, never fewer. */
function declaredIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(?:let|const|var|class|function\*?)\s+([A-Za-z_$][\w$]*)/g))
    out.add(m[1] as string);
  for (const m of text.matchAll(/\blet ([\w$]+(?:, [\w$]+)+)[;\n]/g))
    for (const n of (m[1] as string).split(", ")) out.add(n);
  return out;
}

/**
 * The closure's bodies with each hoisted module's block where it first runs (#2124): before the
 * first statement that names it, in the order the file runs them, inside the block of the module
 * that first requires it. A module only a function reads runs where it is first read, once. One
 * nothing runs or reads is not written: no loader would have run it either. A block that reads a
 * free name a module around it declares is not hoisted: it would read that module's.
 */
function hoisted(bodies: string[], blocks: ReadonlyMap<string, HoistedModule>, flat = false): void {
  const placed: string[] = [];
  // Where each module's block was placed: "" at load, or the runner of the module only a function
  // reads. A runner's own block may place what only it requires; nothing else may then name it.
  const owner = new Map<string, string>();
  const lazy: string[] = [];
  const declared = new Map<string, Set<string>>();
  const named = (m: string, context: string): void => {
    const at = owner.get(m);
    if (at !== undefined && at !== "" && at !== context)
      throw new ClosureEmitError("ts", `${m} runs inside ${at} and is required elsewhere too`);
  };
  const expand = (text: string, within: readonly string[], context: string): string => {
    const out: string[] = [];
    for (const line of text.split("\n")) {
      for (const [, m] of line.matchAll(/__yk_load_([\w$]+)/g)) {
        const name = m as string;
        if (lazy.includes(name)) continue;
        if (placed.includes(name)) {
          named(name, context);
          continue;
        }
        const block = blocks.get(name);
        if (block === undefined)
          throw new ClosureEmitError("ts", `${name} is not a module of its own`);
        placed.push(name);
        owner.set(name, context);
        for (const around of within) {
          const own = declared.get(around) ?? new Set<string>();
          const hidden = [...block.free].find(
            (n) => own.has(n) && n !== "module" && n !== "exports" && n !== "require",
          );
          if (hidden !== undefined)
            throw new ClosureEmitError("ts", `${name} reads ${hidden}, which ${around} declares`);
        }
        declared.set(name, declaredIn(block.text));
        const indent = /^\s*/.exec(line)?.[0] ?? "";
        out.push(
          mapCodeLines(expand(block.text, [...within, name], context), (l) =>
            l.length > 0 ? `${indent}${l}` : l,
          ),
        );
      }
      out.push(
        (flat ? byName(line, LOAD) : line).replace(/__yk_load_([\w$]+)/g, (_t, m: string) =>
          lazy.includes(m) ? `__yk_run_${m}()` : m,
        ),
      );
    }
    return out.join("\n");
  };
  // A module only a function reads runs at the first read, as its loader ran it: one function that
  // runs its block once (set first, so a cycle reads it so far), with what only it requires.
  const reads = (text: string, context: string): string =>
    (flat ? flatReads(text) : text).replace(/__yk_read_([\w$]+)/g, (_t, m: string) => {
      if (placed.includes(m)) {
        named(m, context);
        return m;
      }
      if (!blocks.has(m)) throw new ClosureEmitError("ts", `${m} is not a module of its own`);
      if (!lazy.includes(m)) lazy.push(m);
      return `__yk_run_${m}()`;
    });
  // Flat (#2348): a module a function reads is read by name only once it has run as the file loads.
  // One that does nothing but make its own values (`inert`) runs as the file loads, first.
  const atLoad: string[] = [];
  let esmAtLoad: string | undefined;
  const flatReads = (text: string): string => {
    for (const [, m] of text.matchAll(/__yk_read_([\w$]+)/g)) {
      const name = m as string;
      if (placed.includes(name)) continue;
      const block = blocks.get(name);
      // Its statements read only its own names and `RegExp` (`inert`); its functions read what
      // they read when they are called, as they would have.
      if (block?.inert === true) {
        placed.push(name);
        owner.set(name, "");
        declared.set(name, declaredIn(block.text));
        atLoad.push(block.text);
        continue;
      }
      // An ES module runs as it is imported, after what it requests (its block runs them first):
      // as the file loads, as it would have. Only one placed so: two that nothing orders would run
      // in the order functions read them, not the order of their imports.
      if (block?.esm !== true || esmAtLoad !== undefined)
        throw new ClosureEmitError("ts", `${name} runs where a function first reads it`);
      esmAtLoad = name;
      placed.push(name);
      owner.set(name, "");
      declared.set(name, declaredIn(block.text));
      atLoad.push(flatReads(expand(block.text, [name], "")));
    }
    return byName(text, READ);
  };
  for (let i = 0; i < bodies.length; i++) bodies[i] = expand(bodies[i] as string, [], "");
  for (let i = 0; i < bodies.length; i++) bodies[i] = reads(bodies[i] as string, "");
  if (atLoad.length > 0) bodies.unshift(...atLoad);
  if (flat) {
    if (lazy.length > 0)
      throw new ClosureEmitError("ts", `${lazy[0]} runs where a function first reads it`);
    // What is left of a module object: none may be, its names are read by name.
    for (let i = 0; i < bodies.length; i++) {
      // `const x = x;` (or `const x: (…) => R = x;`, its type annotated), the read of a name a
      // module now declares in the file's scope; `M;`, a request of a module, which has run where
      // its statements are.
      const kept = filterCodeLines(
        bodies[i] as string,
        (l) =>
          !/^\s*const ([\w$]+)(?::.*)? = \1;$/.test(l) &&
          !placed.includes(/^\s*([\w$]+);$/.exec(l)?.[1] ?? ""),
      );
      const left = placed.find((m) => new RegExp(`(?<![\\w$])${m}(?![\\w$])`).test(kept));
      if (left !== undefined)
        throw new ClosureEmitError("ts", `${left} is read as a module object`);
      bodies[i] = kept;
    }
    for (let i = bodies.length - 1; i >= 0; i--)
      if ((bodies[i] as string).trim() === "") bodies.splice(i, 1);
    return;
  }
  const runners: string[] = [];
  for (let i = 0; i < lazy.length; i++) {
    const m = lazy[i] as string;
    placed.push(m);
    owner.set(m, m);
    declared.set(m, declaredIn(blocks.get(m)?.text as string));
    const text = reads(expand(blocks.get(m)?.text as string, [m], m), m);
    runners.push(
      [
        `let __yk_ran_${m} = false;`,
        `function __yk_run_${m}(): { exports: any; b: any } {`,
        `  if (!__yk_ran_${m}) {`,
        `    __yk_ran_${m} = true;`,
        mapCodeLines(text, (l) => (l.length > 0 ? `    ${l}` : l)),
        "  }",
        `  return ${m};`,
        "}",
      ].join("\n"),
    );
  }
  if (placed.length > 0)
    bodies.unshift(
      [
        "// The modules of their own, each run as a block where it first runs.",
        ...placed.map((m) => `const ${m}: { exports: any; b: any } = { exports: {}, b: {} };`),
        ...runners,
      ].join("\n"),
    );
}

/** The Node built-ins a read reads (#2128), a namespace's members' included. */
const hostModules = (r: ModuleRead): string[] =>
  "host" in r
    ? [r.host.module]
    : "namespace" in r
      ? Object.values(r.namespace).flatMap(hostModules)
      : [];

/**
 * A module's `require` over its table (#1958): one function for every module. Only the table's own
 * keys are modules: `require("toString")` is not found, not the prototype's function (lane:c's
 * plain-object audit, #1667 12-30).
 */
export const REQUIRE_TEXT = [
  "function __yk_require(table: Record<string, () => { exports: any }>): (s: string) => any {",
  "  return (s: string) => {",
  "    const r = Object.hasOwn(table, s) ? table[s] : undefined;",
  "    if (r === undefined) throw new Error(`Cannot find module '${s}'`);",
  "    return r().exports;",
  "  };",
  "}",
].join("\n");

/**
 * The names each module of its own has read from outside it (#1958), by module: a definition it
 * binds, a name an atom reads, an import, an export, a root's name. Only those get a getter.
 */
function bindingReads(closure: GraphClosure): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (module: string, name: string) => {
    const s = out.get(module) ?? new Set<string>();
    s.add(name);
    out.set(module, s);
  };
  const visit = (r: ModuleRead): void => {
    if ("binding" in r) add(r.binding.module, r.binding.name);
    else if ("namespace" in r) for (const m of Object.values(r.namespace)) visit(m);
  };
  for (const a of closure.atoms) {
    if (a.binding !== undefined) add(a.binding.module, a.binding.name);
    for (const r of Object.values(a.reads ?? {})) visit(r);
    for (const i of a.module?.imports ?? []) visit(i.read);
    for (const r of Object.values(a.module?.exports ?? {})) visit(r);
  }
  // A root a module of its own declares is read from it by name.
  for (const n of closure.exports)
    for (const a of closure.atoms)
      if (a.module !== undefined && (moduleDeclares(a) ?? []).includes(n)) add(a.name, n);
  return out;
}

/** The name a Node built-in module (`node:<name>`) is imported under. */
const hostModuleName = (m: string): string => `__yk_${m.replace(/[^A-Za-z0-9]/g, "_")}`;

/**
 * A module atom's TypeScript as statements: its imports and exports taken off, and whether it reads
 * the module's own `module` object.
 */
function moduleText(code: string): { text: string; readsModule: boolean } {
  const text = filterCodeLines(
    code,
    (l) =>
      !/^import\s/.test(l) &&
      !/^export \{ [\w$, ]+ \};$/.test(l) &&
      l !== "export default __yakccExportDefault;",
  ).trim();
  return { text, readsModule: /\bmodule\b/.test(text) };
}

/**
 * The closure as one native module: each function atom a function statement, each module atom its
 * statements (declaring its names), the exports the module's. A module atom that is a module of
 * its own (`module`) is not in it: see closureModules.
 */
export function closureModule(closure: GraphClosure, id = "closure"): NativeModule {
  const bindings: Record<string, { module: string; name: string; cell?: true }> = {};
  // A module's cell-held name, bound to its cell (withCells): read through it (#2022).
  const cell = (module: string, name: string): { cell?: true } =>
    closure.atoms.find((m) => m.name === module)?.cells?.includes(name) === true
      ? { cell: true }
      : {};
  for (const a of closure.atoms)
    if (a.binding !== undefined)
      put(bindings, a.name, {
        module: a.binding.module,
        name: a.binding.name,
        ...cell(a.binding.module, a.binding.name),
      });
  // A module's names a function defined outside it reads (#1832): the closure's module reads each
  // from that module where it is read, as it reads a definition the module binds, or the module's
  // exports. One name, one read.
  const moduleExports: Record<string, string> = {};
  for (const a of closure.atoms)
    for (const [n, r] of Object.entries(a.reads ?? {})) {
      const bound = own(bindings, n);
      const exported = own(moduleExports, n);
      const had: ClosureRead | undefined =
        bound !== undefined
          ? { binding: bound }
          : exported !== undefined
            ? { exports: { module: exported } }
            : undefined;
      if (had !== undefined && JSON.stringify(had) !== JSON.stringify(r))
        throw new Error(
          `${n} is read as ${JSON.stringify(r)} and as ${JSON.stringify(had)}, which one module of the closure cannot both bind`,
        );
      if (
        closure.atoms.some(
          (b) =>
            b.module === undefined &&
            b.binding === undefined &&
            (moduleDeclares(b) ?? [b.name]).includes(n),
        )
      )
        throw new Error(
          `${a.name} reads ${n} from ${readModule(r)}, which the closure's own module binds too`,
        );
      if ("binding" in r)
        put(bindings, n, {
          module: r.binding.module,
          name: r.binding.name,
          ...cell(r.binding.module, r.binding.name),
        });
      else put(moduleExports, n, r.exports.module);
    }
  // An export a module of its own declares (a module root's names): read from it.
  const flat = new Set(
    closure.atoms
      .filter((a) => a.module === undefined && a.binding === undefined)
      .flatMap((a) => moduleDeclares(a) ?? [a.name]),
  );
  // An ES module root's export (#1882): the closure re-exports it, as an ES module whose export it
  // is, its root run first (resolved through the root's record when the closure's module runs).
  const reexports: Record<string, { module: string; name: string }> = {};
  for (const n of closure.exports)
    if (!flat.has(n) && own(bindings, n) === undefined) {
      const esm = closure.atoms.find((a) => own(a.module?.exports, n) !== undefined);
      if (esm !== undefined) {
        // A module's anonymous export (#1832) is its `module.exports`: a CommonJS module's default.
        const read = own(esm.module?.exports, n);
        const to =
          read !== undefined &&
          "exports" in read &&
          read.exports.module === esm.name &&
          read.exports.name === undefined &&
          esm.module?.esm === undefined
            ? { module: esm.name, name: "default" }
            : { module: esm.name, name: n };
        put(reexports, n, to);
        continue;
      }
      const owner = closure.atoms.find(
        (a) => a.module !== undefined && (moduleDeclares(a) ?? []).includes(n),
      );
      if (owner !== undefined)
        put(bindings, n, { module: owner.name, name: n, ...cell(owner.name, n) });
    }
  const statements = closure.atoms
    .filter((a) => a.module === undefined && a.binding === undefined)
    .map((a) => {
      const declares = moduleDeclares(a);
      return declares !== undefined
        ? { kind: "statement" as const, declares: [...declares], graph: a.graph }
        : { kind: "function" as const, declares: [a.name], graph: a.graph };
    });
  if (Object.keys(reexports).length > 0) {
    // Its exports object is its namespace: each export, its own binding's or the root's.
    const exports: Record<string, { local: string } | { module: string; name: string }> = {};
    for (const n of closure.exports) {
      const r = own(reexports, n);
      put(exports, n, r ?? { local: n });
      if (r === undefined && own(bindings, n) !== undefined)
        throw new Error(
          `the export ${n} is read from another module's binding, which an ES closure module does not re-export`,
        );
    }
    return {
      id,
      statements,
      esm: {
        imports: {},
        exports,
        stars: [],
        deps: [...new Set(Object.values(reexports).map((r) => r.module))],
      },
      ...(Object.keys(bindings).length > 0 ? { bindings } : {}),
      ...(Object.keys(moduleExports).length > 0 ? { moduleExports } : {}),
    };
  }
  return {
    id,
    statements: [
      ...statements,
      {
        kind: "statement" as const,
        declares: [],
        graph: exportsGraph(closure.exports),
      },
    ],
    ...(Object.keys(bindings).length > 0 ? { bindings } : {}),
    ...(Object.keys(moduleExports).length > 0 ? { moduleExports } : {}),
  };
}

/**
 * The closure as native modules (#1651): its own module (closureModule), and each module atom that
 * is a module of its own as a CommonJS module, under its atom's name, its `require`s to theirs.
 */
export function closureModules(closure: GraphClosure, id = "closure"): NativeModule[] {
  // A Node built-in module is the host's: a native program has none (refused, not guessed).
  for (const a of closure.atoms)
    for (const [s, m] of Object.entries(a.module?.requires ?? {}))
      if (m.startsWith("node:"))
        throw new Error(
          `${a.name} requires ${JSON.stringify(s)}, Node's built-in ${m}: a native program has no Node built-ins`,
        );
  const own = closure.atoms.flatMap((a) =>
    a.module === undefined
      ? []
      : [
          {
            id: a.name,
            // A module stored as its statements (#1958): those the closure keeps, as a program's.
            statements:
              a.parts !== undefined
                ? a.parts.map((p) => ({ kind: p.kind, declares: [...p.declares], graph: p.graph }))
                : [
                    {
                      kind: "statement" as const,
                      declares: [...(moduleDeclares(a) ?? [])],
                      graph: a.graph,
                    },
                  ],
            requires: a.module.requires,
            // An ES module (#1882): linked as a program's are, its requests run first.
            ...(a.module.esm !== undefined
              ? { esm: { ...a.module.esm, deps: [...(a.module.requests ?? [])] } }
              : {}),
          },
        ],
  );
  const modules = [closureModule(closure, id), ...own];
  // What the C library's startup sets (the page size malloc reads, the thread's locale): the
  // closure runs it first, as a program's startup runs it before main. Its atoms are musl's, as
  // the closure's own calls into the C library are (DEC-CLI-SHAVE-RAISED-LIBC-001).
  // (A closure that reaches the startup only through the thread pointer reads no static itself:
  // its statics are then the C library's alone.)
  let statics = closure.statics;
  if (needsLibcStartup(modules)) {
    const main = modules[0] as NativeModule;
    modules[0] = { ...main, statements: [...libcStartup(main), ...main.statements] };
    statics ??= new Map(Object.entries(LIBC_STATICS));
  }
  // Its C statics, each a cell and a getter in the module that reads it (native-statics.ts); one
  // the closure's units do not define is refused, not lowered as a trap.
  if (statics === undefined) return modules;
  const missing = undefinedStatics(modules, statics);
  if (missing.length > 0)
    throw new Error(
      `the static${missing.length > 1 ? "s" : ""} ${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no definition in the closure's units`,
    );
  return withStatics(modules, statics);
}

/** musl's startup (`atoms/libc.ts`): it sets the C library's state before anything reads it. */
const LIBC_INIT = "yk_musl_init";

/**
 * The C library's startup as statements of a module: each function it calls, and what those call,
 * that the module does not declare already (the same atoms: musl's), then its call.
 */
function libcStartup(module: NativeModule): NativeModule["statements"] {
  const declared = new Set(module.statements.flatMap((st) => st.declares));
  const names = new Set<string>();
  const todo = [LIBC_INIT];
  while (todo.length > 0) {
    const n = todo.pop() as string;
    if (names.has(n)) continue;
    const source = LIBC_ATOM_SOURCES[n]?.source;
    if (source === undefined)
      throw new Error(`the C library's startup calls ${n}, which it does not define`);
    names.add(n);
    for (const m of source.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      const callee = m[1] as string;
      if (callee !== "f" && Object.hasOwn(LIBC_ATOM_SOURCES, callee)) todo.push(callee);
    }
  }
  return [
    ...[...names]
      .filter((n) => !declared.has(n))
      .sort()
      .map((n) => ({
        kind: "function" as const,
        declares: [n],
        graph: liftAtom((LIBC_ATOM_SOURCES[n] as { source: string }).source),
      })),
    { kind: "statement" as const, declares: [], graph: liftAtom(`${LIBC_INIT}();`) },
  ];
}

/** `module.exports = { a, b }`, lifted. */
const exportsGraph = (names: readonly string[]): DucGraph =>
  liftAtom(`module.exports = { ${names.join(", ")} };`);

/** LLVM: the closure's module, its text, and the symbol that initializes it and gives its exports. */
export const llvmClosureBackend: GraphBackend = {
  target: "llvm",
  lower(input, options) {
    const closure = checked("llvm", input);
    const name = baseName(options);
    const lowered = refusing("llvm", name, () => emitNativeModules(closureModules(closure, name)));
    const symbol = lowered.symbols[name] ?? "";
    return [
      { path: `${name}.ll`, contents: lowered.ir },
      { path: `${name}.symbol`, contents: `${symbol}\n` },
    ];
  },
};

/**
 * Native: the closure's module compiled for the target by llc, and the runtime by clang. With
 * `emit: "obj"` the two relocatable objects; otherwise one, the two linked by the system linker
 * (`ld -r`), for the caller to link into its program.
 */
export const nativeClosureBackend: GraphBackend = {
  target: "native",
  lower(input, options) {
    const closure = checked("native", input);
    const name = baseName(options);
    const target = options?.nativeTarget ?? "x86_64-linux";
    if (NATIVE_TARGETS[target] === undefined)
      throw new ClosureEmitError("native", `unknown target ${target}`);
    const lowered = refusing("native", name, () =>
      emitNativeModules(closureModules(closure, name)),
    );
    const symbol = lowered.symbols[name] ?? "";
    const object = refusing("native", name, () =>
      compileObject({ ir: lowered.ir, symbol, params: [], result: "i64" }, { target }),
    );
    const runtime = refusing("native", "runtime", () => compileRuntime({ target }));
    const symbolFile = { path: `${name}.symbol`, contents: `${symbol}\n` };
    if (options?.emit === "obj")
      return [
        { path: `${name}.o`, contents: object },
        { path: "yk.o", contents: runtime },
        symbolFile,
      ];
    return [{ path: `${name}.o`, contents: linkRelocatable(object, runtime) }, symbolFile];
  },
};

/** Two relocatable objects linked into one by the system linker. */
function linkRelocatable(a: Uint8Array, b: Uint8Array): Uint8Array {
  const work = mkdtempSync(join(tmpdir(), "yakcc-emit-"));
  try {
    writeFileSync(join(work, "a.o"), a);
    writeFileSync(join(work, "b.o"), b);
    const r = spawnSync(
      "ld",
      ["-r", "-o", join(work, "out.o"), join(work, "a.o"), join(work, "b.o")],
      {
        encoding: "utf8",
      },
    );
    if (r.status !== 0)
      throw new ClosureEmitError("native", `ld -r failed: ${r.error?.message ?? r.stderr}`);
    return new Uint8Array(readFileSync(join(work, "out.o")));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The names of the closure's atoms a graph references, its closures' references included. */
function referenced(g: DucGraph, names: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const visit = (graph: DucGraph): void => {
    for (const n of graph.nodes) {
      if (n.diamond !== undefined && names.has(n.diamond.symbol)) out.add(n.diamond.symbol);
      if (n.closure !== undefined) visit(n.closure);
    }
  };
  visit(g);
  return out;
}

/**
 * One root of a closure as one function, for the backends that lower one function (WasmGC, JVM):
 * the atoms it reaches declared inside it, each as its TypeScript, the whole lifted again (the
 * TypeScript round trip is exact). The root's contract types are its boundary.
 */
export function inlined(
  target: EmitTarget,
  closure: GraphClosure,
  root: string,
): { graph: DucGraph; signature: EmitSignature } {
  const ownModule = closure.atoms.find((a) => a.module !== undefined);
  if (ownModule !== undefined)
    throw new ClosureEmitError(
      target,
      `${ownModule.name}: a CommonJS module of its own (${ownModule.module?.id}) is not lowered by this backend yet`,
    );
  const byName = bindings(closure);
  const names = new Set(byName.keys());
  const atom = byName.get(root) as ClosureAtom;
  const signature =
    own(closure.signatures, root) ??
    (moduleDeclares(atom) === undefined ? atom.signature : undefined);
  if (signature === undefined)
    throw new ClosureEmitError(target, `${root}: the root's contract types are needed`);
  // The atoms the root reaches (by their names); the root itself among them when it recurses (its
  // own name inside it then the declared copy), and always when it is a module's.
  const reach = new Set<ClosureAtom>(moduleDeclares(atom) !== undefined ? [atom] : []);
  const todo = [atom];
  for (let a = todo.pop(); a !== undefined; a = todo.pop())
    for (const r of referenced(a.graph, names)) {
      const b = byName.get(r) as ClosureAtom;
      if (!reach.has(b)) {
        reach.add(b);
        todo.push(b);
      }
    }
  if (reach.size === 0) return { graph: atom.graph, signature };
  const typescript = (a: ClosureAtom, signature?: EmitSignature): string => {
    const code = refusing(target, a.name, () =>
      emitTypeScript(a.graph, signature, { name: a.name }),
    );
    if (/^import\s/m.test(code))
      throw new ClosureEmitError(
        target,
        `${a.name}: an atom with imports cannot be declared inside another`,
      );
    return code.trim();
  };
  let readsModule = false;
  const inner = closure.atoms
    .filter((a) => reach.has(a))
    .map((a) => {
      if (moduleDeclares(a) === undefined) return typescript(a).replace(/^export\s+/gm, "");
      const m = moduleText(typescript(a));
      readsModule ||= m.readsModule;
      return m.text;
    });
  if (readsModule) inner.unshift("const module = { exports: {} };");
  // A module's name: a function of the signature's arity calling it.
  const params = signature.inputs.map((_, i) => `a${i}`).join(", ");
  const outer =
    moduleDeclares(atom) !== undefined
      ? [`export function ${root}(${params}) {`, `return ${root}(${params});`, "}"]
      : typescript(atom, signature).split("\n");
  const header = outer.findIndex((l) => /\{\s*$/.test(l));
  if (header < 0) throw new ClosureEmitError(target, `${root}: the emitted function has no body`);
  const source = [...outer.slice(0, header + 1), ...inner, ...outer.slice(header + 1)].join("\n");
  return { graph: refusing(target, root, () => liftAtom(source)), signature };
}

/** WasmGC: each root, with the atoms it reaches inside it, a module exporting `f` (`<root>.wasm`). */
export const wasmGcClosureBackend: GraphBackend = {
  target: "wasm-gc",
  lower(input) {
    const closure = noReads("wasm-gc", checked("wasm-gc", input));
    return closure.exports.map((root) => {
      const { graph, signature } = inlined("wasm-gc", closure, root);
      const m = refusing("wasm-gc", root, () => emitWasmGc(graph, signature));
      return { path: `${root}.wasm`, contents: m.bytes };
    });
  },
};

/** JVM: each root, with the atoms it reaches inside it, as class files (`<root>/Yk.class`'s `f`). */
export const jvmClosureBackend: GraphBackend = {
  target: "jvm",
  lower(input) {
    const closure = noReads("jvm", checked("jvm", input));
    return closure.exports.flatMap((root) => {
      const { graph, signature } = inlined("jvm", closure, root);
      const m = refusing("jvm", root, () => emitJvm(graph, signature));
      return [...m.classes]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([cls, bytes]) => ({ path: `${root}/${cls}.class`, contents: bytes }));
    });
  },
};

/** The emitted function's header renamed from `f`, exactly where the emitter writes it. */
function renamed(target: EmitTarget, code: string, header: string, to: string): string {
  if (!code.includes(header))
    throw new ClosureEmitError(target, `the emitter's function header ${header} was not found`);
  return code.replace(header, to);
}

/** Python: the prelude, then each atom a function under the name it is referenced by. */
export const pythonClosureBackend: GraphBackend = {
  target: "python",
  lower(input, options) {
    const closure = noLeaves(
      "python",
      functionsOnly("python", noReads("python", checked("python", input))),
    );
    const defs = closure.atoms.map((a) =>
      renamed(
        "python",
        refusing("python", a.name, () => emitPython(a.graph)),
        "def f(",
        `def ${a.name}(`,
      ),
    );
    const all = `__all__ = [${closure.exports.map((e) => JSON.stringify(e)).join(", ")}]\n`;
    return [{ path: `${baseName(options)}.py`, contents: [PY_PRELUDE, ...defs, all].join("\n") }];
  },
};

/**
 * A backend with no modules of their own reads no module's binding (#1832): an atom that reads one
 * is refused, naming it, not lowered reading a name nothing binds.
 */
function noReads(target: EmitTarget, closure: GraphClosure): GraphClosure {
  for (const a of closure.atoms)
    for (const [n, r] of Object.entries(a.reads ?? {}))
      throw new ClosureEmitError(
        target,
        `${a.name} reads ${n} from the module ${readModule(r)}, which this backend does not lower (emit to ts, llvm or native)`,
      );
  return closure;
}

/** The source-language backends lower functions; a module's statements are refused (#1313). */
function functionsOnly(target: EmitTarget, closure: GraphClosure): GraphClosure {
  for (const a of closure.atoms)
    if (moduleDeclares(a) !== undefined)
      throw new ClosureEmitError(
        target,
        `${a.name}: a module's statements (declaring ${moduleDeclares(a)?.join(", ")}) are not lowered by this backend yet`,
      );
  return closure;
}

/** A name as a Go or Rust identifier. */
const ident = (name: string): string => name.replace(/[^A-Za-z0-9_]/g, "_");

/**
 * Go: the prelude (package main), each atom `Atom_<name>`, and each reference's `Ref_<name>` bound
 * to it when the package initializes (an initializer would be a cycle for atoms that recurse).
 */
export const goClosureBackend: GraphBackend = {
  target: "go",
  lower(input, options) {
    const closure = noLeaves("go", functionsOnly("go", noReads("go", checked("go", input))));
    const defs = closure.atoms.map((a) =>
      renamed(
        "go",
        refusing("go", a.name, () => emitGo(a.graph)),
        "func f(",
        `func Atom_${ident(a.name)}(`,
      ),
    );
    const refs = closure.atoms.map((a) => `var Ref_${ident(a.name)} any`);
    const init = [
      "func init() {",
      ...closure.atoms.map((a) => `\tRef_${ident(a.name)} = Atom_${ident(a.name)}`),
      "}",
      "",
    ];
    return [
      {
        path: `${baseName(options)}.go`,
        contents: [GO_PRELUDE, ...refs, "", ...defs, ...init].join("\n"),
      },
    ];
  },
};

/** Rust: the prelude, each atom `Atom_<name>`, and each reference's `Ref_<name>()` its value. */
export const rustClosureBackend: GraphBackend = {
  target: "rust",
  lower(input, options) {
    const closure = noLeaves(
      "rust",
      functionsOnly("rust", noReads("rust", checked("rust", input))),
    );
    const defs = closure.atoms.map((a) =>
      renamed(
        "rust",
        refusing("rust", a.name, () => emitRust(a.graph)),
        "pub fn f(",
        `pub fn Atom_${ident(a.name)}(`,
      ),
    );
    const refs = closure.atoms.map(
      (a) => `pub fn ${referenceName(a.name)}() -> V {\n    fun(Atom_${ident(a.name)})\n}\n`,
    );
    return [
      {
        path: `${baseName(options)}.rs`,
        contents: [RUST_PRELUDE, ...defs, ...refs].join("\n"),
      },
    ];
  },
};

export const CLOSURE_BACKENDS: Readonly<Record<EmitTarget, GraphBackend>> = {
  ts: tsClosureBackend,
  llvm: llvmClosureBackend,
  native: nativeClosureBackend,
  "wasm-gc": wasmGcClosureBackend,
  jvm: jvmClosureBackend,
  python: pythonClosureBackend,
  go: goClosureBackend,
  rust: rustClosureBackend,
};

/** A closure emitted to a target. */
export function emitClosure(
  closure: GraphClosure,
  target: EmitTarget,
  options?: BackendOptions,
): readonly EmittedFile[] {
  return CLOSURE_BACKENDS[target].lower(closure, options);
}
