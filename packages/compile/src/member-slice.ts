// SPDX-License-Identifier: Apache-2.0
/**
 * A class's members kept by the names the closure reads (#2128 step 2).
 *
 * @decision DEC-EMIT-MEMBER-SLICE-001
 * title: at emit, a class keeps the methods and accessors whose names the closure's code reads;
 *   the slice needs a proof, and is refused by default
 * status: decided (#2128, the steward's go of 2026-12-17); opt-in (the steward, 2026-12-20)
 * rationale:
 *   A class brings every method its body defines, though a root may call one: semver's `coerce`
 *   keeps `SemVer.compare`, `compareMain`, `comparePre`, `compareBuild` and `inc`, which nothing it
 *   runs reaches. A method is reached by reading its name from an instance, the class or the
 *   prototype. So a method may be left out when (1) no code of the closure reads its name with a
 *   constant key (`.name`, `?.name`, `super.name`, or a computed key whose value is that string),
 *   (2) no computed read anywhere in the closure has a key that may be that name, an unknown string
 *   or an object (whose conversion is a string), (3) the program uses no reflection that lists or
 *   reaches members by other means (`Reflect`, `Object.getOwnPropertyNames`, `getPrototypeOf`,
 *   `setPrototypeOf`, `defineProperty`, `Proxy`, `eval`, `Function`), and (4) neither the class, its
 *   prototype nor an instance of it reaches code outside the closure: the roots' results, a call of
 *   an unknown function, a write into an unknown object, a throw. Names a platform calls by
 *   protocol (`constructor`, `toString`, `valueOf`, `toJSON`, `then`, `next`, `return`, `throw`,
 *   `toLocaleString`) and computed or symbol-named members are always kept, and so is every member
 *   of a class that extends something not in the closure (a platform class calls its own
 *   subclass's methods by name).
 *
 *   (2) and (4) need the values the program computes, so this runs a points-to analysis over the
 *   closure's graphs: flow- and context-insensitive, allocation sites as objects with fields per
 *   site, a closure's captures read from where it is made, `require` with a literal resolved by the
 *   module's record, calls of the closure's own functions binding arguments, receiver and results.
 *   Anything it does not model is unknown (`T`): a key that may be unknown refuses the slice, an
 *   object passed to an unknown function escapes. A platform function is assumed to return what it
 *   was given, to call back what it was given, and to write no property named after a method into
 *   its arguments; one that lists or defines members is reflection, (3). The stored graphs are not
 *   changed: the slice is taken on the collected closure, as the export-object slice is.
 *
 *   OPT-IN (the steward, 2026-12-20, #2235). Measured on B10 after #2209's fix, the slice changes no
 *   task (coerce-semver 117 → 117: all of semver runs at load and something reads every `SemVer`
 *   method; zod refused on a computed read with an unknown key). An analysis that can drop a method
 *   from a shipped program and pays nothing is still risk, so it runs only when asked
 *   (`collectClosure`'s `sliceMembers`, `yakcc emit --slice-members`) until a recorded benchmark run
 *   shows a task it moves; that run's record says what the default becomes then.
 */
import {
  type DucGraph,
  type DucNode,
  type GraphClosure,
  declaredNamesOf,
  sameFormatAs,
} from "@yakcc/duc";

type ClosureAtom = GraphClosure["atoms"][number];

/** Names the platform calls on an object by protocol: never left out. */
const PROTOCOL = new Set([
  "constructor",
  "toString",
  "valueOf",
  "toJSON",
  "toLocaleString",
  "then",
  "next",
  "return",
  "throw",
]);

/** Member names and free names that reach members other than by reading them by name. */
const REFLECTIVE_MEMBERS = new Set([
  "getOwnPropertyNames",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getPrototypeOf",
  "setPrototypeOf",
  "defineProperty",
  "defineProperties",
  "ownKeys",
  "__proto__",
  "__lookupGetter__",
  "__lookupSetter__",
  "__defineGetter__",
  "__defineSetter__",
]);
/** Platform objects every member of which is reflective, and the global objects that hold them. */
const REFLECTIVE_GLOBALS = new Set(["Reflect", "Proxy"]);
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "window", "self"]);
/** Free names that make code from text: any name may then be read, so nothing is left out. */
const CODE_GLOBALS = new Set(["eval", "Function"]);

/** Built-in members a value of each kind has before anything is written to it. */
const OBJECT_PROTO = [
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
];
const FUNCTION_PROTO = [...OBJECT_PROTO, "apply", "bind", "call", "length", "name"];
const ARRAY_PROTO = [
  ...OBJECT_PROTO,
  "length",
  "at",
  "concat",
  "copyWithin",
  "entries",
  "every",
  "fill",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "pop",
  "push",
  "reduce",
  "reduceRight",
  "reverse",
  "shift",
  "slice",
  "some",
  "sort",
  "splice",
  "unshift",
  "values",
];

/** A member a class defines, from its label. */
interface Member {
  readonly kind: string;
  readonly name: string | null;
  readonly isStatic: boolean;
  /** The closure node that defines it, and the graph it is in. */
  readonly fn?: string;
}

/** The result: the closure, sliced where it may be, and what was left out or why not. */
export interface MemberSlice {
  readonly closure: GraphClosure;
  /** Each class sliced: its name and the members left out. */
  readonly dropped: readonly { readonly className: string; readonly members: readonly string[] }[];
  /** Why nothing was sliced, when candidates were refused for the whole closure. */
  readonly refused?: string;
  /** Classes kept whole although members were candidates, and why. */
  readonly kept: readonly { readonly className: string; readonly why: string }[];
}

// Abstract values: sets of tokens.
//   "S:<s>" a string constant; "S*" any string; "N" a primitive that is not a string;
//   "O:<site>" an object or function of the closure; "P" a platform member; "T" unknown.
type Val = Set<string>;

interface GraphInfo {
  readonly key: string;
  readonly graph: DucGraph;
  readonly atom: ClosureAtom;
  /** For a closure's graph: the node that makes it, and the key of the graph that node is in. */
  readonly parent?: { readonly key: string; readonly node: DucNode };
  readonly producers: Map<string, DucNode>;
}

/** A parameter's index, from its label (`0`, or `0:prim` with its type). */
const paramIndex = (l: string | undefined): number => Number.parseInt(l ?? "", 10);
const isPropRead = (l: string | undefined): boolean =>
  l !== undefined && (/^\??\.[^=]+$/.test(l) || /^super\.[^=]+$/.test(l)) && !l.startsWith("...");
const propName = (l: string): string => l.replace(/^(\?\.|\.|super\.)/, "");
const isPropWrite = (l: string | undefined): boolean => l !== undefined && /^\.[^=]+=$/.test(l);
const isComputedRead = (l: string | undefined): boolean =>
  l === "ElementAccess" || l === "ElementAccess?." || l === "super[]";
