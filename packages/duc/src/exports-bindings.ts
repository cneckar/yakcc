/**
 * Exports as bindings (#2348, DEC-EMIT-EXPORTS-AS-BINDINGS-001): an emit-time rewrite, graph to
 * graph, of a closure whose CommonJS modules' export objects never escape. Each key such a module
 * writes on `exports` becomes a binding of its own, declared where the module starts; each read of
 * the key, in the module or through a requirer's binding to it (`const x_1 = require("./x")`), reads
 * that binding. A flat file (emit-closure's) can then write the modules with no module object.
 *
 * The condition is exact and checked on the graph; anything else refuses with its reason, and the
 * closure is emitted as it was (wrapped). R changes no stored graph and no identity: the emitted
 * text is checked against R's graph, part by part, by lifting it (`roundTrip`).
 *
 * The condition, for every module of its own in the closure:
 * - Every use of its `exports` is a read or a write of a constant key (`.k`, `.k=`), or TypeScript's
 *   `Object.defineProperty(exports, "__esModule", { value: true })` header, which is dropped when
 *   nothing reads `__esModule`, or rolldown's: its `Symbol.toStringTag` header, dropped, and its
 *   getter export of a module's own name (`getterExport`), the key bound to the name (`aliasOf`). Nothing passes it, returns it, enumerates it, reads it whole,
 *   captures it in a function or a loop, or reads `module` or the module's own `this`, but for
 *   `module.exports = v` (an esbuild bundle's `module.exports = __toCommonJS(..)`) in a module no
 *   module of the closure requires: the closure reads a module's names through its bindings, never
 *   its object, so only a requirer would get `v`. There the write goes and `v` is still made.
 * - A member called as a method (`exports.f(x)`, `x_1.f(x)`) is one whose every written value is a
 *   function that reads no `this`; calling it as a method or as a plain function is the same.
 * - A requirer binds the module's object only as `const x = require("<it>")`, never writes `x`, and
 *   uses it only for constant-key reads, under the same method rule; or does not bind it at all.
 * - A key's binding is the key's name, which no other name of the closure is: no declared name, no
 *   free name a graph reads (a global it would shadow), no other module's key, no reserved word.
 * - The modules' requires form no cycle.
 * TypeScript's module helpers (TYPESCRIPT_HELPERS: `__importDefault`, `__importStar` and the two
 * `__importStar` calls) are named exceptions, recognised by graph identity, never by name (the
 * steward's ruling of 15:40 UTC 12-23 on #1667):
 * - A helper's statement reads its top level's `this` only as TypeScript writes it, and only where
 *   nothing writes the helper's key on the module's exports. There `this.<helper>` is `undefined`,
 *   and the statement is written as its value alone.
 * - `const x = <helper>(require("<it>"))` is `const x = require("<it>")` where the required module
 *   sets `__esModule` to `true` by its header before any other statement of its own, and nothing
 *   else writes `__esModule`: there the helper returns the module's object. A required module
 *   without that header refuses (the helper would return another object), as does one not in the
 *   closure. A helper that returns a module's object is read only so.
 * - `__importDefault`'s statement, a function read by nothing then, goes. `__importStar`'s and the
 *   helpers it calls stay, as statements: nothing here shows that making their values has no effect.
 * A key no use reads is not bound: its writes go, their values still computed where they do
 * something. A read of a key before its write reads `undefined`, as the member read did: each
 * binding is declared, without a value, where its module starts.
 */
import { canonicalGraph, graphIdentity } from "./canonical.js";
import type { ClosureAtom, GraphClosure, ModulePart } from "./emit-closure.js";
import { emitTypeScript, freeNamesOf, writtenFreeNames } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { sourceNamesOf } from "./source-names.js";
import { type DucGraph, type DucNode, type ValueId, nodeId, valueId } from "./types.js";
import { TYPESCRIPT_HELPERS, type TypeScriptHelper } from "./typescript-helpers.js";

/** Why a closure keeps its module objects: the module and the use that stops R. */
export class ExportsBindingsRefusal extends Error {
  constructor(
    readonly module: string,
    readonly reason: string,
  ) {
    super(`${module}: ${reason}`);
    this.name = "ExportsBindingsRefusal";
  }
}

const RESERVED = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends " +
    "false finally for function if import in instanceof new null return super switch this throw " +
    "true try typeof var void while with yield let static implements interface package private " +
    "protected public await arguments eval undefined NaN Infinity async of get set module exports " +
    "require __proto__"
  ).split(" "),
);

const READ = /^\.([A-Za-z_$][\w$]*)$/;
const WRITE = /^\.([A-Za-z_$][\w$]*)=$/;
const DECLARES = "declares:";

/** A use of a module object in one graph: what a node does with it. */
type Use = { readonly graph: DucGraph } & (
  | {
      readonly kind: "read";
      readonly key: string;
      readonly node: DucNode;
      readonly method: boolean;
    }
  | { readonly kind: "write"; readonly key: string; readonly node: DucNode }
  | { readonly kind: "header"; readonly of: "__esModule" | "toStringTag"; readonly node: DucNode }
  | { readonly kind: "getter"; readonly key: string; readonly name: string; readonly node: DucNode }
);

const isToken = (n: DucNode, i: number): boolean => n.order === 1 && i === n.inputs.length - 1;

const producers = (g: DucGraph): Map<ValueId, DucNode> => {
  const out = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) out.set(v, n);
  return out;
};

const text = (n: DucNode): string => (n.origin?.text ? ` (\`${n.origin.text.slice(0, 60)}\`)` : "");

/**
 * A loop's invariants that hold one of `objects` (the value outside it), added to them: inside the
 * loop the object is its invariant. Refuses an object a loop carries or iterates.
 */
function throughLoops(g: DucGraph, objects: Set<ValueId>, module: string): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of g.nodes) {
      if (n.loop === undefined) continue;
      const offset = n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0);
      n.inputs.forEach((v, i) => {
        if (!objects.has(v)) return;
        if (i < offset)
          throw new ExportsBindingsRefusal(module, `carries or iterates it in a loop${text(n)}`);
        const inner = n.loop?.invariant[i - offset] as ValueId;
        if (!objects.has(inner)) {
          objects.add(inner);
          changed = true;
        }
      });
    }
  }
}

/**
 * The uses of the values in `objects` in one graph, its loops' and its closures' included, each one
 * R can write, or a refusal naming the use it cannot.
 */
function usesIn(g: DucGraph, from: ReadonlySet<ValueId>, module: string): Use[] {
  const objects = new Set(from);
  throughLoops(g, objects, module);
  const out: Use[] = [];
  const made = producers(g);
  for (const n of g.nodes)
    n.inputs.forEach((v, i) => {
      if (!objects.has(v) || isToken(n, i)) return;
      const label = n.label ?? "";
      const read = READ.exec(label);
      const write = WRITE.exec(label);
      if (n.kind === "op" && read !== null && i === 0 && n.inputs.length <= 2) {
        const value = n.outputs[0] as ValueId;
        const method = g.nodes.some((m) => m.label === "CallExpression" && m.inputs[0] === value);
        out.push({ graph: g, kind: "read", key: read[1] as string, node: n, method });
        return;
      }
      if (n.kind === "op" && write !== null && i === 0 && n.inputs[1] !== v) {
        out.push({ graph: g, kind: "write", key: write[1] as string, node: n });
        return;
      }
      if (n.label === "CallExpression" && i === 1 && isEsModuleHeader(n, made)) {
        out.push({ graph: g, kind: "header", of: "__esModule", node: n });
        return;
      }
      if (n.label === "CallExpression" && i === 1 && isToStringTagHeader(n, made)) {
        out.push({ graph: g, kind: "header", of: "toStringTag", node: n });
        return;
      }
      const getter = n.label === "CallExpression" && i === 1 ? getterExport(n, made) : undefined;
      if (getter !== undefined) {
        out.push({ graph: g, kind: "getter", ...getter, node: n });
        return;
      }
      if (n.closure !== undefined) {
        const param = n.closure.nodes.find(
          (m) => m.kind === "param-source" && /^\d+/.exec(m.label ?? "")?.[0] === String(i),
        );
        if (param !== undefined) {
          out.push(...usesIn(n.closure, new Set(param.outputs), module));
          return;
        }
      }
      if (n.loop !== undefined) return;
      throw new ExportsBindingsRefusal(
        module,
        `uses it in \`${label || n.kind}\` (input ${i})${text(n)}`,
      );
    });
  return out;
}

/** `Object.defineProperty(<it>, "__esModule", { value: true })`, the call node. */
function isEsModuleHeader(n: DucNode, made: ReadonlyMap<ValueId, DucNode>): boolean {
  const args = n.inputs.slice(1, n.order === 1 ? -1 : undefined);
  if (args.length !== 3) return false;
  const callee = made.get(n.inputs[0] as ValueId);
  const object = callee !== undefined ? made.get(callee.inputs[0] as ValueId) : undefined;
  const key = made.get(args[1] as ValueId);
  const descriptor = made.get(args[2] as ValueId);
  const value = descriptor !== undefined ? made.get(descriptor.inputs[0] as ValueId) : undefined;
  return (
    callee?.label === ".defineProperty" &&
    object?.diamond?.symbol === "Object" &&
    key?.kind === "literal-source" &&
    key.label === '"__esModule"' &&
    descriptor?.label === 'object:["value"]' &&
    descriptor.inputs.length === 1 &&
    value?.kind === "literal-source" &&
    value.label === "true"
  );
}

