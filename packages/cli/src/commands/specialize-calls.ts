// SPDX-License-Identifier: Apache-2.0
/**
 * Rule 7 and rule 8 for `yakcc specialize` (#2022, DEC-SPECIALIZE-001): what a root's module names
 * are, read by running, and which of its calls the reduction may evaluate.
 *
 * A probe root returns the values of the root's linked free names. It is collected and emitted as
 * the root is, in the root's closure, so each name is the value the root would read. It is emitted
 * with each function tagged with where its graph makes it (`tagFunctions`).
 *
 * - **A module constant (rule 8)** is a free name whose value is plain data, which the module's
 *   graph captures into no function but the root's own, and never writes.
 * - **A call (rule 7)** of a free name's member chain is evaluated when:
 *   - every member the chain reads is a data property;
 *   - the function it reaches is tagged;
 *   - that function's graph is established by `purityOf`: helpers known by their graph, cells
 *     holding them, and other functions of the module established the same way.
 *
 *   It runs in the sandbox, on copies, under a time limit. Its result, and its arguments after it,
 *   must be plain data.
 */
import vm from "node:vm";
import { type GraphRootRef, collectClosure } from "@yakcc/compile";
import { canonicalize, specHash as specHashOf } from "@yakcc/contracts";
import {
  type CallEvaluator,
  type CallSummary,
  type ClosureAtom,
  type DucGraph,
  type DucNode,
  type GraphClosure,
  LIFTER_VERSION,
  type Literal,
  type ModulePart,
  type ValueId,
  emitClosure,
  knownHelper,
  packGraph,
  purityOf,
} from "@yakcc/duc";
import { loadFunction } from "@yakcc/mcp-registry/behavior";
import type { DucImplementationRow, Registry } from "@yakcc/registry";

/**
 * The module (`<pkg>/<file>`) the root catalog names a root from: its one exported home, else its
 * one home. A graph derived from it (a probe, a specialization) is read in that module too (#1958).
 */
export async function homeOf(registry: Registry, graphRoot: string): Promise<string | undefined> {
  const homes = ((await registry.listRootNames?.()) ?? []).filter((r) => r.graphRoot === graphRoot);
  const exported = new Set(homes.filter((r) => r.exported).map((r) => `${r.pkg}/${r.file}`));
  const all = new Set(homes.map((r) => `${r.pkg}/${r.file}`));
  return exported.size === 1 ? [...exported][0] : all.size === 1 ? [...all][0] : undefined;
}

/** What a root's module gives the reduction: its constants, and the calls it can evaluate. */
export interface LinkedCalls {
  readonly constants: Readonly<Record<string, Literal>>;
  readonly evaluateCall: CallEvaluator;
}

const PROBE_CONTRACT = {
  name: "__yakccProbe",
  inputs: [],
  outputs: [{ name: "result", type: "unknown" }],
  preconditions: [],
  postconditions: [],
  invariants: [],
  effects: [],
  level: "L0" as const,
};

/** How long one evaluated call may run (ms). */
const CALL_TIMEOUT_MS = 1000;
/** How deep a module function's own calls of the module's functions are followed. */
const MAX_DEPTH = 4;

/**
 * Literals cross the sandbox as JSON, `undefined` marked. Plain data only: an object whose
 * prototype is the sandbox's own Object.prototype (or an array), no accessors, no cycles.
 */