const isCall = (n: DucNode): boolean =>
  n.kind === "op" &&
  (n.label === "CallExpression" ||
    n.label === "CallExpression?." ||
    n.label === "NewExpression" ||
    n.label === "TaggedTemplateExpression");

/** The inputs that feed a node, its heap token left out. */
const fed = (n: DucNode): readonly string[] =>
  (n.order === 1 ? n.inputs.slice(0, -1) : n.inputs) as readonly string[];

function literalVal(label: string | undefined): Val {
  if (label === undefined) return new Set(["T"]);
  if (label.startsWith('"')) {
    try {
      return new Set([`S:${JSON.parse(label) as string}`]);
    } catch {
      return new Set(["S*"]);
    }
  }
  if (label.startsWith("/")) return new Set(["T"]);
  return new Set(["N"]);
}

/**
 * The member slice of a closure: each class keeps the methods and accessors whose names its code
 * reads, where the analysis proves no other read can reach them (DEC-EMIT-MEMBER-SLICE-001).
 */
/** How many value elements the analysis may look at before it gives up and keeps every member. */
export const WORK_BUDGET = 20_000_000;
const OVER_BUDGET = Symbol("over budget");

export function sliceClassMembers(closure: GraphClosure): MemberSlice {
  try {
    return slice(closure);
  } catch (e) {
    if (e === OVER_BUDGET)
      return {
        closure,
        dropped: [],
        kept: [],
        refused: `the analysis looked at more than ${WORK_BUDGET} values without settling`,
      };
    throw e;
  }
}