/**
 * `Object.defineProperty(<it>, Symbol.toStringTag, { value: "Module" })`, the call node: the header
 * rolldown and tsdown write on a CommonJS module's exports. Nothing can read it where R applies: R
 * reads the object only by constant keys, so the property goes with the object.
 */
function isToStringTagHeader(n: DucNode, made: ReadonlyMap<ValueId, DucNode>): boolean {
  const args = n.inputs.slice(1, n.order === 1 ? -1 : undefined);
  if (args.length !== 3) return false;
  const callee = made.get(n.inputs[0] as ValueId);
  const object = callee !== undefined ? made.get(callee.inputs[0] as ValueId) : undefined;
  const key = made.get(args[1] as ValueId);
  const symbol = key !== undefined ? made.get(key.inputs[0] as ValueId) : undefined;
  const descriptor = made.get(args[2] as ValueId);
  const value = descriptor !== undefined ? made.get(descriptor.inputs[0] as ValueId) : undefined;
  return (
    callee?.label === ".defineProperty" &&
    object?.diamond?.symbol === "Object" &&
    key?.kind === "op" &&
    key.label === ".toStringTag" &&
    key.inputs.length === 1 &&
    symbol?.diamond?.symbol === "Symbol" &&
    descriptor?.label === 'object:["value"]' &&
    descriptor.inputs.length === 1 &&
    value?.kind === "literal-source" &&
    value.label === '"Module"'
  );
}

/**
 * `Object.defineProperty(<it>, "<key>", { enumerable: true, get: function () { return <name>; } })`,
 * the call node: how rolldown and esbuild export a module's own name. Each read of the key runs the
 * getter, which reads `<name>` as it then is: the key is the name (aliasOf).
 */
function getterExport(
  n: DucNode,
  made: ReadonlyMap<ValueId, DucNode>,
): { key: string; name: string } | undefined {
  const args = n.inputs.slice(1, n.order === 1 ? -1 : undefined);
  if (args.length !== 3) return undefined;
  const callee = made.get(n.inputs[0] as ValueId);
  const object = callee !== undefined ? made.get(callee.inputs[0] as ValueId) : undefined;
  const key = made.get(args[1] as ValueId);
  const descriptor = made.get(args[2] as ValueId);
  if (
    callee?.label !== ".defineProperty" ||
    object?.diamond?.symbol !== "Object" ||
    key?.kind !== "literal-source" ||
    !/^"[A-Za-z_$][\w$]*"$/.test(key.label ?? "") ||
    descriptor?.label !== 'object:["enumerable","get"]' ||
    descriptor.inputs.length !== 2
  )
    return undefined;
  const enumerable = made.get(descriptor.inputs[0] as ValueId);
  const fn = made.get(descriptor.inputs[1] as ValueId);
  const captured = fn !== undefined ? made.get(fn.inputs[0] as ValueId) : undefined;
  const body = fn?.closure;
  const param = body?.nodes[0];
  if (
    enumerable?.kind !== "literal-source" ||
    enumerable.label !== "true" ||
    fn?.label !== "function" ||
    fn.inputs.length !== 1 ||
    captured?.kind !== "diamond-source" ||
    captured.diamond === undefined ||
    body === undefined ||
    body.nodes.length !== 1 ||
    param?.kind !== "param-source" ||
    param.label !== "0" ||
    body.obs.length !== 1 ||
    body.obs[0] !== param.outputs[0]
  )
    return undefined;
  return { key: (key.label as string).slice(1, -1), name: captured.diamond.symbol };
}

/** The values a free name's diamond sources give in a graph (not its closures'). */
const freeValues = (g: DucGraph, name: string): Set<ValueId> =>
  new Set(
    g.nodes
      .filter((n) => n.kind === "diamond-source" && n.diamond?.symbol === name)
      .flatMap((n) => n.outputs),
  );

/** Whether a graph or a closure inside it reads a free name: a refusal names where. */
function readsFreeInside(g: DucGraph, name: string): boolean {
  return g.nodes.some(
    (n) =>
      n.closure !== undefined &&
      (freeNamesOf(n.closure).has(name) || readsFreeInside(n.closure, name)),
  );
}

/** Whether a function's graph, or one inside it, reads `this`. */
function readsThis(g: DucGraph): boolean {
  return g.nodes.some(
    (n) =>
      n.label === "this" ||
      (n.kind === "param-source" && n.origin?.kind === "Capture" && n.origin.text === "this") ||
      (n.closure !== undefined && readsThis(n.closure)),
  );
}

/** The helpers that return a module's object: `<helper>(require(..))`. */
const IMPORTERS = new Set(["__importDefault", "__importStar", "_interopRequireDefault"]);

/** The helpers that return their argument where it sets `__esModule`, so go with their calls. */
const DEFAULT_IMPORTERS = new Set(["__importDefault", "_interopRequireDefault"]);

/**
 * Babel's interop helper, which R reads as TypeScript's `__importDefault` (#1667 12-29,
 * deep-object-diff@1.1.9's cjs files, Babel 7): a function declaration, so bound before any
 * statement runs, returning its argument where that sets `__esModule` and `{ default: obj }`
 * otherwise. Known by the graph identity of this text, as TYPESCRIPT_HELPERS are; the shave's
 * `interop-default` rule reads the same helper (DEC-SHAVE-TYPESCRIPT-HELPERS-001, point 2).
 */
const BABEL_HELPERS: readonly TypeScriptHelper[] = [
  {
    name: "_interopRequireDefault",
    foundIn: "deep-object-diff@1.1.9 (Babel 7)",
    text: "function _interopRequireDefault(obj) { return obj && obj.__esModule ? obj : { default: obj }; }",
  },
];

let helperIds: Map<string, TypeScriptHelper> | undefined;

/**
 * The TypeScript module helper (TYPESCRIPT_HELPERS) a module's statement is, as R knows one: by the
 * graph identity of its graph or of the graph its emitted text lifts to, and only where it declares
 * the helper's own name; never by its name alone. The shave reads it
 * (DEC-SHAVE-TYPESCRIPT-HELPERS-001). A statement whose text does not lift is none.
 */
export function typeScriptHelperOf(
  graph: DucGraph,
  declares: readonly string[],
  module: string,
): TypeScriptHelper | undefined {
  try {
    return helperOf({ kind: "statement", declares, graph }, module);
  } catch (e) {
    if (e instanceof ExportsBindingsRefusal) return undefined;
    throw e;
  }
}

/**
 * The TypeScript helper a module's part is, by graph identity: its graph's, or that of the graph its
 * own text lifts to (a part the shave stored in another form, as the round trip reads one).
 */
function helperOf(p: ModulePart, module: string): TypeScriptHelper | undefined {
  if (p.declares.length !== 1) return undefined;
  if (p.kind !== "statement") return babelHelperOf(p);
  helperIds ??= new Map(TYPESCRIPT_HELPERS.map((h) => [graphIdentity(liftAtom(h.text)), h]));
  const h = helperIds.get(graphIdentity(p.graph)) ?? helperIds.get(liftedIdentity(p, module).id);
  return h?.name === p.declares[0] ? h : undefined;
}

let babelIds: Map<string, TypeScriptHelper> | undefined;

/** The Babel helper (BABEL_HELPERS) a module's function is, by its graph's identity and its name. */
function babelHelperOf(p: ModulePart): TypeScriptHelper | undefined {
  if (p.kind !== "function" || p.declares.length !== 1) return undefined;
  babelIds ??= new Map(BABEL_HELPERS.map((h) => [graphIdentity(liftAtom(h.text)), h]));
  const h = babelIds.get(graphIdentity(p.graph));
  return h?.name === p.declares[0] ? h : undefined;
}

/**
 * A helper's statement without its `(this && this.<helper>) ||`: `var <helper> = <value>;`. A value
 * that is a function expression is written `(0, function ..)`: an operand of `||`, it is not named
 * by the declaration, and `var <helper> = function ..` would name it.
 */
function helperValueText(h: TypeScriptHelper): string {
  const head = `var ${h.name} = (this && this.${h.name}) || `;
  if (!h.text.startsWith(head) || !h.text.endsWith(";"))
    throw new Error(`${h.name}: not TypeScript's helper form`);
  const value = h.text.slice(head.length, -1);
  return `var ${h.name} = ${value.startsWith("function") ? `(0, ${value})` : value};`;
}

/** The helper a call `<helper>(<value>)` is, of the module's helpers that return an object. */
function importerCall(
  call: DucNode,
  value: ValueId,
  made: ReadonlyMap<ValueId, DucNode>,
  f: ModuleFacts,
): string | undefined {
  if (call.label !== "CallExpression" || call.inputs[0] === value) return undefined;
  const args = call.inputs.slice(1, call.order === 1 ? -1 : undefined);
  const name = made.get(call.inputs[0] as ValueId)?.diamond?.symbol;
  return args.length === 1 && args[0] === value && name !== undefined && IMPORTERS.has(name)
    ? f.helpers.has(name)
      ? name
      : undefined
    : undefined;
}