const CODEC = `
var __yk = {
  plain: function plain(v, depth) {
    if (depth > 32) return false;
    if (v === null || v === undefined || typeof v === "boolean" || typeof v === "string") return true;
    if (typeof v === "number") return isFinite(v);
    if (typeof v !== "object") return false;
    var array = Array.isArray(v);
    if (!array && Object.getPrototypeOf(v) !== Object.prototype) return false;
    var keys = Object.getOwnPropertyNames(v);
    for (var i = 0; i < keys.length; i++) {
      if (array && keys[i] === "length") continue;
      var d = Object.getOwnPropertyDescriptor(v, keys[i]);
      if (!("value" in d) || !d.enumerable || !plain(d.value, depth + 1)) return false;
    }
    return Object.getOwnPropertySymbols(v).length === 0;
  },
  enc: function (v) {
    return JSON.stringify(v, function (k, x) { return x === undefined ? { "$yakccUndefined": 1 } : x; });
  },
  dec: function (s) {
    return JSON.parse(s, function (k, x) {
      return x !== null && typeof x === "object" && x["$yakccUndefined"] === 1 ? undefined : x;
    });
  },
};
`;
const decode = (s: string): unknown =>
  JSON.parse(s, (_k, x: unknown) =>
    x !== null && typeof x === "object" && (x as Record<string, unknown>).$yakccUndefined === 1
      ? undefined
      : x,
  );
const encode = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x === undefined ? { $yakccUndefined: 1 } : x));