function slice(closure: GraphClosure): MemberSlice {
  // --- graphs, closures and classes --------------------------------------------------------------
  const graphs: GraphInfo[] = [];
  const graphOfClosure = new Map<string, string>(); // "<graphKey>/<nodeId>" → closure graph key
  const classes = new Map<
    string,
    {
      key: string;
      node: DucNode;
      graph: string;
      members: Member[];
      parent?: string;
      name: string;
    }
  >();
  const visit = (graph: DucGraph, atom: ClosureAtom, key: string, parent?: GraphInfo["parent"]) => {
    const producers = new Map<string, DucNode>();
    for (const n of graph.nodes) for (const o of n.outputs) producers.set(o as string, n);
    graphs.push({ key, graph, atom, ...(parent !== undefined ? { parent } : {}), producers });
    for (const n of graph.nodes) {
      if (n.closure !== undefined) {
        const child = `${key}/${n.id}`;
        graphOfClosure.set(`${key}/${n.id}`, child);
        visit(n.closure, atom, child, { key, node: n });
      }
      if ((n.label ?? "").startsWith("class:")) {
        const entries = JSON.parse((n.label as string).slice("class:".length)) as [
          string,
          (string | null)?,
          boolean?,
        ][];
        const members: Member[] = [];
        let at = 0;
        let parentInput: string | undefined;
        for (const [kind, name, isStatic] of entries) {
          if (kind === "extends") {
            parentInput = n.inputs[at++] as string;
            continue;
          }
          if (kind !== "constructor" && kind !== "block" && (name ?? null) === null) at++;
          const fnValue = n.inputs[at++] as string;
          const fnNode = producers.get(fnValue);
          members.push({
            kind,
            name: name ?? null,
            isStatic: isStatic === true,
            ...(fnNode?.closure !== undefined ? { fn: `${key}/${fnNode.id}` } : {}),
          });
        }
        classes.set(`${key}/${n.id}`, {
          key: `${key}/${n.id}`,
          node: n,
          graph: key,
          members,
          ...(parentInput !== undefined ? { parent: parentInput } : {}),
          name: n.name ?? "class",
        });
      }
    }
  };
  closure.atoms.forEach((a, i) => {
    visit(a.graph, a, `a${i}`);
    // A module stored as its statements (#1958): each part's graph.
    for (const [j, p] of (a.parts ?? []).entries()) visit(p.graph, a, `a${i}.p${j}`);
  });
  const info = new Map(graphs.map((g) => [g.key, g]));
  const constructorOf = new Map<string, string>(); // a constructor's graph key → its class
  for (const c of classes.values())
    for (const m of c.members)
      if (m.kind === "constructor" && m.fn !== undefined) constructorOf.set(m.fn, c.key);

  // --- names read, and the candidates ------------------------------------------------------------
  // A candidate is left out with its body, so names read only in candidates' bodies do not count:
  // start from every method and accessor, and keep any whose name code outside them reads, until
  // nothing changes.
  const memberFns = new Map<string, string>(); // member closure's graph key → its name
  for (const c of classes.values())
    for (const m of c.members)
      if (
        (m.kind === "method" || m.kind === "get" || m.kind === "set") &&
        m.name !== null &&
        m.fn !== undefined &&
        !PROTOCOL.has(m.name)
      )
        memberFns.set(m.fn, m.name);
  const candidates = new Set<string>(memberFns.values());
  /** Whether a graph is (inside) the body of a member that is still a candidate. */
  const inCandidate = (key: string): boolean => {
    for (const [fn, name] of memberFns)
      if (candidates.has(name) && (key === fn || key.startsWith(`${fn}/`))) return true;
    return false;
  };
  let reflective: string | undefined;
  for (let again = true; again; ) {
    again = false;
    const namesRead = new Set<string>();
    for (const g of graphs) {
      if (inCandidate(g.key)) continue;
      for (const n of g.graph.nodes)
        if (isPropRead(n.label)) namesRead.add(propName(n.label as string));
    }
    for (const name of [...candidates])
      if (namesRead.has(name)) {
        candidates.delete(name);
        again = true;
      }
  }
  for (const g of graphs) {
    if (inCandidate(g.key)) continue;
    for (const n of g.graph.nodes) {
      if (isPropRead(n.label) && CODE_GLOBALS.has(propName(n.label as string)))
        reflective ??= `the program reads .${propName(n.label as string)}`;
      if (n.kind === "diamond-source" && CODE_GLOBALS.has(n.diamond?.symbol ?? ""))
        reflective ??= `the program reads ${n.diamond?.symbol}`;
    }
  }
  const none: MemberSlice = { closure, dropped: [], kept: [] };
  if (candidates.size === 0) return none;
  if (reflective !== undefined) return { ...none, refused: reflective };

  // --- the points-to analysis -------------------------------------------------------------------
  const vals = new Map<string, Val>(); // "<graphKey>#<value>" → abstract value
  // The analysis counts what it looks at, and gives up (keeping every member) past a fixed amount:
  // a closure where nearly everything may reach nearly everything costs much and would keep its
  // classes whole anyway. A count, not a clock, so the answer does not depend on the machine.
  let work = 0;
  const spend = (n: number): void => {
    work += n;
    if (work > WORK_BUDGET) throw OVER_BUDGET;
  };
  // Each site's fields ("*" a field under any string key, "#" under a number key).
  const fields = new Map<string, Map<string, Val>>();
  let changed = true;
  const add = (map: Map<string, Val>, k: string, v: Iterable<string>): void => {
    let s = map.get(k);
    if (s === undefined) {
      s = new Set();
      map.set(k, s);
    }
    for (const t of v)
      if (!s.has(t)) {
        s.add(t);
        changed = true;
      }
  };
  const addField = (site: string, f: string, v: Iterable<string>): void => {
    let m = fields.get(site);
    if (m === undefined) {
      m = new Map();
      fields.set(site, m);
    }
    add(m, f, v);
  };
  const val = (g: string, v: string): Val => vals.get(`${g}#${v}`) ?? new Set();
  const setVal = (g: string, v: string, x: Iterable<string>) => add(vals, `${g}#${v}`, x);
  const T = ["T"];
  const sitesOf = (v: Val): string[] =>
    [...v].filter((t) => t.startsWith("O:")).map((t) => t.slice(2));

  // Site kinds, for the built-in members they have.
  const siteKind = new Map<string, "obj" | "arr" | "fn" | "cls" | "inst" | "mod">();
  const instanceOf = new Map<string, string>(); // instance site → class site
  // Functions: a closure node's graph, or a function atom's.
  const fnGraph = new Map<string, { graph: string; captures: number }>();
  for (const g of graphs)
    for (const n of g.graph.nodes)
      if (n.closure !== undefined) {
        fnGraph.set(`${g.key}/${n.id}`, { graph: `${g.key}/${n.id}`, captures: n.inputs.length });
        siteKind.set(`${g.key}/${n.id}`, "fn");
      }
  closure.atoms.forEach((a, i) => {
    if (a.module === undefined) {
      fnGraph.set(`A:${a.name}`, { graph: `a${i}`, captures: 0 });
      siteKind.set(`A:${a.name}`, "fn");
    }
    for (const [j, p] of (a.parts ?? []).entries())
      if (p.kind === "function") {
        fnGraph.set(`PF:a${i}.p${j}`, { graph: `a${i}.p${j}`, captures: 0 });
        siteKind.set(`PF:a${i}.p${j}`, "fn");
      }
  });
  for (const c of classes.keys()) siteKind.set(c, "cls");
  const atomIndex = new Map(closure.atoms.map((a, i) => [a.name, i]));

  /** How many parameters of its own a function has, after its captures. */
  const ownCount = new Map<string, number>();
  const ownParams = (fn: string): number => {
    const had = ownCount.get(fn);
    if (had !== undefined) return had;
    const f = fnGraph.get(fn);
    const g = f === undefined ? undefined : info.get(f.graph);
    const n =
      g?.graph.nodes.filter(
        (x) => x.kind === "param-source" && paramIndex(x.label) >= (f?.captures ?? 0),
      ).length ?? 0;
    ownCount.set(fn, n);
    return n;
  };
  // Per function: its own parameters, receiver and results.
  const params = new Map<string, Val[]>(); // fn site → own parameters
  const receivers = new Map<string, Val>(); // fn site → `this`
  const returns = (fn: string): Val => {
    const f = fnGraph.get(fn);
    if (f === undefined) return new Set(T);
    const g = info.get(f.graph);
    if (g === undefined) return new Set(T);
    const out = new Set<string>();
    for (const o of g.graph.obs) for (const t of val(f.graph, o as string)) out.add(t);
    return out;
  };
  const bindArgs = (fn: string, args: Val[], self: Val | undefined) => {
    for (const a of args) spend(a.size);
    let ps = params.get(fn);
    if (ps === undefined) {
      ps = [];
      params.set(fn, ps);
    }
    const f = fnGraph.get(fn);
    const own = f === undefined ? 0 : ownParams(fn);
    for (const [k, a] of args.entries()) {
      // Arguments past the last parameter: a rest parameter's (or `arguments`', which is unknown).
      const i = own > 0 ? Math.min(k, own - 1) : k;
      while (ps.length <= i) ps.push(new Set());
      for (const t of a)
        if (!(ps[i] as Val).has(t)) {
          (ps[i] as Val).add(t);
          changed = true;
        }
    }
    if (self !== undefined) add(receivers, fn, self);
  };
  // Functions outside code may call: every argument and receiver unknown, results escapes.
  const outsideCalls = new Set<string>();
  const escaped = new Set<string>();
  const escapes = (v: Val) => {
    for (const s of sitesOf(v))
      if (!escaped.has(s)) {
        escaped.add(s);
        changed = true;
      }
  };

  /** A field of the objects a value may be. */
  const readField = (obj: Val, name: string | undefined): Val => {
    const out = new Set<string>();
    spend(obj.size);
    for (const t of obj) {
      if (t === "P:Symbol") {
        // `Symbol.iterator` and the like: symbols, which name no method.
        out.add("N");
        continue;
      }
      if (t === "T") {
        out.add("T");
        continue;
      }
      if (name !== undefined && REFLECTIVE_MEMBERS.has(name)) {
        // A member that reaches members other than by name (`Object.getOwnPropertyNames`, `__proto__`,
        // ...): unknown, so what it is called with, or the object it is read from, escapes.
        out.add("T");
        if (t.startsWith("O:")) escapes(new Set([t]));
        continue;
      }
      if (t === "P:Reflect") {
        out.add("T");
        continue;
      }
      if (t.startsWith("P:") && GLOBAL_OBJECTS.has(t.slice(2)) && name !== undefined) {
        // `globalThis.Reflect` is `Reflect`.
        out.add(`P:${name}`);
        continue;
      }
      if (t === "P" || t.startsWith("P:")) {
        // A platform value's member: the platform's (as a key it is unknown; as a callee a platform
        // function, which takes nothing outside).
        out.add("P");
        continue;
      }
      if (t === "S*" || t.startsWith("S:") || t === "N") {
        // A primitive's member: the platform's.
        out.add("P");
        if (name === undefined) out.add("T");
        continue;
      }
      const site = t.slice(2);
      if (escaped.has(site)) out.add("T");
      const kind = siteKind.get(site) ?? "obj";
      const own = (f: string) => {
        for (const x of fields.get(site)?.get(f) ?? []) out.add(x);
      };
      if (name === undefined) {
        // Any key: every field, and the built-ins.
        for (const x of fields.get(site)?.values() ?? []) for (const y of x) out.add(y);
        out.add("P");
        out.add("T");
      } else {
        own(name);
        own("*");
        if (/^\d+$/.test(name)) own("#");
        // A class's `prototype` holds its members: taken as the class itself, so what reaches it
        // reaches the class. An instance's `constructor` is its class.
        if (kind === "cls" && name === "prototype") out.add(t);
        const made = instanceOf.get(site);
        if (kind === "inst" && name === "constructor" && made !== undefined) out.add(`O:${made}`);
        const proto =
          kind === "arr"
            ? ARRAY_PROTO
            : kind === "fn" || kind === "cls"
              ? FUNCTION_PROTO
              : OBJECT_PROTO;
        if (proto.includes(name)) out.add("P");
      }
      // A class's static members, an instance's methods through its classes.
      const cls = kind === "cls" ? site : instanceOf.get(site);
      for (let c = cls, depth = 0; c !== undefined && depth < 16; depth++) {
        const info = classes.get(c);
        if (info === undefined) break;
        for (const m of info.members) {
          if (m.fn === undefined || m.kind === "constructor" || m.kind === "block") continue;
          if ((kind === "cls") !== m.isStatic) continue;
          if (name !== undefined && m.name !== name) continue;
          if (m.kind === "get") {
            for (const x of returns(m.fn)) out.add(x);
            add(receivers, m.fn, new Set([t]));
          } else if (m.kind === "method") out.add(`O:${m.fn}`);
        }
        // The parent class, when it is the closure's.
        const parents = info.parent !== undefined ? sitesOf(val(info.graph, info.parent)) : [];
        c = parents.find((p) => classes.has(p));
        if (parents.some((p) => !classes.has(p))) out.add("T");
      }
    }
    return out;
  };
  const writeField = (obj: Val, name: string | undefined, value: Val) => {
    for (const t of obj) {
      if (t === "T" || t === "P" || t.startsWith("P:")) {
        escapes(value);
        continue;
      }
      if (!t.startsWith("O:")) continue;
      const site = t.slice(2);
      addField(site, name ?? "*", value);
      // A setter of that name up the instance's (or class's) chain is called with the value.
      const kind = siteKind.get(site);
      const cls = kind === "cls" ? site : instanceOf.get(site);
      for (let c = cls, depth = 0; c !== undefined && depth < 16; depth++) {
        const info = classes.get(c);
        if (info === undefined) break;
        for (const m of info.members)
          if (m.fn !== undefined && m.kind === "set" && (name === undefined || m.name === name))
            bindArgs(m.fn, [value], new Set([t]));
        const parents = info.parent !== undefined ? sitesOf(val(info.graph, info.parent)) : [];
        c = parents.find((p) => classes.has(p));
      }
    }
  };
  /** The key a computed read or write uses, as a field name: undefined when it may be any string. */
  const keyNames = (key: Val): { names: string[]; any: boolean } => {
    const names: string[] = [];
    let any = false;
    for (const t of key) {
      if (t.startsWith("S:")) names.push(t.slice(2));
      else if (t === "N") names.push("#");
      else any = true;
    }
    return { names, any };
  };

  /** A call: its callee's values, arguments and receiver. */
  const call = (
    g: string,
    callee: Val,
    args: Val[],
    self: Val | undefined,
    isNew: boolean,
    instanceSite: string,
  ): Val => {
    const out = new Set<string>();
    const platformResult = () => {
      // What it was given may come back, and any function it was given may be called back.
      const given = [...args, ...(self !== undefined ? [self] : [])];
      out.add("T");
      let anything: Val | undefined;
      for (const a of given) {
        for (const x of a) out.add(x);
        for (const s of sitesOf(a)) {
          for (const x of readField(new Set([`O:${s}`]), undefined))
            if (x !== "T" && x !== "P") out.add(x);
          if (fnGraph.has(s)) {
            anything ??= new Set(["T", ...given.flatMap((v) => [...v])]);
            bindArgs(
              s,
              Array.from({ length: 8 }, () => anything as Val),
              new Set(T),
            );
            for (const x of returns(s)) out.add(x);
          }
        }
      }
    };
    for (const t of callee) {
      if (t === "P:__yakccTry") {
        // The lowering's `try`: it calls its body, and its handler with what was thrown (unknown),
        // and gives back what they return.
        out.add("T");
        for (const a of args)
          for (const s of sitesOf(a))
            if (fnGraph.has(s)) {
              bindArgs(s, [new Set(T)], new Set(T));
              for (const x of returns(s)) out.add(x);
            }
        continue;
      }
      if (t === "T" || t === "P:Proxy") {
        // Unknown code, or a proxy, whose handler is called with its target and any key.
        for (const a of args) escapes(a);
        if (self !== undefined) escapes(self);
        out.add("T");
        continue;
      }
      if (!t.startsWith("O:")) {
        // A platform function or member (a primitive's member included).
        platformResult();
        continue;
      }
      const site = t.slice(2);
      if (classes.has(site)) {
        if (!isNew) {
          out.add("T");
          continue;
        }
        const inst = instanceSite;
        siteKind.set(inst, "inst");
        if (instanceOf.get(inst) === undefined) {
          instanceOf.set(inst, site);
          changed = true;
        }
        out.add(`O:${inst}`);
        // The constructor (the nearest one up the chain), its fields' initializers, with the instance.
        for (let c: string | undefined = site, depth = 0; c !== undefined && depth < 16; depth++) {
          const info = classes.get(c);
          if (info === undefined) break;
          for (const m of info.members)
            if (
              m.fn !== undefined &&
              !m.isStatic &&
              (m.kind === "constructor" || m.kind === "field")
            )
              bindArgs(m.fn, m.kind === "constructor" ? args : [], new Set([`O:${inst}`]));
          const parents: string[] =
            info.parent !== undefined ? sitesOf(val(info.graph, info.parent)) : [];
          c = parents.find((p) => classes.has(p));
          if (parents.some((p) => !classes.has(p))) platformResult();
        }
        continue;
      }
      if (fnGraph.has(site)) {
        bindArgs(site, args, isNew ? new Set([`O:${instanceSite}`]) : self);
        for (const x of returns(site)) out.add(x);
        if (isNew) {
          siteKind.set(instanceSite, "obj");
          out.add(`O:${instanceSite}`);
        }
        continue;
      }
      platformResult();
    }
    return out;
  };

  // Module objects: `module`, `exports` and `require` of each module atom.
  closure.atoms.forEach((a, i) => {
    if (a.module === undefined) return;
    siteKind.set(`MOD:${i}`, "mod");
    siteKind.set(`EXP:${i}`, "obj");
    addField(`MOD:${i}`, "exports", [`O:EXP:${i}`]);
  });
  const moduleIndexByName = new Map(closure.atoms.map((a, i) => [a.name, i]));
  const exportsOf = (moduleName: string): Val => {
    const i = moduleIndexByName.get(moduleName);
    return i === undefined ? new Set(T) : readField(new Set([`O:MOD:${i}`]), "exports");
  };
  /** A name a part of a module stored as its statements binds: a function part, or a statement's. */
  const partBinding = (i: number, name: string): Val | undefined => {
    const a = closure.atoms[i];
    for (const [j, p] of (a?.parts ?? []).entries()) {
      if (!p.declares.includes(name)) continue;
      if (p.kind === "function") return new Set([`O:PF:a${i}.p${j}`]);
      const key = `a${i}.p${j}`;
      const obs = info.get(key)?.producers.get(p.graph.obs[0] as string);
      const names = (obs?.label ?? "").startsWith("declares:")
        ? (JSON.parse((obs?.label as string).slice("declares:".length)) as string[])
        : [];
      const at = names.indexOf(name);
      return at >= 0 && obs !== undefined ? val(key, obs.inputs[at] as string) : new Set(T);
    }
    return undefined;
  };
  const declared = (moduleName: string, name: string): Val => {
    const i = moduleIndexByName.get(moduleName);
    const a = i === undefined ? undefined : closure.atoms[i];
    if (a === undefined) return new Set(T);
    if (a.parts !== undefined) {
      const out = new Set<string>(bindingWrites.get(name) ?? []);
      for (const x of partBinding(i as number, name) ?? T) out.add(x);
      return out;
    }
    const g = info.get(`a${i}`);
    const obs = g?.producers.get(a.graph.obs[0] as string);
    const names = (obs?.label ?? "").startsWith("declares:")
      ? (JSON.parse((obs?.label as string).slice("declares:".length)) as string[])
      : [];
    const at = names.indexOf(name);
    const out = new Set<string>(bindingWrites.get(name) ?? []);
    if (at >= 0 && obs !== undefined)
      for (const x of val(`a${i}`, obs.inputs[at] as string)) out.add(x);
    else out.add("T");
    return out;
  };
  const bindingWrites = new Map<string, Val>();
  const readModule = (read: unknown): Val => {
    const r = read as Record<string, Record<string, string> | undefined>;
    if (r.exports !== undefined) {
      const e = exportsOf(r.exports.module as string);
      return r.exports.name !== undefined ? readField(e, r.exports.name) : e;
    }
    if (r.binding !== undefined)
      return declared(r.binding.module as string, r.binding.name as string);
    return new Set(T);
  };

  /** A free name's value in an atom. */
  /**
   * `new.target` read in a graph: the function it belongs to is the nearest enclosing one that is
   * not an arrow, which the graph does not say, so every enclosing function counts: a constructor's
   * class and the classes that extend it, a function itself, or `undefined`.
   */
  const newTarget = (key: string): Val => {
    const out = new Set<string>(["N"]);
    const extendsClass = (c: string, base: string): boolean => {
      for (let k: string | undefined = c, depth = 0; k !== undefined && depth < 16; depth++) {
        if (k === base) return true;
        const ci = classes.get(k);
        if (ci?.parent === undefined) return false;
        k = sitesOf(val(ci.graph, ci.parent)).find((p) => classes.has(p));
      }
      return false;
    };
    for (let k: string | undefined = key; k !== undefined; k = info.get(k)?.parent?.key) {
      const base = constructorOf.get(k);
      if (base !== undefined)
        for (const c of classes.keys()) if (extendsClass(c, base)) out.add(`O:${c}`);
      if (fnGraph.has(k)) out.add(`O:${k}`);
      for (const [site, f] of fnGraph) if (f.graph === k && site !== k) out.add(`O:${site}`);
    }
    return out;
  };
  const freeName = (gi: GraphInfo, n: DucNode): Val => {
    const d = n.diamond;
    if (d === undefined) return new Set(T);
    if (d.symbol === "new.target") return newTarget(gi.key);
    // `arguments`: every argument the function is called with (and unknown, as a whole).
    if (d.symbol === "arguments") {
      const out = new Set<string>(T);
      for (const [site, f] of fnGraph)
        if (f.graph === gi.key)
          for (const p of params.get(site) ?? []) for (const x of p) out.add(x);
      return out;
    }
    if (d.reason === "platform-primitive") return new Set([`P:${d.symbol}`]);
    const a = gi.atom;
    const i = atomIndex.get(a.name) as number;
    if (a.module !== undefined) {
      if (d.symbol === "module") return new Set([`O:MOD:${i}`]);
      if (d.symbol === "exports") return readField(new Set([`O:MOD:${i}`]), "exports");
      if (d.symbol === "require") return new Set([`O:REQ:${i}`]);
      const imp = a.module.imports?.find((x) => x.local === d.symbol);
      if (imp !== undefined) return readModule(imp.read);
      if (a.parts !== undefined) {
        const own = partBinding(i, d.symbol);
        if (own !== undefined) {
          const out = new Set<string>(bindingWrites.get(d.symbol) ?? []);
          for (const x of own) out.add(x);
          return out;
        }
      }
    }
    const out = new Set<string>(bindingWrites.get(d.symbol) ?? []);
    // A name the closure says where to read (a module's binding or exports, #1832).
    const via = a.reads?.[d.symbol];
    if (via !== undefined) {
      for (const x of readModule(via)) out.add(x);
      return out;
    }
    if (a.binding !== undefined) {
      const home = closure.atoms[moduleIndexByName.get(a.binding.module) ?? -1];
      const imp = home?.module?.imports?.find((x) => x.local === d.symbol);
      for (const x of imp !== undefined
        ? readModule(imp.read)
        : declared(a.binding.module, d.symbol))
        out.add(x);
      return out;
    }
    const other = closure.atoms.find((x) => x.name === d.symbol && x.module === undefined);
    if (other !== undefined) {
      out.add(`O:A:${other.name}`);
      return out;
    }
    // A top-level declaration of the closure's (an atom of statements declaring it, which the
    // emitted file binds where every function reads it).
    const decl = closure.atoms.find(
      (x) =>
        x.module === undefined &&
        x.binding === undefined &&
        (declaredNamesOf(x.graph) ?? []).includes(d.symbol),
    );
    if (decl !== undefined) {
      for (const x of declared(decl.name, d.symbol)) out.add(x);
      return out;
    }
    // Not resolved: unknown, and any module binding of that name may be what it reads, so each
    // escapes (its class, if it is one, is kept whole).
    out.add("T");
    for (const m of closure.atoms)
      if (
        m.parts?.some((p) => p.declares.includes(d.symbol)) ??
        (declaredNamesOf(m.graph) ?? []).includes(d.symbol)
      )
        escapes(declared(m.name, d.symbol));
    return out;
  };

  // The roots: what outside code calls, and what it gets back.
  const rootAtoms = closure.atoms.flatMap((a, i) =>
    closure.exports.includes(a.name) ? [{ a, i }] : [],
  );

  const chainOf = (c: string): string[] => {
    const out: string[] = [];
    for (let x: string | undefined = c, d = 0; x !== undefined && d < 16; d++) {
      out.push(x);
      const info = classes.get(x);
      const parents = info?.parent !== undefined ? sitesOf(val(info.graph, info.parent)) : [];
      x = parents.find((p) => classes.has(p));
    }
    return out;
  };
  // A class with a candidate member is kept whole once it, or an instance of it or of a class that
  // extends it, escapes, or once it extends a class not in the closure. Both only grow, so when every
  // such class is kept the analysis can stop: nothing will be left out.
  const holders = [...classes.values()].filter((c) =>
    c.members.some(
      (m) =>
        (m.kind === "method" || m.kind === "get" || m.kind === "set") &&
        m.name !== null &&
        candidates.has(m.name),
    ),
  );
  const allKept = (): boolean => {
    const reached = new Set<string>();
    for (const site of escaped) {
      const c = classes.has(site) ? site : instanceOf.get(site);
      if (c !== undefined) for (const x of chainOf(c)) reached.add(x);
    }
    return holders.every(
      (c) =>
        reached.has(c.key) ||
        (c.parent !== undefined &&
          [...val(c.graph, c.parent)].some((t) => !t.startsWith("O:") || !classes.has(t.slice(2)))),
    );
  };
  let stoppedKept = false;
  /** A graph whose `class-self` names no class of the closure: the slice is refused. */
  let selfUnknown: string | undefined;
  for (let round = 0; changed && round < 200; round++) {
    if (round > 0 && allKept()) {
      stoppedKept = true;
      break;
    }
    changed = false;
    for (const { a } of rootAtoms) if (a.module === undefined) outsideCalls.add(`A:${a.name}`);
    for (const s of escaped) if (fnGraph.has(s)) outsideCalls.add(s);
    for (const fn of outsideCalls) {
      const f = fnGraph.get(fn);
      const g = f === undefined ? undefined : info.get(f.graph);
      const own = g?.graph.nodes.filter(
        (n) => n.kind === "param-source" && paramIndex(n.label) >= (f?.captures ?? 0),
      );
      bindArgs(
        fn,
        (own ?? []).map(() => new Set(T)),
        new Set(T),
      );
      escapes(returns(fn));
    }
    // What the program exports is what code outside calls: a root read from its module is the
    // module's binding, and a name a module stored as its statements declares is that statement's.
    for (const e of closure.exports) {
      for (const a of closure.atoms) {
        if (a.name === e && a.binding !== undefined)
          escapes(declared(a.binding.module, a.binding.name));
        if (
          a.module !== undefined &&
          (a.parts?.some((p) => p.declares.includes(e)) ??
            (declaredNamesOf(a.graph) ?? []).includes(e))
        )
          escapes(declared(a.name, e));
      }
    }
    for (const { a, i } of rootAtoms)
      if (a.module !== undefined) {
        escapes(exportsOf(a.name));
        for (const o of a.graph.obs) {
          const p = info.get(`a${i}`)?.producers.get(o as string);
          for (const x of p?.inputs ?? []) escapes(val(`a${i}`, x as string));
        }
      }
    // Everything an escaped object holds escapes with it.
    for (const s of [...escaped]) {
      escapes(readField(new Set([`O:${s}`]), undefined));
      if (fnGraph.has(s)) escapes(returns(s));
    }

    for (const gi of graphs) {
      const g = gi.key;
      const fnSite = gi.parent !== undefined ? `${gi.parent.key}/${gi.parent.node.id}` : undefined;
      const self =
        fnSite ??
        (gi.atom.module === undefined && g === `a${atomIndex.get(gi.atom.name)}`
          ? `A:${gi.atom.name}`
          : fnGraph.has(`PF:${g}`)
            ? `PF:${g}`
            : undefined);
      for (const n of gi.graph.nodes) {
        const out = n.outputs[0] as string | undefined;
        const ins = fed(n).map((v) => val(g, v as string));
        const label = n.label;
        if (n.kind === "literal-source") {
          if (out !== undefined) setVal(g, out, literalVal(label));
          continue;
        }
        if (n.kind === "param-source") {
          if (out === undefined) continue;
          const index = paramIndex(label);
          const parent = gi.parent;
          if (parent !== undefined && index < parent.node.inputs.length)
            setVal(g, out, val(parent.key, parent.node.inputs[index] as string));
          else if (self !== undefined) {
            const f = fnGraph.get(self);
            const j = index - (f?.captures ?? 0);
            setVal(g, out, params.get(self)?.[j] ?? new Set());
          } else setVal(g, out, T);
          continue;
        }
        if (n.kind === "diamond-source") {
          if (out !== undefined) setVal(g, out, freeName(gi, n));
          continue;
        }
        if (n.kind === "sel") {
          if (out !== undefined) for (const x of ins.slice(1)) setVal(g, out, x);
          continue;
        }
        if (n.kind === "loop" && n.loop !== undefined) {
          const L = n.loop;
          for (const [i, c] of L.carry.entries()) {
            setVal(g, c as string, val(g, n.inputs[i] as string));
            setVal(g, c as string, val(g, L.next[i] as string));
            if (n.outputs[i] !== undefined) setVal(g, n.outputs[i] as string, val(g, c as string));
          }
          const base = L.carry.length + (L.iterate !== undefined ? 1 : 0);
          for (const [j, v] of L.invariant.entries())
            setVal(g, v as string, val(g, n.inputs[base + j] as string));
          if (L.iterate !== undefined) {
            const iterable = val(g, n.inputs[L.carry.length] as string);
            if (L.iterate.of === "keys") setVal(g, L.iterate.element as string, ["S*"]);
            else {
              setVal(g, L.iterate.element as string, T);
              setVal(g, L.iterate.element as string, readField(iterable, undefined));
            }
          }
          continue;
        }
        if (n.kind !== "op" || out === undefined) continue;
        // An op.
        if (n.closure !== undefined) {
          setVal(g, out, [`O:${g}/${n.id}`]);
          continue;
        }
        if ((label ?? "").startsWith("class:")) {
          setVal(g, out, [`O:${g}/${n.id}`]);
          // A static member's receiver is the class.
          for (const m of classes.get(`${g}/${n.id}`)?.members ?? [])
            if (m.fn !== undefined && (m.isStatic || m.kind === "block"))
              add(receivers, m.fn, [`O:${g}/${n.id}`]);
          continue;
        }
        // A named function's own name, inside it: the function (#1825).
        if (label === "function-self") {
          const own = [...fnGraph].filter(([, f]) => f.graph === g).map(([site]) => `O:${site}`);
          setVal(g, out, own.length > 0 ? own : T);
          continue;
        }
        // A class's own name, inside its body: the class whose member this graph is, or is in.
        if (label === "class-self") {
          let cls: string | undefined;
          for (let k: string | undefined = g; k !== undefined && cls === undefined; ) {
            for (const c of classes.values()) if (c.members.some((m) => m.fn === k)) cls = c.key;
            k = info.get(k)?.parent?.key;
          }
          if (cls === undefined) selfUnknown ??= g;
          setVal(g, out, cls !== undefined ? [`O:${cls}`] : T);
          continue;
        }
        if (label === "this") {
          if (self !== undefined) setVal(g, out, receivers.get(self) ?? new Set());
          else setVal(g, out, T);
          continue;
        }
        if (label === "binding") {
          setVal(g, out, ins[0] ?? T);
          continue;
        }
        if (label === "binding=") {
          const target = gi.producers.get(n.inputs[0] as string);
          if (target?.diamond !== undefined) add(bindingWrites, target.diamond.symbol, ins[1] ?? T);
          continue;
        }
        if (label === ",") {
          setVal(g, out, ins[ins.length - 1] ?? T);
          continue;
        }
        if (label === "throw") {
          for (const x of ins) escapes(x);
          continue;
        }
        if (label === "ArrayLiteral" || (label ?? "").startsWith("array-with-holes:")) {
          const site = `${g}/${n.id}`;
          siteKind.set(site, "arr");
          setVal(g, out, [`O:${site}`]);
          for (const x of ins) addField(site, "#", x);
          continue;
        }
        if (label === "...") {
          // A spread element: the values it spreads.
          // (And the value itself: a rest parameter holds its arguments here, not an array of them.)
          setVal(g, out, readField(ins[0] ?? new Set(T), undefined));
          setVal(g, out, ins[0] ?? new Set(T));
          continue;
        }
        if ((label ?? "").startsWith("object:")) {
          const site = `${g}/${n.id}`;
          if (!siteKind.has(site)) siteKind.set(site, "obj");
          setVal(g, out, [`O:${site}`]);
          let entries: unknown[] = [];
          try {
            entries = JSON.parse((label as string).slice("object:".length)) as unknown[];
          } catch {
            entries = [];
          }
          for (const [i, e] of entries.entries()) {
            const v = ins[i] ?? new Set(T);
            if (typeof e === "string") addField(site, e, v);
            else if (e === null) {
              addField(site, "*", readField(v, undefined));
            } else if (typeof e === "object" && e !== null) {
              const [kind, key] = Object.entries(e as Record<string, unknown>)[0] ?? [];
              if (kind === "get") {
                for (const s of sitesOf(v)) {
                  add(receivers, s, [`O:${site}`]);
                  addField(site, typeof key === "string" ? key : "*", returns(s));
                }
              } else {
                if (kind === "method" || kind === "set")
                  for (const s of sitesOf(v)) add(receivers, s, [`O:${site}`]);
                addField(site, typeof key === "string" ? key : "*", v);
              }
            }
          }
          continue;
        }
        if (isPropRead(label)) {
          const name = propName(label as string);
          if ((label as string).startsWith("super.")) {
            // The parent's member, with this function's receiver: read it through the instance.
            setVal(g, out, readField(ins[0] ?? new Set(T), name));
            continue;
          }
          setVal(g, out, readField(ins[0] ?? new Set(T), name));
          continue;
        }
        if (isPropWrite(label)) {
          writeField(ins[0] ?? new Set(T), (label as string).slice(1, -1), ins[1] ?? new Set(T));
          continue;
        }
        if (isComputedRead(label)) {
          const { names, any } = keyNames(ins[1] ?? new Set(T));
          const obj = ins[0] ?? new Set(T);
          if (any) setVal(g, out, readField(obj, undefined));
          for (const k of names) setVal(g, out, readField(obj, k));
          continue;
        }
        if (label === "[]=") {
          const { names, any } = keyNames(ins[1] ?? new Set(T));
          if (any) writeField(ins[0] ?? new Set(T), undefined, ins[2] ?? new Set(T));
          for (const k of names) writeField(ins[0] ?? new Set(T), k, ins[2] ?? new Set(T));
          continue;
        }
        if (isCall(n)) {
          const [callee, ...args] = ins;
          const calleeNode = gi.producers.get(fed(n)[0] as string);
          // `require("<literal>")` in a module: the module its record names.
          if (callee !== undefined && [...callee].some((t) => t.startsWith("O:REQ:"))) {
            const i = Number(
              [...callee].find((t) => t.startsWith("O:REQ:"))?.slice("O:REQ:".length),
            );
            // (An argument not computed yet is no answer: the next round has it.)
            for (const t of args[0] ?? []) {
              const target = t.startsWith("S:")
                ? closure.atoms[i]?.module?.requires[t.slice(2)]
                : undefined;
              setVal(g, out, target !== undefined ? exportsOf(target) : T);
            }
            continue;
          }
          // A method call's receiver: the object its callee was read from.
          const self =
            calleeNode !== undefined &&
            (isPropRead(calleeNode.label) || isComputedRead(calleeNode.label))
              ? val(g, fed(calleeNode)[0] as string)
              : undefined;
          setVal(
            g,
            out,
            call(
              g,
              callee ?? new Set(T),
              args,
              self,
              label === "NewExpression",
              `NEW:${g}/${n.id}`,
            ),
          );
          continue;
        }
        if (label === "js.typeof") {
          setVal(g, out, ["S*"]);
          continue;
        }
        // An operator: a primitive, a string unless it is shown to be a number.
        if (/^(js|f64|i32|i64|u32|bool|num|bigint|math)\./.test(label ?? "")) {
          const strings = ins.some((x) => [...x].some((t) => t !== "N"));
          setVal(
            g,
            out,
            label === "js.add" && strings ? ["S*", "N"] : label === "js.add" ? ["N"] : ["N"],
          );
          continue;
        }
        if ((label ?? "").startsWith("str.") || (label ?? "").startsWith("template:")) {
          setVal(g, out, ["S*", "N"]);
          continue;
        }
        // Anything else: unknown, and what it was given may come back.
        setVal(g, out, T);
        for (const x of ins) setVal(g, out, x);
      }
    }
  }
  if (changed && !stoppedKept) return { ...none, refused: "the analysis did not settle" };
  if (selfUnknown !== undefined)
    return {
      ...none,
      refused: `a class's own name in ${selfUnknown} names no class of the closure`,
    };

  // --- the checks ---------------------------------------------------------------------------------
  // (2) A computed read whose key may be a candidate name, an unknown string or an object.
  const live = new Set(candidates);
  for (const gi of graphs) {
    if (inCandidate(gi.key)) continue;
    for (const n of gi.graph.nodes) {
      const computed = isComputedRead(n.label) || n.label === "js.in" || n.label === "in";
      if (!computed) continue;
      const keyInput = n.label === "js.in" || n.label === "in" ? fed(n)[0] : fed(n)[1];
      const key = val(gi.key, keyInput as string);
      // A key the analysis saw no value for: where the read runs, it is not known what it is.
      if (key.size === 0)
        return {
          ...none,
          refused: `a computed read in ${gi.atom.name} may read any member (its key is not known)`,
        };
      for (const t of key) {
        if (t.startsWith("S:")) {
          live.delete(t.slice(2));
          continue;
        }
        if (t === "N") continue;
        return {
          ...none,
          refused: `a computed read in ${gi.atom.name} may read any member (its key may be ${t === "S*" ? "any string" : t === "T" ? "unknown" : "an object"})`,
        };
      }
    }
  }
  if (live.size === 0) return none;

  // (4) Classes whose class, prototype or instances escapes, or that extend something not here.
  const dropped: { className: string; members: string[] }[] = [];
  const kept: { className: string; why: string }[] = [];
  const replacements = new Map<string, Map<string, DucNode>>(); // graph key → node id → new node
  const removals = new Map<string, Set<string>>(); // graph key → closure node ids left out
  for (const c of classes.values()) {
    const drop = c.members.filter(
      (m) =>
        (m.kind === "method" || m.kind === "get" || m.kind === "set") &&
        m.name !== null &&
        live.has(m.name),
    );
    if (drop.length === 0) continue;
    const parentVal = c.parent !== undefined ? val(c.graph, c.parent) : undefined;
    if (
      parentVal !== undefined &&
      [...parentVal].some((t) => !t.startsWith("O:") || !classes.has(t.slice(2)))
    ) {
      kept.push({ className: c.name, why: "it extends a class not in the closure" });
      continue;
    }
    const related = (site: string): boolean =>
      site === c.key ||
      (instanceOf.has(site) && chainOf(instanceOf.get(site) as string).includes(c.key)) ||
      (classes.has(site) && chainOf(site).includes(c.key));
    const out = [...escaped].find(related);
    if (out !== undefined) {
      kept.push({
        className: c.name,
        why: `${out === c.key ? "the class" : "an instance of it"} may reach code outside the closure`,
      });
      continue;
    }
    // Left out: the label's entries and the member closures' inputs.
    const entries = JSON.parse((c.node.label as string).slice("class:".length)) as unknown[][];
    const keepEntries: unknown[][] = [];
    const keepInputs: string[] = [];
    let at = 0;
    const gone = new Set<string>();
    for (const e of entries) {
      const [kind, name] = e as [string, string | null | undefined];
      const takes =
        kind === "extends"
          ? 1
          : kind !== "constructor" && kind !== "block" && (name ?? null) === null
            ? 2
            : 1;
      const inputs = c.node.inputs.slice(at, at + takes) as string[];
      at += takes;
      const leave =
        (kind === "method" || kind === "get" || kind === "set") &&
        typeof name === "string" &&
        live.has(name);
      if (leave) {
        const fnNode = info.get(c.graph)?.producers.get(inputs[inputs.length - 1] as string);
        if (fnNode !== undefined) gone.add(fnNode.id);
        continue;
      }
      keepEntries.push(e);
      keepInputs.push(...inputs);
    }
    if (c.node.order === 1) keepInputs.push(c.node.inputs[c.node.inputs.length - 1] as string);
    let reps = replacements.get(c.graph);
    if (reps === undefined) {
      reps = new Map();
      replacements.set(c.graph, reps);
    }
    reps.set(c.node.id, {
      ...c.node,
      label: `class:${JSON.stringify(keepEntries)}`,
      inputs: keepInputs as unknown as DucNode["inputs"],
    } as DucNode);
    let rm = removals.get(c.graph);
    if (rm === undefined) {
      rm = new Set();
      removals.set(c.graph, rm);
    }
    for (const id of gone) rm.add(id);
    dropped.push({
      className: c.name,
      members: drop.map((m) => `${m.kind === "method" ? "" : `${m.kind} `}${m.name}`),
    });
  }
  if (dropped.length === 0) return { ...none, kept };

  // --- the sliced closure -------------------------------------------------------------------------
  const rewrite = (graph: DucGraph, key: string): DucGraph => {
    const reps = replacements.get(key);
    const rm = removals.get(key);
    let nodes = graph.nodes
      .filter((n) => !(rm?.has(n.id) ?? false))
      .map((n) => {
        const r = reps?.get(n.id);
        const base = r ?? n;
        return base.closure !== undefined
          ? ({ ...base, closure: rewrite(base.closure, `${key}/${n.id}`) } as DucNode)
          : base;
      });
    if (rm !== undefined && rm.size > 0) {
      // Sources nothing uses any more.
      for (let again = true; again; ) {
        again = false;
        const used = new Set<string>([
          ...(graph.obs as readonly string[]),
          ...nodes.flatMap((n) => n.inputs as readonly string[]),
          ...nodes.flatMap((n) =>
            n.loop !== undefined
              ? ([
                  ...n.loop.carry,
                  ...n.loop.invariant,
                  ...n.loop.next,
                  ...(n.loop.cond !== undefined ? [n.loop.cond] : []),
                ] as string[])
              : [],
          ),
          ...(graph.branches ?? []).map((b) => b.cond as unknown as string),
        ]);
        const next = nodes.filter(
          (n) =>
            !(
              (n.kind === "literal-source" ||
                (n.kind === "op" && n.closure !== undefined && n.inputs.length === 0)) &&
              n.outputs.length > 0 &&
              n.outputs.every((o) => !used.has(o as string))
            ),
        );
        if (next.length !== nodes.length) {
          nodes = next;
          again = true;
        }
      }
      const values = new Set<string>(nodes.flatMap((n) => n.outputs as readonly string[]));
      return { ...graph, nodes, values: graph.values.filter((v) => values.has(v as string)) };
    }
    return { ...graph, nodes };
  };
  const touched = (key: string) =>
    [...replacements.keys()].some((k) => k === key || k.startsWith(`${key}/`));
  const atoms = closure.atoms.map((a, i) => {
    const parts = a.parts?.map((p, j) =>
      touched(`a${i}.p${j}`)
        ? { ...p, graph: sameFormatAs(rewrite(p.graph, `a${i}.p${j}`), p.graph) }
        : p,
    );
    const graph = touched(`a${i}`) ? sameFormatAs(rewrite(a.graph, `a${i}`), a.graph) : a.graph;
    return graph === a.graph && (parts === undefined || parts.every((p, j) => p === a.parts?.[j]))
      ? a
      : { ...a, graph, ...(parts !== undefined ? { parts } : {}) };
  });
  return { closure: { ...closure, atoms }, dropped, kept };
}