/**
 * Whether a module sets `__esModule` to `true` by TypeScript's header before any other statement of
 * its own (an empty part, a directive, aside), and nothing else writes `__esModule`.
 */
function headerFirst(t: ModuleFacts): boolean {
  const first = t.parts.findIndex((p) => !isEmpty(p.graph));
  const uses = t.own.flat();
  return (
    first >= 0 &&
    (t.own[first] as Use[]).length === 1 &&
    (t.own[first] as Use[])[0]?.kind === "header" &&
    ((t.own[first] as Use[])[0] as { of?: string }).of === "__esModule" &&
    uses.filter((u) => u.kind === "header" && u.of === "__esModule").length === 1 &&
    !uses.some((u) => u.kind === "write" && u.key === "__esModule")
  );
}

interface ModuleFacts {
  readonly atom: ClosureAtom;
  readonly parts: readonly ModulePart[];
  /** Per part, the uses of its `exports`. */
  readonly own: readonly Use[][];
  /** Its TypeScript helpers' statements, by helper name: the part. */
  readonly helpers: Map<string, number>;
  /**
   * Its requirers' bindings to it: the requirer, the part that binds it, the name, and the helper it
   * is bound through (`x = __importDefault(require(..))`), if one.
   */
  readonly bound: { requirer: string; part: number; name: string; via?: string }[];
  /** Per requirer and part, the uses of the requirer's binding to it. */
  readonly through: { requirer: string; part: number; uses: Use[] }[];
}