/** The closure source as `closureSource` writes it, with the functions tagged. */
function taggedSource(closure: GraphClosure): string {
  const text = emitClosure(closure, "ts", { tagFunctions: true })
    .filter((f) => f.path.endsWith(".ts") && !f.path.endsWith(".d.ts"))
    .map((f) =>
      typeof f.contents === "string" ? f.contents : new TextDecoder().decode(f.contents),
    )
    .join("\n");
  const lines = text.split("\n");
  let start = 0;
  while (start < lines.length && /^\s*\/\//.test(lines[start] as string)) start++;
  return lines.slice(start).join("\n");
}

/**
 * The root's module names, read by running a probe in the root's closure; undefined when the root
 * links no free name, or the probe does not emit or load (nothing is then evaluated).
 */
export async function linkedCalls(
  registry: Registry,
  graph: DucGraph,
  /** The root itself: collected with the probe, so its module's statements are the ones it keeps. */
  root: GraphRootRef,
  /** Where the root is defined: the module atom that binds it, and the name it binds it under. */
  binding: { readonly module: string; readonly name: string } | undefined,
): Promise<LinkedCalls | undefined> {
  const diamonds = new Map<string, DucNode>();
  for (const n of graph.nodes)
    if (
      n.kind === "diamond-source" &&
      n.diamond?.spec !== undefined &&
      n.diamond.symbol !== "require" &&
      !diamonds.has(n.diamond.symbol)
    )
      diamonds.set(n.diamond.symbol, n);
  if (diamonds.size === 0) return undefined;
  const symbols = [...diamonds.keys()];

  // The probe: `function () { return [a, b, ..]; }` over the root's own linked names.
  const sources = symbols.map((s) => diamonds.get(s) as DucNode);
  const list = "v_probe_list" as ValueId;
  const probe: DucGraph = {
    nodes: [
      ...sources,
      {
        id: "n_probe_list" as DucNode["id"],
        kind: "op",
        label: "ArrayLiteral",
        inputs: sources.map((n) => n.outputs[0] as ValueId),
        outputs: [list],
      },
    ],
    values: [...sources.map((n) => n.outputs[0] as ValueId), list],
    obs: [list],
  };
  const packed = packGraph(probe);
  const hash = specHashOf(PROBE_CONTRACT);
  const row: DucImplementationRow = {
    specHash: hash,
    specCanonicalBytes: canonicalize(
      PROBE_CONTRACT as unknown as Parameters<typeof canonicalize>[0],
    ),
    graphIdentity: packed.identity,
    graphRoot: packed.root,
    formatVersion: packed.formatVersion,
    lifterVersion: LIFTER_VERSION,
    structure: packed.structure,
    links: packed.links as unknown as DucImplementationRow["links"],
  };
  const overlay = new Proxy(registry, {
    get(target, prop, receiver) {
      if (prop === "getDucImplementation")
        return async (s: string, r: string) =>
          s === hash && r === packed.root ? row : target.getDucImplementation(s, r);
      if (prop === "getDucContract")
        return async (s: string) =>
          s === hash ? row.specCanonicalBytes : target.getDucContract(s);
      if (prop === "listDucImplementations")
        return async (s: string) => (s === hash ? [packed.root] : target.listDucImplementations(s));
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  // The probe is the root's module's, as the root is: a statement several modules share (Babel's
  // `var _merge = ..` in isURL.js and isFQDN.js) is read from that one (#1958).
  const rootGraphRoot = packGraph(graph).root;
  const home = root.module ?? (await homeOf(registry, rootGraphRoot));
  let closure: GraphClosure;
  let context: vm.Context;
  try {
    const ref: GraphRootRef = {
      specHash: hash,
      graphRoot: packed.root,
      ...(home !== undefined ? { module: home } : {}),
    };
    closure = await collectClosure(overlay, [ref, root]);
    const loaded = loadFunction(taggedSource(closure), closure.exports[0], { ownRequire: true });
    context = loaded.context as vm.Context;
    vm.runInContext(CODEC, context, { timeout: CALL_TIMEOUT_MS });
    (context as { __probe?: unknown }).__probe = loaded.fn;
    vm.runInContext("var __ykValues = __probe();", context, { timeout: CALL_TIMEOUT_MS });
  } catch {
    return undefined;
  }
  const run = (code: string): unknown => {
    try {
      return decode(vm.runInContext(code, context, { timeout: CALL_TIMEOUT_MS }) as string);
    } catch {
      return undefined;
    }
  };

  const atoms = new Map(closure.atoms.map((a) => [a.name, a] as const));
  const bySpec = new Map(
    closure.atoms.filter((a) => a.specHash !== undefined).map((a) => [a.specHash, a] as const),
  );

  const rootModule = closure.atoms.find((a) =>
    a.parts?.some((p) => p.kind === "function" && packGraph(p.graph).root === rootGraphRoot),
  );
  const rootIdentity = packGraph(graph).identity;
  // A module stored as its statements: all of them, from its record, kept by the closure or not (a
  // function it exports can be called by anyone).
  let statements: readonly RecordStatement[] | undefined;
  if (rootModule?.module !== undefined)
    for (const m of await registry.listDucModules()) {
      const record = JSON.parse(m.record) as { id?: string; statements?: RecordStatement[] };
      if (record.id === rootModule.module.id && record.statements !== undefined)
        statements = record.statements;
    }
  // Rule 8: plain data the module captures into the root's function alone, and never writes.
  const constants: Record<string, Literal> = {};
  symbols.forEach((symbol, i) => {
    const spec = diamonds.get(symbol)?.diamond?.spec;
    // A module stored as its statements links each name to its statement; the root's own module is
    // the one whose parts hold the root.
    const module = rootModule ?? (spec !== undefined ? bySpec.get(spec) : undefined);
    if (module === undefined) return;
    // A module stored as its statements: the root is one of its parts, by its graph.
    const isConstant =
      module.parts !== undefined
        ? statements !== undefined &&
          onlyTheRootPartReads(module.parts, statements, symbol, rootGraphRoot, rootIdentity)
        : binding !== undefined &&
          module.name === binding.module &&
          onlyTheRootReads(module.graph, symbol, binding.name);
    if (!isConstant) return;
    const value = run(
      `(function(){ var v = __ykValues[${i}]; return __yk.plain(v, 0) ? __yk.enc({ v: v }) : "null"; })()`,
    ) as { v: Literal } | null | undefined;
    if (value !== null && value !== undefined) constants[symbol] = value.v;
  });

  // Rule 7: each function a call reaches, established once.
  const established = new Map<string, CallSummary | undefined>();
  const evaluateCall: CallEvaluator = (call) => {
    const i = symbols.indexOf(call.symbol);
    if (i < 0) return undefined;
    const reached = run(`(function(){
      var f = __ykValues[${i}], recv;
      var path = ${JSON.stringify(call.path)};
      for (var k = 0; k < path.length; k++) {
        if (f === null || (typeof f !== "object" && typeof f !== "function")) return "null";
        var o = f, d;
        while (o !== null && (d = Object.getOwnPropertyDescriptor(o, path[k])) === undefined) o = Object.getPrototypeOf(o);
        if (d === undefined || !("value" in d)) return "null";
        recv = f; f = d.value;
      }
      globalThis.__ykCallee = f; globalThis.__ykReceiver = recv;
      return typeof f === "function" && typeof f.__yakccNode === "string" ? __yk.enc(f.__yakccNode) : "null";
    })()`) as string | null | undefined;
    if (typeof reached !== "string") return undefined;
    let summary = established.get(reached);
    if (!established.has(reached)) {
      summary = establish(reached, atoms, 0);
      established.set(reached, summary);
    }
    if (summary === undefined) return undefined;
    const out = run(`(function(){
      var args = __yk.dec(${JSON.stringify(encode(call.args))});
      var result = __ykCallee.apply(${call.method ? "__ykReceiver" : "undefined"}, args);
      if (!__yk.plain(result, 0)) return "null";
      for (var k = 0; k < args.length; k++) if (!__yk.plain(args[k], 0)) return "null";
      var is = args.indexOf(result);
      return __yk.enc({ value: result, argsAfter: args, resultIs: is });
    })()`) as { value: Literal; argsAfter: Literal[]; resultIs: number } | null | undefined;
    if (out === null || out === undefined) return undefined;
    return {
      value: out.value,
      argsAfter: out.argsAfter,
      ...(typeof out.resultIs === "number" &&
      out.resultIs >= 0 &&
      typeof out.argsAfter[out.resultIs] === "object"
        ? { resultIs: out.resultIs }
        : {}),
      calleeReadsData: true,
    };
  };
  return { constants, evaluateCall };
}

/** The closure node a tag names (`<atom>:<path>`): its graph, and the graph that makes it. */
function nodeOf(
  tag: string,
  atoms: ReadonlyMap<string, ClosureAtom>,
): { node: DucNode; parent: DucGraph } | undefined {
  const at = tag.lastIndexOf(":");
  const key = /^(.*)#(\d+)$/.exec(tag.slice(0, at));
  const atom = atoms.get(key !== null ? (key[1] as string) : tag.slice(0, at));
  if (atom === undefined) return undefined;
  const top = key !== null ? atom.parts?.[Number(key[2])]?.graph : atom.graph;
  if (top === undefined) return undefined;
  const ids = tag
    .slice(at + 1)
    .replace(/^\$/, "")
    .split("_")
    .filter((s) => s !== "");
  let parent = top;
  let node: DucNode | undefined;
  for (const [k, id] of ids.entries()) {
    node = parent.nodes.find((n) => n.id === id);
    if (node === undefined) return undefined;
    if (k < ids.length - 1) {
      if (node.closure === undefined) return undefined;
      parent = node.closure;
    }
  }
  return node?.closure !== undefined ? { node, parent } : undefined;
}

/** A tagged function's summary, established from its graph; undefined when it is not. */
function establish(
  tag: string,
  atoms: ReadonlyMap<string, ClosureAtom>,
  depth: number,
): CallSummary | undefined {
  // A module stored as its statements: `<atom>#<part>:` is a function part itself.
  const part = /^(.*)#(\d+):$/.exec(tag);
  if (part !== null) {
    const atom = atoms.get(part[1] as string);
    return atom?.parts !== undefined ? partSummary(atom.parts, Number(part[2]), depth) : undefined;
  }
  const found = nodeOf(tag, atoms);
  if (found === undefined) return undefined;
  return summaryOf(found.node, found.parent, depth);
}

/** A function a module's graph makes: its summary, its captures established in that graph. */
function summaryOf(node: DucNode, parent: DucGraph, depth: number): CallSummary | undefined {
  if (node.closure === undefined || depth > MAX_DEPTH) return undefined;
  const helper = knownHelper(packGraph(node.closure).identity);
  if (helper !== undefined) return helper;
  const producer = new Map<string, DucNode>();
  for (const n of parent.nodes) for (const v of n.outputs) producer.set(v, n);
  const called = new Map<number, CallSummary>();
  const cells = new Map<number, CallSummary>();
  node.inputs.forEach((v, i) => {
    const p = producer.get(v);
    if (p?.closure !== undefined) {
      const s = summaryOf(p, parent, depth + 1);
      if (s !== undefined) called.set(i, s);
      return;
    }
    if (p?.label === 'object:["value"]') {
      const s = cellHelper(v, parent);
      if (s !== undefined) cells.set(i, s);
    }
  });
  const purity = purityOf(node.closure, () => undefined, {
    count: node.inputs.length,
    called,
    cells,
  });
  return purity.pure ? { writes: purity.writes } : undefined;
}

/**
 * A cell (a binding its module reassigns) holding one known helper: the module's graph writes it
 * once, with the helper, and no other function the module makes writes it.
 */
function cellHelper(cell: string, module: DucGraph): CallSummary | undefined {
  try {
    return cellHelperOrThrow(cell, module);
  } catch (e) {
    if (e instanceof CellWritten) return undefined;
    throw e;
  }
}
function cellHelperOrThrow(cell: string, module: DucGraph): CallSummary | undefined {
  const producer = new Map<string, DucNode>();
  for (const n of module.nodes) for (const v of n.outputs) producer.set(v, n);
  const writes = module.nodes.filter((n) => n.label === ".value=" && n.inputs[0] === cell);
  if (writes.length !== 1) return undefined;
  const fn = producer.get((writes[0] as DucNode).inputs[1] as string);
  const helper =
    fn?.closure !== undefined ? knownHelper(packGraph(fn.closure).identity) : undefined;
  if (helper === undefined) return undefined;
  for (const n of module.nodes) {
    if (n.closure === undefined || n === fn) continue;
    n.inputs.forEach((v, k) => {
      if (v !== cell) return;
      const param = n.closure?.nodes.find(
        (m) => m.kind === "param-source" && Number.parseInt(m.label ?? "", 10) === k,
      )?.outputs[0];
      if (n.closure?.nodes.some((m) => m.label === ".value=" && m.inputs[0] === param))
        throw new CellWritten();
    });
  }
  return helper;
}
class CellWritten extends Error {}

/**
 * Whether a module's binding `symbol` is read by the root's function alone. Of everything the
 * module's graph does with it, only the function it binds as `rootName` captures it. A `var` the
 * module keeps in a cell (hoisted) is written once, at its declaration, and the root does not write
 * it.
 */
function onlyTheRootReads(module: DucGraph, symbol: string, rootName: string): boolean {
  const declare = module.nodes.find((n) => n.outputs.includes(module.obs[0] as ValueId));
  const names = declare?.label?.startsWith("declares:")
    ? (JSON.parse(declare.label.slice("declares:".length)) as string[])
    : undefined;
  const at = names?.indexOf(symbol) ?? -1;
  const rootAt = names?.indexOf(rootName) ?? -1;
  if (declare === undefined || at < 0 || rootAt < 0) return false;
  const producer = new Map<string, DucNode>();
  for (const n of module.nodes) for (const v of n.outputs) producer.set(v, n);
  const rootValue = declare.inputs[rootAt] as ValueId;
  const rootNode = producer.get(rootValue);
  if (rootNode?.closure === undefined) return false;
  let value = declare.inputs[at] as ValueId;
  const read = producer.get(value);
  // The binding's cell: what the root captures, and what the module's top level writes once.
  let cellRead: DucNode | undefined;
  if (read?.kind === "op" && read.label === ".value") {
    const cell = producer.get(read.inputs[0] as ValueId);
    if (cell?.label !== 'object:["value"]') return false;
    cellRead = read;
    value = read.inputs[0] as ValueId;
    const writes = module.nodes.filter((n) => n.label === ".value=" && n.inputs[0] === value);
    if (writes.length !== 1) return false;
  } else if (read === undefined || read.label === 'object:["value"]') return false;
  for (const n of module.nodes) {
    if (n === declare || n === cellRead || !n.inputs.includes(value)) continue;
    if (cellRead !== undefined && n.label === ".value=" && n.inputs[0] === value) continue;
    if (n !== rootNode) return false;
    // The root captures it: and writes it nowhere.
    const k = n.inputs.indexOf(value);
    const param = n.closure?.nodes.find(
      (m) => m.kind === "param-source" && Number.parseInt(m.label ?? "", 10) === k,
    )?.outputs[0];
    if (n.closure?.nodes.some((m) => m.label === ".value=" && m.inputs[0] === param)) return false;
  }
  return true;
}

/** Whether a graph, or a function it makes, holds a node. */
function anyNode(g: DucGraph, test: (n: DucNode) => boolean): boolean {
  return g.nodes.some((n) => test(n) || (n.closure !== undefined && anyNode(n.closure, test)));
}

/** Whether a graph (or a function it makes) assigns the module binding `symbol`. */
function rebinds(g: DucGraph, symbol: string): boolean {
  const free = new Set<string>();
  const walk = (x: DucGraph): void => {
    for (const n of x.nodes) {
      if (n.kind === "diamond-source" && n.diamond?.symbol === symbol)
        free.add(n.outputs[0] as string);
      if (n.closure !== undefined) walk(n.closure);
    }
  };
  walk(g);
  return anyNode(g, (n) => n.label === "binding=" && free.has(n.inputs[0] as string));
}

/** Whether a graph (or a function it makes) reads the free name `symbol`. */
const readsName = (g: DucGraph, symbol: string): boolean =>
  anyNode(g, (n) => n.kind === "diamond-source" && n.diamond?.symbol === symbol);

/**
 * A function part of a module stored as its statements: its summary, its free names that are the
 * module's other function parts established the same way (a known helper, or recursively). No other
 * part may rebind such a name.
 */
function partSummary(
  parts: readonly ModulePart[],
  index: number,
  depth: number,
): CallSummary | undefined {
  const part = parts[index];
  if (part === undefined || part.kind !== "function" || depth > MAX_DEPTH) return undefined;
  const name = part.declares[0] as string;
  if (parts.some((p, k) => k !== index && rebinds(p.graph, name))) return undefined;
  const helper = knownHelper(packGraph(part.graph).identity);
  if (helper !== undefined) return helper;
  const purity = purityOf(part.graph, (symbol, path) => {
    if (path.length !== 0) return undefined;
    const k = parts.findIndex((p) => p.kind === "function" && p.declares.includes(symbol));
    return k < 0 ? undefined : partSummary(parts, k, depth + 1);
  });
  return purity.pure ? { writes: purity.writes } : undefined;
}

/**
 * Whether, in a module stored as its statements, the binding `symbol` is a constant the root alone
 * reads: one statement declares it, no part rebinds it, and no part but the root's (by its graph)
 * reads it.
 */
function onlyTheRootPartReads(
  parts: readonly ModulePart[],
  statements: readonly RecordStatement[],
  symbol: string,
  rootGraphRoot: string,
  rootIdentity: string,
): boolean {
  // Every statement of the module, from its record: one declares it, and only the root reads it.
  const declaring = statements.filter((st) => st.declares.includes(symbol));
  if (declaring.length !== 1 || (declaring[0] as RecordStatement).kind === "function") return false;
  for (const st of statements) {
    if (st === declaring[0]) continue;
    const uses = st.reads.includes(symbol) || (st.writes ?? []).includes(symbol);
    if (uses && st.identity !== rootIdentity) return false;
  }
  // And the parts the closure keeps, the root's among them, rebind it nowhere.
  for (const p of parts) {
    if (rebinds(p.graph, symbol)) return false;
    if (
      readsName(p.graph, symbol) &&
      !p.declares.includes(symbol) &&
      packGraph(p.graph).root !== rootGraphRoot
    )
      return false;
  }
  return true;
}

/** A statement of a module record (#1958): what it declares, reads and writes, and its graph. */
interface RecordStatement {
  readonly declares: readonly string[];
  readonly reads: readonly string[];
  readonly writes?: readonly string[];
  readonly kind: "function" | "statement";
  readonly identity: string;
}