/** The closure with its modules' export objects as bindings; throws ExportsBindingsRefusal. */
export function exportsAsBindings(closure: GraphClosure): GraphClosure {
  const modules = closure.atoms.filter((a) => a.module !== undefined);
  if (modules.length === 0) return closure;
  const byName = new Map(modules.map((a) => [a.name, a]));
  for (const a of modules) {
    if (a.parts === undefined) throw new ExportsBindingsRefusal(a.name, "is stored whole");
    const m = a.module as NonNullable<ClosureAtom["module"]>;
    if ((m.imports ?? []).length > 0 || (m.requests ?? []).length > 0 || m.exports !== undefined)
      throw new ExportsBindingsRefusal(a.name, "is an ES module");
  }
  for (const a of closure.atoms)
    if (a.reads !== undefined && Object.keys(a.reads).length > 0)
      throw new ExportsBindingsRefusal(a.name, "reads a module's names from outside it");
  noCycle(modules, byName);

  // Each module's uses of its own `exports`.
  const facts = new Map<string, ModuleFacts>();
  // The modules that replace `module.exports`: the write goes where no module requires them.
  const replaces = new Set<string>();
  for (const a of modules) {
    const parts = a.parts as readonly ModulePart[];
    const helpers = new Map<string, number>();
    const own = parts.map((p, i) => {
      for (const name of ["module", "exports"])
        if (readsFreeInside(p.graph, name))
          throw new ExportsBindingsRefusal(a.name, `captures \`${name}\` in a function`);
      // `module.exports = v` (an esbuild bundle's `module.exports = __toCommonJS(..)`): replaces
      // the object a requirer gets, and nothing else; anything else it does with `module` refuses.
      const moduleValues = freeValues(p.graph, "module");
      if (moduleValues.size > 0) {
        const uses = usesIn(p.graph, moduleValues, a.name);
        if (uses.some((u) => u.kind !== "write" || u.key !== "exports"))
          throw new ExportsBindingsRefusal(a.name, "reads `module`");
        replaces.add(a.name);
      }
      if (p.kind === "statement" && p.graph.nodes.some((n) => n.label === "this")) {
        // TypeScript's helper, by its graph: it reads `this.<helper>` as TypeScript writes it.
        const helper = helperOf(p, a.name);
        if (helper === undefined || helpers.has(helper.name))
          throw new ExportsBindingsRefusal(a.name, "reads its top level's `this`, its exports");
        helpers.set(helper.name, i);
      } else {
        // Babel's helper, a function declaration: bound before any statement of its module runs.
        const babel = babelHelperOf(p);
        if (babel !== undefined && !helpers.has(babel.name)) helpers.set(babel.name, i);
      }
      if (writtenFreeNames(p.graph).includes("exports"))
        throw new ExportsBindingsRefusal(a.name, "assigns `exports`");
      return usesIn(p.graph, freeValues(p.graph, "exports"), a.name);
    });
    // A helper reads `this.<helper>`, its module's exports: only where nothing writes that key.
    for (const u of own.flat())
      if ((u.kind === "write" || u.kind === "getter") && helpers.has(u.key))
        throw new ExportsBindingsRefusal(
          a.name,
          `writes ${u.key} on its exports, which TypeScript's ${u.key} reads through \`this\``,
        );
    facts.set(a.name, { atom: a, parts, own, helpers, bound: [], through: [] });
  }

  // Each requirer's binding to each module it requires.
  for (const r of modules) {
    const parts = r.parts as readonly ModulePart[];
    const requires = (r.module as NonNullable<ClosureAtom["module"]>).requires;
    for (const [spec, target] of Object.entries(requires)) {
      const t = facts.get(target);
      if (t === undefined) throw new ExportsBindingsRefusal(r.name, `requires ${spec} outside`);
      const rf = facts.get(r.name) as ModuleFacts;
      parts.forEach((p, i) => {
        const made = producers(p.graph);
        for (const n of p.graph.nodes) {
          if (n.label !== "CallExpression") continue;
          const callee = made.get(n.inputs[0] as ValueId);
          const arg = made.get(n.inputs[1] as ValueId);
          if (callee?.diamond?.symbol !== "require" || arg?.label !== JSON.stringify(spec))
            continue;
          let value = n.outputs[0] as ValueId;
          let users = p.graph.nodes.filter((m) => m.inputs.includes(value));
          if (users.length === 0) continue;
          // `<helper>(require(..))`: the helper returns the module's object where the module sets
          // `__esModule` first and nothing else writes it.
          const via =
            users.length === 1 ? importerCall(users[0] as DucNode, value, made, rf) : undefined;
          if (via !== undefined) {
            if (!headerFirst(t))
              throw new ExportsBindingsRefusal(
                r.name,
                `requires ${spec} through ${via}, and ${target} does not set \`__esModule\` before its other statements`,
              );
            value = (users[0] as DucNode).outputs[0] as ValueId;
            users = p.graph.nodes.filter((m) => m.inputs.includes(value));
            if (users.length === 0)
              throw new ExportsBindingsRefusal(r.name, `calls ${via} on require(..), unbound`);
          }
          const decl = users[0] as DucNode;
          const declared = p.graph.obs.includes(decl.outputs[0] as ValueId);
          if (
            users.length !== 1 ||
            !declared ||
            p.kind !== "statement" ||
            p.declares.length !== 1 ||
            decl.inputs.length !== 1
          )
            throw new ExportsBindingsRefusal(
              r.name,
              `uses require(${JSON.stringify(spec)}) other than as \`const x = require(..)\``,
            );
          t.bound.push({
            requirer: r.name,
            part: i,
            name: p.declares[0] as string,
            ...(via !== undefined ? { via } : {}),
          });
        }
      });
    }
  }
  for (const t of facts.values())
    for (const b of t.bound) {
      const r = facts.get(b.requirer) as ModuleFacts;
      if (closure.atoms.some((a) => a.binding?.module === b.requirer && a.binding.name === b.name))
        throw new ExportsBindingsRefusal(b.requirer, `exports ${b.name}, a module's object`);
      r.parts.forEach((p, i) => {
        if (writtenFreeNames(p.graph).includes(b.name))
          throw new ExportsBindingsRefusal(b.requirer, `assigns ${b.name}, a module's object`);
        if (readsFreeInside(p.graph, b.name))
          throw new ExportsBindingsRefusal(b.requirer, `captures ${b.name} in a function`);
        if (i === b.part) return;
        const uses = usesIn(p.graph, freeValues(p.graph, b.name), b.requirer);
        for (const u of uses)
          if (u.kind !== "read")
            throw new ExportsBindingsRefusal(b.requirer, `writes ${b.name}, a module's object`);
        t.through.push({ requirer: b.requirer, part: i, uses });
      });
    }

  // A module that replaces `module.exports` is required by none: only a requirer would get the
  // object it writes (the closure reads a module's names through its bindings, never its object).
  for (const name of replaces)
    for (const r of modules)
      if (Object.values((r.module as NonNullable<ClosureAtom["module"]>).requires).includes(name))
        throw new ExportsBindingsRefusal(
          name,
          `replaces \`module.exports\`, which ${r.name} requires`,
        );

  // A helper that returns a module's object is read only as `<helper>(require(..))`, bound.
  for (const [name, f] of facts) {
    const helperParts = new Set(f.helpers.values());
    for (const h of f.helpers.keys()) {
      if (!IMPORTERS.has(h)) continue;
      const calls = new Set(
        [...facts.values()].flatMap((t) =>
          t.bound.filter((b) => b.requirer === name && b.via === h).map((b) => b.part),
        ),
      );
      f.parts.forEach((p, i) => {
        if (helperParts.has(i) || calls.has(i)) return;
        if (freeNamesOf(p.graph).has(h) || readsFreeInside(p.graph, h))
          throw new ExportsBindingsRefusal(name, `reads ${h} other than as ${h}(require(..))`);
      });
      // The closure's root, or another atom, bound to the helper itself.
      if (closure.atoms.some((x) => x.binding?.module === name && x.binding.name === h))
        throw new ExportsBindingsRefusal(name, `binds ${h} as a root`);
    }
  }

  // The keys each module's uses read, and those only written.
  const live = new Map<string, Set<string>>();
  const writtenOnly = new Map<string, Set<string>>();
  for (const [name, f] of facts) {
    const keys = new Set<string>();
    const uses = [...f.own.flat(), ...f.through.flatMap((t) => t.uses)];
    for (const u of uses) if (u.kind === "read") keys.add(u.key);
    if (keys.has("__esModule")) throw new ExportsBindingsRefusal(name, "reads `__esModule`");
    live.set(name, keys);
    writtenOnly.set(
      name,
      new Set(uses.flatMap((u) => (u.kind === "write" && !keys.has(u.key) ? [u.key] : []))),
    );
  }
  // A member called as a method: each value written to it is a function that reads no `this`.
  for (const [name, f] of facts) {
    const called = new Set(
      [...f.own.flat(), ...f.through.flatMap((t) => t.uses)]
        .filter((u) => u.kind === "read" && u.method)
        .map((u) => (u as { key: string }).key),
    );
    for (const key of called) noThis(f, key, name);
  }
  // Each binding's name is the key's, which nothing else in the closure is.
  const taken = new Set<string>();
  for (const a of closure.atoms) {
    taken.add(a.name);
    for (const p of a.parts ?? []) for (const n of p.declares) taken.add(n);
    for (const g of a.parts?.map((p) => p.graph) ?? [a.graph])
      for (const n of freeNamesOf(g)) taken.add(n);
  }
  // A key read takes its name; where the closure has that name, it is the module's own name the
  // key is written from (`exports.parse = parse`, `aliasOf`), or it refuses. A key only written is
  // bound where its name is free, and otherwise not: its writes go.
  const binding = new Map<string, Map<string, string>>();
  // Keys whose binding is a name the module already has (`aliasOf`).
  const aliased = new Set<string>();
  for (const name of facts.keys()) binding.set(name, new Map());
  const owner = new Map<string, string>();
  for (const [name, keys] of live)
    for (const k of keys) {
      const other = owner.get(k);
      // A key a getter exports is the name it returns, or nothing.
      const got = (facts.get(name) as ModuleFacts).own
        .flat()
        .some((u) => u.kind === "getter" && u.key === k);
      if (!RESERVED.has(k) && !taken.has(k) && other === undefined && !got) {
        owner.set(k, name);
        (binding.get(name) as Map<string, string>).set(k, k);
        continue;
      }
      const x = aliasOf(facts.get(name) as ModuleFacts, k);
      if (x === undefined)
        throw new ExportsBindingsRefusal(
          name,
          other !== undefined
            ? `binds key ${k}, which ${other} binds too`
            : `binds key ${k}, ${RESERVED.has(k) ? "a reserved name" : "a name the closure has"}, written other than from a name of its own`,
        );
      (binding.get(name) as Map<string, string>).set(k, x);
      aliased.add(`${name}\u0000${k}`);
    }
  for (const [name, keys] of writtenOnly)
    for (const k of keys)
      if (!RESERVED.has(k) && !taken.has(k) && !owner.has(k)) {
        owner.set(k, name);
        (binding.get(name) as Map<string, string>).set(k, k);
      }

  // A binding whose name a part, lifted alone, reads as the ambient global (`hasOwnProperty`,
  // `escape`): written flat, a read of it would mean the global, so the round trip refuses it. The
  // module's own declaration of it, its key and every read are renamed to a name free in the
  // closure (the steward, #1667 12-29 18:45, C (a)); a read of the real global elsewhere is not.
  const renamed = new Map<string, Map<string, string>>();
  for (const [name, keys] of binding)
    for (const [k, n] of keys) {
      if (!readsAsAmbient(n)) continue;
      let i = 1;
      while (taken.has(`${n}_${i}`) || RESERVED.has(`${n}_${i}`)) i++;
      const fresh = `${n}_${i}`;
      taken.add(fresh);
      keys.set(k, fresh);
      if (!renamed.has(name)) renamed.set(name, new Map());
      (renamed.get(name) as Map<string, string>).set(n, fresh);
    }

  // The rewrite.
  const atoms = closure.atoms.map((a) => {
    const f = facts.get(a.name);
    if (f === undefined) return a;
    const keys = binding.get(a.name) as Map<string, string>;
    const unbound = new Set(
      [...facts.values()].flatMap((t) =>
        t.bound.filter((b) => b.requirer === a.name).map((b) => b.part),
      ),
    );
    const parts: ModulePart[] = [];
    // Its keys' own bindings, declared where it starts (one the module's own name is declared).
    const names = [...keys].flatMap(([k, n]) => (aliased.has(`${a.name}\u0000${k}`) ? [] : [n]));
    if (names.length > 0) {
      parts.push({
        kind: "statement",
        declares: names,
        graph: liftAtom(`let ${names.join(", ")};`),
      });
    }
    const helperAt = new Map([...f.helpers].map(([h, at]) => [at, h]));
    f.parts.forEach((p, i) => {
      // A helper's statement: `__importDefault`'s (or Babel's) goes, read by nothing now; another is written as
      // its value alone, `this.<helper>` being `undefined` where nothing writes that key.
      const helper = helperAt.get(i);
      if (helper !== undefined && DEFAULT_IMPORTERS.has(helper)) return;
      // R on one graph of this part: the stored one, or the one its text lifts to.
      const rename = renamed.get(a.name);
      const rewritePart = (start: DucGraph): DucGraph => {
        if (helper !== undefined)
          return liftAtom(helperValueText(helperOf(p, a.name) as TypeScriptHelper));
        const g = rename === undefined ? start : renamedGraph(start, rename);
        const objects = new Map<ValueId, Resolver>();
        // A key aliased to the module's own name is read as that name; its writes go.
        const own: Resolver = (k, write) => {
          const n = keys.get(k);
          return write && aliased.has(`${a.name}\u0000${k}`) ? undefined : n;
        };
        for (const v of freeValues(g, "exports")) objects.set(v, own);
        // `module.exports = v` in a module nothing requires: the write goes, `v` is still made.
        if (replaces.has(a.name))
          for (const v of freeValues(g, "module")) objects.set(v, () => undefined);
        for (const t of facts.values())
          for (const b of t.bound)
            if (b.requirer === a.name && b.part !== i) {
              const tk = binding.get(t.atom.name) as Map<string, string>;
              for (const v of freeValues(g, b.name)) objects.set(v, (k) => tk.get(k));
            }
        const out = objects.size > 0 ? rewrite(g, objects, a.name).graph : g;
        return unbound.has(i) ? unbind(out) : out;
      };
      const graph = rewritePart(p.graph);
      if (graph === p.graph) {
        parts.push(p);
        return;
      }
      if (isEmpty(graph)) return;
      // Its declared names and the source's names for its values, renamed with the graph.
      const declares = p.declares.map((n) => rename?.get(n) ?? n);
      const names =
        rename === undefined || p.names === undefined
          ? p.names
          : Object.fromEntries(
              Object.entries(p.names).map(([v, n]) => [v, rename.get(n) ?? n] as const),
            );
      // A helper's graph is lifted from its text, so its values are named from that graph's own
      // origins: the stored part's names are keyed by the stored graph's values.
      const out: ModulePart =
        helper !== undefined
          ? { ...p, declares: p.declares, graph, names: sourceNamesOf(graph), kept: true }
          : { ...p, declares: unbound.has(i) ? [] : declares, graph, ...(names ? { names } : {}) };
      try {
        roundTrip(p, out, rewritePart, a.name);
        parts.push(out);
      } catch (e) {
        // A part the shave stored typed: its typed graph may leave an operation unordered that its
        // text, lifted, orders, so R of it can be written in an order R of the lifted graph is not.
        // Then R starts from the graph its text lifts to, the graph the round trip holds it to.
        const before = liftedIdentity(p, a.name);
        if (!(e instanceof ExportsBindingsRefusal) || before.id === graphIdentity(p.graph)) throw e;
        // Written with the source's names, the text lifts to the same graph (names are not
        // identity) with those names in its origins, so R's graph can be named from them.
        const named = namedLift(p);
        const start =
          named !== undefined && graphIdentity(named) === before.id ? named : before.graph;
        const lifted = rewritePart(start);
        if (isEmpty(lifted)) return;
        // Its values are the lifted graph's, not the stored graph's, so they are named from the
        // lifted graph's own origins: the stored names would name other values.
        const again: ModulePart = { ...out, graph: lifted, names: sourceNamesOf(lifted) };
        roundTrip({ ...p, graph: start }, again, rewritePart, a.name);
        parts.push(again);
      }
    });
    const declared = parts.flatMap((p) => p.declares);
    return { ...a, parts, graph: declaresGraph(declared) };
  });
  return { ...closure, atoms };
}

/**
 * Whether a free read of `name` in a function, lifted alone, is the ambient global: the function's
 * closure does not capture it. Asked of the lifter itself, so R's rule is the lifter's.
 */
const ambient = new Map<string, boolean>();
function readsAsAmbient(name: string): boolean {
  let known = ambient.get(name);
  if (known === undefined) {
    const g = liftAtom(`let c; { const f = () => ${name}; c = f; }`);
    known = !g.nodes.some((n) => n.kind === "diamond-source" && n.diamond?.symbol === name);
    ambient.set(name, known);
  }
  return known;
}

/** The graph with a module's names renamed: its declarations and its free reads of them. */
function renamedGraph(g: DucGraph, rename: ReadonlyMap<string, string>): DucGraph {
  const declares = (label: string): string | undefined => {
    const m = /^declares:(.*)$/.exec(label);
    if (m === null) return undefined;
    const names = JSON.parse(m[1] as string) as string[];
    return names.some((n) => rename.has(n))
      ? `declares:${JSON.stringify(names.map((n) => rename.get(n) ?? n))}`
      : undefined;
  };
  let changed = false;
  const nodes = g.nodes.map((n) => {
    if (n.kind === "diamond-source" && n.diamond !== undefined && rename.has(n.diamond.symbol)) {
      changed = true;
      return { ...n, diamond: { ...n.diamond, symbol: rename.get(n.diamond.symbol) as string } };
    }
    const d = n.kind === "op" && n.label !== undefined ? declares(n.label) : undefined;
    if (d !== undefined) {
      changed = true;
      return { ...n, label: d };
    }
    if (n.closure !== undefined) {
      const closure = renamedGraph(n.closure, rename);
      if (closure !== n.closure) {
        changed = true;
        return { ...n, closure };
      }
    }
    return n;
  });
  return changed ? { ...g, nodes } : g;
}

/** Refuses a requires cycle among the closure's modules. */
function noCycle(modules: readonly ClosureAtom[], byName: ReadonlyMap<string, ClosureAtom>): void {
  const state = new Map<string, 1 | 2>();
  const visit = (a: ClosureAtom): void => {
    const s = state.get(a.name);
    if (s === 2) return;
    if (s === 1) throw new ExportsBindingsRefusal(a.name, "is in a requires cycle");
    state.set(a.name, 1);
    for (const t of Object.values(a.module?.requires ?? {})) {
      const b = byName.get(t);
      if (b !== undefined) visit(b);
    }
    state.set(a.name, 2);
  };
  for (const a of modules) visit(a);
}

/** What a module's own name is bound to: a function part's graph, or a statement's value. */
function declaredValue(
  f: ModuleFacts,
  name: string,
): { readonly part: number; readonly node?: DucNode; readonly fn?: DucGraph } | undefined {
  const part = f.parts.findIndex((q) => q.declares.includes(name));
  const p = f.parts[part];
  if (p === undefined) return undefined;
  if (p.kind === "function") return { part, fn: p.graph };
  const decl = p.graph.nodes.find((n) => p.graph.obs.includes(n.outputs[0] as ValueId));
  const k = p.declares.indexOf(name);
  const v = decl?.inputs[k];
  const node = p.graph.nodes.find((n) => n.outputs.includes(v as ValueId));
  return node !== undefined ? { part, node } : { part };
}

/**
 * A key the closure has a name for, written only from the module's own name `x` (`exports.parse =
 * parse`, after `exports.parse = void 0`): its binding is `x` itself, where nothing can read the key
 * before it is written. That holds when `x` is never assigned again; the writes are at the top level
 * of the module's statements; no statement up to the last of them reads the key; and none of those
 * statements calls a function of the module or lets one go (passes it, stores it, returns it), so
 * nothing it makes runs before the write. A key a getter exports (`getterExport`) is its name too,
 * where nothing else writes the key and the name is assigned only by the module's own statements
 * before the getter, as they run; where no function of the module reads the key, only a requirer
 * reads it, once the module has run. Otherwise undefined.
 */
function aliasOf(f: ModuleFacts, key: string): string | undefined {
  let x: string | undefined;
  // Written by a getter: the key reads the name as it is when read, so the name may be assigned.
  let getters = false;
  let first = Number.POSITIVE_INFINITY;
  let writes = false;
  // Read in a function the module makes: what runs before the write could read it.
  let inside = false;
  let last = -1;
  const voids: number[] = [];
  const reads: number[] = [];
  for (const [i, uses] of f.own.entries())
    for (const u of uses) {
      if (u.kind === "header" || u.key !== key) continue;
      const p = f.parts[i] as ModulePart;
      if (u.kind === "getter") {
        if (u.graph !== p.graph || p.kind !== "statement") return undefined;
        if (x !== undefined && x !== u.name) return undefined;
        x = u.name;
        getters = true;
        first = Math.min(first, i);
        last = Math.max(last, i);
        continue;
      }
      if (u.kind === "read") {
        // Read as the module runs (not in a function it makes): after the write, or no alias.
        if (p.kind === "statement" && u.graph === p.graph) reads.push(i);
        else inside = true;
        continue;
      }
      if (u.graph !== p.graph || p.kind !== "statement") return undefined;
      writes = true;
      const made = producers(u.graph);
      const value = made.get(u.node.inputs[1] as ValueId);
      const name = value?.kind === "diamond-source" ? value.diamond?.symbol : undefined;
      if (name !== undefined) {
        if (x !== undefined && x !== name) return undefined;
        x = name;
        last = Math.max(last, i);
        continue;
      }
      const operand = value?.label === "js.void" ? made.get(value.inputs[0] as ValueId) : undefined;
      if (operand?.kind !== "literal-source") return undefined;
      voids.push(i);
    }
  if (x === undefined || voids.some((i) => i > last) || reads.some((i) => i <= last))
    return undefined;
  const name = x;
  const declared = declaredValue(f, name);
  if (declared === undefined) return undefined;
  // Read in the statement that makes `x`, as the statement runs: there `x` is not yet bound. Read
  // inside the function the statement makes, as `const x = (…) => … exports.x(…)`: the function
  // reads itself, `function-self`, as the lifter reads `const x = (…) => … x(…)` (`rewrite`).
  const making = f.parts[declared.part];
  if (
    making?.kind === "statement" &&
    (f.own[declared.part] as Use[]).some(
      (u) => u.kind === "read" && u.key === key && u.graph === making.graph,
    )
  )
    return undefined;
  if (getters && writes) return undefined;
  // A name the key reads: assigned again nowhere, or, under a getter, only by the module's own
  // statements before it, as they run (`let X; { X = class … }`, the lift's `var X = class …`), so
  // that once the module has run it is what the getter would read.
  for (const [j, q] of f.parts.entries()) {
    if (!writtenFreeNames(q.graph).includes(name)) continue;
    if (!getters || q.kind !== "statement" || j >= first) return undefined;
    if (
      q.graph.nodes.some(
        (n) => n.closure !== undefined && writtenFreeNames(n.closure).includes(name),
      )
    )
      return undefined;
  }
  // The module's functions: its function parts' names, and its names bound to a closure.
  const functions = new Set<string>();
  for (const q of f.parts)
    for (const n of q.declares) {
      const d = declaredValue(f, n);
      if (d?.fn !== undefined || d?.node?.closure !== undefined) functions.add(n);
    }
  // A getter's key no function of the module reads: only a requirer reads it, once the module has
  // run, and a read at the top level comes after the getter (`reads`).
  if (getters && !inside) return x;
  const helperParts = new Set(f.helpers.values());
  for (let i = 0; i <= last; i++) {
    const q = f.parts[i] as ModulePart;
    // A TypeScript helper's statement makes a function it runs nowhere (it is rewritten or goes).
    if (q.kind !== "statement" || helperParts.has(i)) continue;
    const g = q.graph;
    const decl = g.nodes.find((n) => g.obs.includes(n.outputs[0] as ValueId));
    const exportsValues = freeValues(g, "exports");
    for (const n of g.nodes) {
      const fn =
        n.closure !== undefined ||
        (n.kind === "diamond-source" && n.diamond !== undefined && functions.has(n.diamond.symbol));
      if (!fn) continue;
      // Bound to its name, written to a key, or captured by a function made here: nothing runs it.
      // Nor given to the cell the statement makes for it, `{ value }` (the lift's form for a
      // binding a function it makes reads: deep-object-diff's `addedDiff`, which calls itself in
      // its `reduce`, #1667 12-29).
      const made = producers(g);
      for (const m of g.nodes)
        m.inputs.forEach((v, k) => {
          if (v !== n.outputs[0]) return;
          const exported =
            WRITE.test(m.label ?? "") && k === 1 && exportsValues.has(m.inputs[0] as ValueId);
          const celled =
            m.label === ".value=" &&
            k === 1 &&
            made.get(m.inputs[0] as ValueId)?.label === 'object:["value"]';
          if (m !== decl && !exported && !celled && m.closure === undefined && !definesOnly(m))
            x = undefined;
        });
    }
  }
  return x === undefined ? undefined : aliasedName(f, x);
}

/**
 * The name a key's alias reads, where the alias is only that: Babel's `var _default = addedDiff;`
 * then `exports.default = _default;` (#1667 12-29, deep-object-diff, whose every module declares a
 * `_default` of its own). Bound to `addedDiff`, the key is the function's own name, and the alias,
 * read by nothing then, goes. Only where the alias's statement is `var x = y;` alone, after the
 * statement that declares `y`, and the module assigns neither name anywhere; otherwise the alias.
 */
function aliasedName(f: ModuleFacts, x: string): string {
  const alias = declaredValue(f, x);
  const p = alias !== undefined ? f.parts[alias.part] : undefined;
  const source = alias?.node;
  if (p?.kind !== "statement" || p.declares.length !== 1 || source === undefined) return x;
  // The statement is its declaration and the name it reads, nothing else.
  if (p.graph.nodes.length !== 2) return x;
  if (source.kind !== "diamond-source" || source.diamond?.reason !== "free-identifier") return x;
  const y = source.diamond.symbol;
  const read = declaredValue(f, y);
  if (read === undefined || read.part >= (alias as { part: number }).part) return x;
  for (const q of f.parts) {
    const written = writtenFreeNames(q.graph);
    if (written.includes(x) || written.includes(y)) return x;
    if (
      q.graph.nodes.some(
        (n) =>
          n.closure !== undefined &&
          (writtenFreeNames(n.closure).includes(x) || writtenFreeNames(n.closure).includes(y)),
      )
    )
      return x;
  }
  return y;
}

/**
 * A class made with no static field or block (`class:` with the lifter's member entries): making it
 * runs none of the functions it is made from, its constructor and methods.
 */
function definesOnly(m: DucNode): boolean {
  if (!m.label?.startsWith("class:")) return false;
  const entries = JSON.parse(m.label.slice("class:".length)) as unknown[][];
  return !entries.some((e) => e[0] === "block" || (e[0] === "field" && e[2] === true));
}

/** Refuses a key called as a method unless every value written to it is a function reading no `this`. */
function noThis(f: ModuleFacts, key: string, module: string): void {
  for (const u of f.own.flat()) {
    if ((u.kind !== "write" && u.kind !== "getter") || u.key !== key) continue;
    const made0 = producers(u.graph);
    const value =
      u.kind === "getter"
        ? u.graph.nodes.find((m) => m.kind === "diamond-source" && m.diamond?.symbol === u.name)
        : made0.get(u.node.inputs[1] as ValueId);
    // `void 0` (TypeScript's header): called, it throws a TypeError either way.
    if (
      value?.label === "js.void" &&
      made0.get(value.inputs[0] as ValueId)?.kind === "literal-source"
    )
      continue;
    // A function made here, or a name of the module's bound to one, which nothing assigns again.
    const name = value?.kind === "diamond-source" ? value.diamond?.symbol : undefined;
    const declared = name !== undefined ? declaredValue(f, name) : undefined;
    const made = value?.closure !== undefined ? value : declared?.node;
    const fn = made?.closure ?? declared?.fn;
    // An arrow's `this` is where it is made, whoever calls it.
    const arrow = made?.label === "closure" || made?.label === "async closure";
    if (
      fn === undefined ||
      (!arrow && readsThis(fn)) ||
      (name !== undefined && f.parts.some((q) => writtenFreeNames(q.graph).includes(name)))
    )
      throw new ExportsBindingsRefusal(
        module,
        `calls ${key} as a method, and a value written to it may read \`this\``,
      );
  }
}

/** A free name's diamond as the lifter gives it (a platform name's reason is its own). */
const diamonds = new Map<string, NonNullable<DucNode["diamond"]>>();
function diamondOf(name: string): NonNullable<DucNode["diamond"]> {
  const have = diamonds.get(name);
  if (have !== undefined) return have;
  const d = liftAtom(`${name};`).nodes.find((n) => n.diamond?.symbol === name)?.diamond;
  if (d === undefined) throw new Error(`${name} lifts to no free name`);
  diamonds.set(name, d);
  return d;
}

/** A node with its heap-order flag set, or without it. */
function withOrder(n: DucNode, order: 1 | undefined): DucNode {
  const { order: _, ...rest } = n;
  return order === 1 ? { ...rest, order } : rest;
}

/** A module record's graph: only its declared names, as `graph` is for a module of its parts. */
function declaresGraph(names: readonly string[]): DucGraph {
  return {
    nodes: [
      {
        id: nodeId("n0"),
        kind: "op",
        inputs: [],
        outputs: [valueId("v0")],
        label: `${DECLARES}${JSON.stringify(names)}`,
      },
    ],
    values: [valueId("v0")],
    obs: [valueId("v0")],
  };
}

/** Whether a statement's graph declares nothing and does nothing. */
const isEmpty = (g: DucGraph): boolean =>
  g.nodes.length === 1 && (g.nodes[0] as DucNode).label === `${DECLARES}[]`;

/**
 * `const x = require(..)` as `require(..)`: the statement declares nothing, the call stays. Bound
 * through a helper (`const x = __importDefault(require(..))`), the helper's call goes too: on that
 * module it returns its argument, and it does nothing else.
 */
function unbind(g: DucGraph): DucGraph {
  const decl = g.nodes.find((n) => g.obs.includes(n.outputs[0] as ValueId)) as DucNode;
  const made = producers(g);
  const call = made.get(decl.inputs[0] as ValueId);
  const callee = call?.label === "CallExpression" ? made.get(call.inputs[0] as ValueId) : undefined;
  const helper =
    callee?.kind === "diamond-source" && IMPORTERS.has(callee.diamond?.symbol ?? "")
      ? call
      : undefined;
  const gone = new Set<DucNode>();
  if (helper !== undefined && callee !== undefined) {
    gone.add(helper);
    if (g.nodes.filter((n) => n.inputs.includes(callee.outputs[0] as ValueId)).length === 1)
      gone.add(callee);
  }
  const out = helper?.outputs[0];
  const before = helper?.order === 1 ? helper.inputs[helper.inputs.length - 1] : undefined;
  const nodes = g.nodes.flatMap((n) => {
    if (gone.has(n)) return [];
    if (n === decl) return [{ ...n, inputs: [], label: `${DECLARES}[]` }];
    // A later node ordered after the helper's call is ordered after what came before it.
    const t = n.order === 1 ? n.inputs.length - 1 : -1;
    if (out === undefined || n.inputs[t] !== out) return [n];
    return [
      before !== undefined
        ? { ...n, inputs: [...n.inputs.slice(0, -1), before] }
        : withOrder({ ...n, inputs: n.inputs.slice(0, -1) }, undefined),
    ];
  });
  const values = new Set(nodes.flatMap((n) => n.outputs));
  return { ...g, nodes, values: g.values.filter((v) => values.has(v)) };
}

/** A key's binding, for a read or a write of it: undefined for a write that goes. */
type Resolver = (key: string, write: boolean) => string | undefined;

/**
 * One graph with each use of a module object written to its binding: a read of a key to the
 * binding (a `binding` read where the graph writes it, else the name itself), a write to a bound key
 * to a `binding=`, a write to an unbound key gone (its value kept where it does something), and the
 * `__esModule` and `Symbol.toStringTag` headers gone. The heap order skips what goes. A name the graph reads is its free
 * name at the top level; in a closure, a capture (`captured`, for the closure node to give); in a
 * loop, an invariant, as the lifter reads a name there.
 */
function rewrite(
  g: DucGraph,
  from: ReadonlyMap<ValueId, Resolver>,
  module: string,
  closure = false,
  self?: string,
): { graph: DucGraph; captured: string[] } {
  const objects = new Map(from);
  // Inside a loop an object is its invariant.
  const held = new Set(objects.keys());
  throughLoops(g, held, module);
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of g.nodes) {
      if (n.loop === undefined) continue;
      const offset = n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0);
      n.loop.invariant.forEach((inner, j) => {
        const r = objects.get(n.inputs[offset + j] as ValueId);
        if (r !== undefined && held.has(inner) && !objects.has(inner)) {
          objects.set(inner, r);
          changed = true;
        }
      });
    }
  }
  let next = Math.max(0, ...g.values.map((v) => Number(/\d+$/.exec(v)?.[0] ?? 0))) + 1;
  let nextNode = Math.max(0, ...g.nodes.map((n) => Number(/\d+$/.exec(n.id)?.[0] ?? 0))) + 1;
  const fresh = (): ValueId => valueId(`v${next++}`);
  const added: DucNode[] = [];
  const captured: string[] = [];
  const base = new Map<string, ValueId>();
  if (!closure)
    for (const n of g.nodes)
      if (n.kind === "diamond-source" && n.diamond !== undefined)
        base.set(n.diamond.symbol, n.outputs[0] as ValueId);
  const baseSource = (name: string): ValueId => {
    const have = base.get(name);
    if (have !== undefined) return have;
    const v = fresh();
    // The function this graph is, read through its own key: the function itself, as the lifter
    // reads a const arrow that names itself (`const g = (n) => g(n - 1)`).
    if (closure && name === self) {
      added.push({
        id: nodeId(`n${nextNode++}`),
        kind: "op",
        inputs: [],
        outputs: [v],
        label: "function-self",
        origin: { kind: "FunctionSelf", text: name },
      });
      base.set(name, v);
      return v;
    }
    if (closure) {
      captured.push(name);
      added.push({
        id: nodeId(`n${nextNode++}`),
        kind: "param-source",
        inputs: [],
        outputs: [v],
        // Placed after the closure's captures by the caller (`capture`).
        label: `capture:${captured.length - 1}`,
        origin: { kind: "Capture", text: name },
      });
    } else
      added.push({
        id: nodeId(`n${nextNode++}`),
        kind: "diamond-source",
        inputs: [],
        outputs: [v],
        diamond: diamondOf(name),
        origin: { kind: "DiamondSource", text: name },
      });
    base.set(name, v);
    return v;
  };
  // Loops by id, their inputs and invariants as they grow.
  const loops = new Map<string, { inputs: ValueId[]; invariant: ValueId[] }>();
  for (const n of g.nodes)
    if (n.loop !== undefined)
      loops.set(n.loop.id, { inputs: [...n.inputs], invariant: [...n.loop.invariant] });
  const bodyRegion = new Map<string, string>();
  for (const n of g.nodes)
    if (n.loop !== undefined)
      bodyRegion.set(
        n.loop.id,
        n.region !== undefined ? `${n.region}/${n.loop.id}.b` : `${n.loop.id}.b`,
      );
  const loopOffset = new Map<string, number>();
  for (const n of g.nodes)
    if (n.loop !== undefined)
      loopOffset.set(n.loop.id, n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0));
  const enclosing = (region: string | undefined): string[] =>
    (region ?? "")
      .split("/")
      .flatMap((seg) =>
        seg.endsWith(".b") && loops.has(seg.slice(0, -2)) ? [seg.slice(0, -2)] : [],
      );
  const source = (name: string, region: string | undefined): ValueId => {
    let v = baseSource(name);
    for (const id of enclosing(region)) {
      const l = loops.get(id) as { inputs: ValueId[]; invariant: ValueId[] };
      const offset = loopOffset.get(id) as number;
      const j = l.inputs.slice(offset).indexOf(v);
      if (j >= 0) v = l.invariant[j] as ValueId;
      else {
        // The invariant's source, at the body's own level, as the lifter makes it.
        const inner = fresh();
        added.push({
          id: nodeId(`n${nextNode++}`),
          kind: "carry-source",
          inputs: [],
          outputs: [inner],
          label: `invariant:${l.invariant.length}`,
          region: bodyRegion.get(id) as string,
          origin: { kind: "LoopInvariant", text: name },
        });
        l.inputs.push(v);
        l.invariant.push(inner);
        v = inner;
      }
    }
    return v;
  };
  const resolverOf = (v: ValueId): Resolver => objects.get(v) as Resolver;
  // This graph's own uses (its closures' are rewritten with them).
  const uses = usesIn(g, new Set(objects.keys()), module).filter((u) => u.graph === g);
  // The names this graph writes, once written: a read of one is then a `binding` read.
  const written = new Set<string>();
  for (const n of g.nodes)
    if (n.label === "binding=") {
      const s = g.nodes.find((m) => m.outputs.includes(n.inputs[0] as ValueId));
      if (s?.diamond !== undefined) written.add(s.diamond.symbol);
    }
  for (const u of uses)
    if (u.kind === "write") {
      const name = resolverOf(u.node.inputs[0] as ValueId)(u.key, true);
      if (name !== undefined) written.add(name);
    }
  const replaced = new Map<DucNode, DucNode | undefined>();
  // Each value that goes, and what its uses read instead (a token's uses, the token before it).
  const alias = new Map<ValueId, ValueId | undefined>();
  const tokenAlias = new Map<ValueId, ValueId | undefined>();
  const tokenOf = (n: DucNode): ValueId | undefined =>
    n.order === 1 ? (n.inputs[n.inputs.length - 1] as ValueId) : undefined;
  for (const u of uses) {
    const n = u.node;
    // The headers and a getter's definition go: a read of the getter's key reads its name.
    if (u.kind === "header" || u.kind === "getter") {
      replaced.set(n, undefined);
      tokenAlias.set(n.outputs[0] as ValueId, tokenOf(n));
      continue;
    }
    const name = resolverOf(n.inputs[0] as ValueId)(u.key, u.kind === "write");
    if (u.kind === "write") {
      if (name === undefined) {
        replaced.set(n, undefined);
        alias.set(n.outputs[0] as ValueId, n.inputs[1] as ValueId);
        tokenAlias.set(n.outputs[0] as ValueId, tokenOf(n));
      } else
        replaced.set(n, {
          ...n,
          label: "binding=",
          inputs: [source(name, n.region), ...n.inputs.slice(1)],
        });
      continue;
    }
    if (name === undefined) throw new ExportsBindingsRefusal(module, `reads ${u.key}, unbound`);
    if (written.has(name))
      replaced.set(n, {
        ...n,
        label: "binding",
        inputs: [source(name, n.region), ...n.inputs.slice(1)],
      });
    else {
      replaced.set(n, undefined);
      alias.set(n.outputs[0] as ValueId, source(name, n.region));
      tokenAlias.set(n.outputs[0] as ValueId, tokenOf(n));
    }
  }
  // TypeScript's `(0, exports.f)`, a read of a key made a plain value: once the key is a name, it is
  // the name (`(0, f)` is `f`), as the emitter writes it.
  const made = producers(g);
  for (const n of g.nodes) {
    if (n.label !== "," || n.inputs.length !== 2) continue;
    const zero = made.get(n.inputs[0] as ValueId);
    const operand = n.inputs[1] as ValueId;
    const read = made.get(operand);
    if (
      zero?.kind === "literal-source" &&
      zero.label === "0" &&
      read !== undefined &&
      replaced.has(read) &&
      replaced.get(read) === undefined &&
      alias.has(operand)
    ) {
      replaced.set(n, undefined);
      alias.set(n.outputs[0] as ValueId, operand);
    }
  }
  // Each closure given an object: its graph rewritten, its new captures given here, and a capture
  // of an object nothing reads any more gone.
  for (const n of g.nodes) {
    if (n.closure === undefined) continue;
    const inner = new Map<ValueId, Resolver>();
    n.inputs.forEach((v, i) => {
      const r = objects.get(v);
      if (r === undefined) return;
      const param = n.closure?.nodes.find(
        (m) => m.kind === "param-source" && /^\d+/.exec(m.label ?? "")?.[0] === String(i),
      );
      if (param !== undefined) inner.set(param.outputs[0] as ValueId, r);
    });
    if (inner.size === 0) continue;
    // A closure this statement declares under its own name (`const g = (…) => …`): reading that
    // name is reading itself.
    const declaredAs =
      !closure &&
      n.name !== undefined &&
      g.nodes.some(
        (m) => m.inputs[0] === n.outputs[0] && m.label === `declares:${JSON.stringify([n.name])}`,
      )
        ? n.name
        : undefined;
    const r = rewrite(n.closure, inner, module, true, declaredAs);
    let inputs = [...n.inputs];
    let graph = r.graph;
    // The new captures after the old ones, the closure's own parameters after them.
    const captures = n.inputs.length;
    graph = relabel(graph, (k) => (k >= captures ? k + r.captured.length : k));
    graph = {
      ...graph,
      nodes: graph.nodes.map((m) => {
        const c = m.kind === "param-source" ? /^capture:(\d+)$/.exec(m.label ?? "") : null;
        return c === null ? m : { ...m, label: String(captures + Number(c[1])) };
      }),
    };
    inputs = [...inputs, ...r.captured.map((name) => source(name, n.region))];
    // A capture of an object the closure no longer reads goes, the later parameters moving down.
    for (let i = captures - 1; i >= 0; i--) {
      if (!objects.has(n.inputs[i] as ValueId)) continue;
      const param = graph.nodes.find(
        (m) => m.kind === "param-source" && /^\d+/.exec(m.label ?? "")?.[0] === String(i),
      );
      const v = param?.outputs[0];
      if (param === undefined || graph.nodes.some((m) => m.inputs.includes(v as ValueId))) continue;
      graph = relabel(
        {
          ...graph,
          nodes: graph.nodes.filter((m) => m !== param),
          values: graph.values.filter((x) => x !== v),
        },
        (k) => (k > i ? k - 1 : k),
      );
      inputs.splice(i, 1);
    }
    replaced.set(n, { ...(replaced.get(n) ?? n), inputs, closure: graph });
  }
  const resolveToken = (from: ValueId | undefined): ValueId | undefined => {
    let v = from;
    while (v !== undefined && tokenAlias.has(v)) v = tokenAlias.get(v);
    return v;
  };
  const resolve = (v: ValueId): ValueId => {
    let x: ValueId | undefined = v;
    while (x !== undefined && alias.has(x)) x = alias.get(x);
    return x as ValueId;
  };
  // No token yet, at a region's level: the literal `undefined`.
  const noTokens = new Map<string, ValueId>();
  const late: DucNode[] = [];
  const noToken = (region: string | undefined): ValueId => {
    const have = noTokens.get(region ?? "");
    if (have !== undefined) return have;
    const v = fresh();
    late.push({
      id: nodeId(`n${nextNode++}`),
      kind: "literal-source",
      inputs: [],
      outputs: [v],
      label: "undefined",
      ...(region !== undefined ? { region } : {}),
      origin: { kind: "Uninitialized" },
    });
    noTokens.set(region ?? "", v);
    return v;
  };
  let out: DucNode[] = [];
  for (const n0 of [...g.nodes, ...added]) {
    const n = replaced.has(n0) ? replaced.get(n0) : n0;
    if (n === undefined) continue;
    const inputs: ValueId[] = [];
    let order = n.order;
    n.inputs.forEach((v, i) => {
      if (isToken(n, i)) {
        const t = tokenAlias.has(v) ? resolveToken(v) : v;
        if (t === undefined) order = undefined;
        else inputs.push(t);
        return;
      }
      // A heap merge's branches are tokens: none before is `undefined`, as the lifter writes it.
      if (n.kind === "sel" && n.label === "heap" && i > 0 && tokenAlias.has(v)) {
        inputs.push(resolveToken(v) ?? noToken(n.region));
        return;
      }
      if (tokenAlias.has(v) && !alias.has(v))
        throw new ExportsBindingsRefusal(module, `reads the order of a use it rewrites${text(n)}`);
      inputs.push(resolve(v));
    });
    let copy = withOrder({ ...n, inputs }, order);
    if (n.loop !== undefined) {
      const l = loops.get(n.loop.id) as { inputs: ValueId[]; invariant: ValueId[] };
      const extra = l.inputs.slice(n.inputs.length).map(resolve);
      copy = {
        ...copy,
        inputs: [...copy.inputs, ...extra],
        loop: { ...n.loop, invariant: l.invariant.map(resolve) },
      };
    }
    // What the loop carries to its next pass and tests, through what R replaced.
    if (copy.loop !== undefined)
      copy = {
        ...copy,
        loop: {
          ...copy.loop,
          next: copy.loop.next.map(resolve),
          ...(copy.loop.cond !== undefined ? { cond: resolve(copy.loop.cond) } : {}),
        },
      };
    out.push(copy);
  }
  out.push(...late);
  // What nothing reads any more and does nothing goes: the header's arguments (`Symbol.toStringTag`
  // among them), an unbound key's value that only computes, an object's source and its loops'
  // invariants.
  const obs = g.obs.map(resolve);
  for (;;) {
    const read = new Set(out.flatMap((n) => n.inputs));
    for (const v of obs) read.add(v);
    for (const n of out)
      if (n.loop !== undefined) {
        for (const v of [...n.loop.next, ...(n.loop.cond !== undefined ? [n.loop.cond] : [])])
          read.add(v);
      }
    const dead = out.filter(
      (n) =>
        n.outputs.length > 0 &&
        n.outputs.every((v) => !read.has(v)) &&
        n.loop === undefined &&
        n.region === undefined &&
        (n.kind === "literal-source" ||
          n.kind === "diamond-source" ||
          n.label === "js.void" ||
          n.label?.startsWith("object:") === true ||
          (n.label === "function" && n.closure !== undefined) ||
          (n.label === ".defineProperty" &&
            out.find((m) => m.outputs.includes(n.inputs[0] as ValueId))?.diamond?.symbol ===
              "Object") ||
          (n.label === ".toStringTag" &&
            n.inputs.length === 1 &&
            out.find((m) => m.outputs.includes(n.inputs[0] as ValueId))?.diamond?.symbol ===
              "Symbol")),
    );
    // A loop's invariant nothing in it reads any more: its input and its source go with it, and
    // the later invariants' sources move down.
    let loopsChanged = false;
    const sourceLabel = new Map<ValueId, string | undefined>();
    out = out.map((n) => {
      if (n.loop === undefined) return n;
      const offset = n.loop.carry.length + (n.loop.iterate !== undefined ? 1 : 0);
      const keep = n.loop.invariant.map((v) => read.has(v));
      if (keep.every(Boolean)) return n;
      loopsChanged = true;
      const kept = n.loop.invariant.filter((_, j) => keep[j]);
      n.loop.invariant.forEach((v, j) =>
        sourceLabel.set(v, keep[j] ? `invariant:${kept.indexOf(v)}` : undefined),
      );
      return {
        ...n,
        inputs: n.inputs.filter((_, i) => i < offset || keep[i - offset]),
        loop: { ...n.loop, invariant: kept },
      };
    });
    if (sourceLabel.size > 0)
      out = out.flatMap((n) => {
        const v = n.outputs[0] as ValueId;
        if (n.kind !== "carry-source" || !sourceLabel.has(v)) return [n];
        const label = sourceLabel.get(v);
        return label === undefined ? [] : [{ ...n, label }];
      });
    if (dead.length === 0 && !loopsChanged) break;
    const gone = new Set(dead);
    for (const d of dead) if (d.order === 1) tokenAlias.set(d.outputs[0] as ValueId, tokenOf(d));
    out = out
      .filter((n) => !gone.has(n))
      .map((n) => {
        if (n.order !== 1) return n;
        const t = n.inputs[n.inputs.length - 1] as ValueId;
        if (!tokenAlias.has(t)) return n;
        const r = resolveToken(t);
        return withOrder(
          { ...n, inputs: r === undefined ? n.inputs.slice(0, -1) : [...n.inputs.slice(0, -1), r] },
          r === undefined ? undefined : 1,
        );
      });
  }
  const values = [
    ...out.flatMap((n) => n.outputs),
    ...out.flatMap((n) => (n.loop !== undefined ? [...n.loop.carry, ...n.loop.invariant] : [])),
    ...out.flatMap((n) => (n.loop?.iterate !== undefined ? [n.loop.iterate.element] : [])),
  ];
  return { graph: { ...g, nodes: out, values: [...new Set(values)], obs }, captured };
}

/**
 * A graph with its top-level parameters' indices mapped (a closure's captures and parameters): a
 * label is its index, then its marks (`=`, `...`, the primitive mark), which stay.
 */
function relabel(g: DucGraph, map: (index: number) => number): DucGraph {
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      const m = n.kind === "param-source" ? /^(\d+)(.*)$/.exec(n.label ?? "") : null;
      return m === null ? n : { ...n, label: `${map(Number(m[1]))}${m[2]}` };
    }),
  };
}

/** A part's text as the emitter writes it, or a refusal. */
/** The graph a part's text written with the source's names lifts to, if it can be written. */
function namedLift(p: ModulePart): DucGraph | undefined {
  if (p.names === undefined) return undefined;
  const signature = { inputs: [], values: p.names };
  try {
    return liftAtom(
      p.kind === "function"
        ? emitTypeScript(p.graph, signature, { name: p.declares[0] as string, tryStatements: true })
        : emitTypeScript(p.graph, signature, { tryStatements: true }),
    );
  } catch {
    return undefined;
  }
}

function partText(p: ModulePart, module: string): string {
  try {
    return p.kind === "function"
      ? emitTypeScript(p.graph, undefined, { name: p.declares[0] as string, tryStatements: true })
      : emitTypeScript(p.graph, undefined, { tryStatements: true });
  } catch (e) {
    throw new ExportsBindingsRefusal(module, `a statement cannot be written: ${String(e)}`);
  }
}

/**
 * A graph's identity with each closure in it canonical first. `graphIdentity` reads a graph's
 * closures as they are, as the lifter leaves them canonical; R rewrites a closure in place, keeping
 * its values' ids, which the source's names are keyed by, so only this copy is made canonical.
 */
function structuralIdentity(g: DucGraph): string {
  const deep = (x: DucGraph): DucGraph => {
    if (!x.nodes.some((n) => n.closure !== undefined)) return x;
    return {
      ...x,
      nodes: x.nodes.map((n) =>
        n.closure === undefined ? n : { ...n, closure: canonicalGraph(deep(n.closure)) },
      ),
    };
  };
  return graphIdentity(deep(g));
}

/** The identity of the graph a part's text lifts to, or a refusal. */
function liftedIdentity(p: ModulePart, module: string): { id: string; graph: DucGraph } {
  try {
    const graph = liftAtom(partText(p, module));
    return { id: graphIdentity(graph), graph };
  } catch (e) {
    if (e instanceof ExportsBindingsRefusal) throw e;
    throw new ExportsBindingsRefusal(module, `a statement's text does not lift: ${String(e)}`);
  }
}

/**
 * The round trip (ruling 1 of 12-23 05:45): the rewritten part's text, as the emitter writes it,
 * lifts to R's graph, or the closure is not rewritten. A part the shave stored typed (its own text
 * lifts to the untyped graph, not to it) is checked on the graph its text lifts to: the rewritten
 * text lifts to R of that graph.
 */
function roundTrip(
  stored: ModulePart,
  rewritten: ModulePart,
  r: (g: DucGraph) => DucGraph,
  module: string,
): void {
  const before = liftedIdentity(stored, module);
  const expected = before.id === graphIdentity(stored.graph) ? rewritten.graph : r(before.graph);
  if (liftedIdentity(rewritten, module).id !== structuralIdentity(expected))
    throw new ExportsBindingsRefusal(
      module,
      `a rewritten statement's text lifts to another graph (${rewritten.declares.join(", ") || "a statement"})`,
    );
}
