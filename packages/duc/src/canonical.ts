import { blake3 } from "@noble/hashes/blake3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
// SPDX-License-Identifier: Apache-2.0
/**
 * Canonical forms for DUC graphs (P1, #1275).
 *
 * A graph's identity must not depend on the order the lifter happened to visit the
 * source. The lifter numbers nodes, values, branches and loops with counters, so the raw numbering
 * reflects traversal order. `canonicalizeGraph` renumbers a graph by structure: each node gets a
 * signature from its kind, label, diamond label, the signatures of its inputs and the signatures of
 * the regions it lies in. Nodes are then numbered in signature order. Branches are numbered by the
 * signature of their condition and location. A loop is numbered by the position of its node. Origin
 * text is an annotation, not structure (D6), so it does not enter a signature. It is carried along,
 * and it breaks ties so the annotated output is deterministic.
 *
 * `graphIdentity` hashes the structure alone. Renaming a local or changing a comment changes
 * annotations only, so the identity does not change.
 */
import { ecmaScriptLabel } from "./ops.js";
import { isRestParam, paramIndex } from "./params.js";
import type { DiamondLabel, DucBranch, DucGraph, DucLoop, DucNode, ValueId } from "./types.js";

const UTF8 = new TextEncoder();
/**
 * SHA-256 of a text's UTF-8, as hex: the structural signatures' hash. In TypeScript, not `node:crypto`,
 * so canonicalization (and a graph's root) builds natively, where `crypto` stops at its OpenSSL
 * binding (#1370). The digest is the same, so no identity changes.
 */
const sha256HexTs = (text: string): string => bytesToHex(sha256(UTF8.encode(text)));
let sha256Hex = sha256HexTs;

/**
 * A host's own SHA-256 for the structural signatures (#1652): Node's, where it runs (`node-hashes.ts`),
 * native code where the TypeScript is a fifth of a large shave. Taken only if it gives the
 * TypeScript's digest on texts that tell UTF-8 encoders apart (a lone surrogate, an astral
 * character): a different hash would change every root.
 */
export function useSha256Hex(impl: (text: string) => string): void {
  for (const t of ["", "abc", "\u00e9\u{1f600}", "a\ud800b", "\udc00", "x".repeat(1000)])
    if (impl(t) !== sha256HexTs(t))
      throw new Error(`a host SHA-256 differs from the TypeScript one on ${JSON.stringify(t)}`);
  sha256Hex = impl;
}

/**
 * Operations whose two operands can be swapped for every value of their operands (#1275, decision
 * 4A): ECMAScript's `===` and `!==` and their cases, and IEEE addition and multiplication. Not
 * `js.add` (string concatenation does not commute), nor `&&` / `||` (their value is an operand).
 */
const COMMUTATIVE_ECMASCRIPT = new Set(["===", "!=="]);
const COMMUTATIVE_GENERIC = new Set(["f64.add", "f64.mul"]);
const COMMUTATIVE = {
  has: (label: string): boolean =>
    COMMUTATIVE_GENERIC.has(label) || COMMUTATIVE_ECMASCRIPT.has(ecmaScriptLabel(label)),
};

/**
 * A closure that captures a constant has the constant in its own graph instead (#1276): the capture
 * becomes a literal there, and the captures after it move up one. A lowering writes a captured
 * constant where it is used, so this is the graph that lowering lifts back to.
 */
function inlineLiteralCaptures(nodes: DucNode[]): DucNode[] {
  // A captured platform primitive (`const object = globalThis`, read in a closure) is the closure's
  // own source of it, as a lowering writes the name where it is used (#1292). Not `arguments`: each
  // function has its own, and an arrow's capture of its function's is that function's.
  const literal = new Map<ValueId, DucNode>();
  for (const n of nodes)
    if (
      n.kind === "literal-source" ||
      (n.kind === "diamond-source" &&
        n.diamond?.reason === "platform-primitive" &&
        n.diamond.symbol !== "arguments")
    )
      literal.set(n.outputs[0] as ValueId, n);
  return nodes.map((node) => {
    if (node.closure === undefined) return node;
    const captures = node.inputs.length;
    // A capture its graph never reads is no capture.
    const read = new Set<ValueId>([
      ...node.closure.obs,
      ...(node.closure.branches ?? []).map((b) => b.cond),
    ]);
    for (const n of node.closure.nodes) {
      for (const v of n.inputs) read.add(v);
      if (n.loop !== undefined)
        for (const v of [...n.loop.next, ...(n.loop.cond !== undefined ? [n.loop.cond] : [])])
          read.add(v);
    }
    const unread = new Set(
      node.closure.nodes
        .filter(
          (n) =>
            n.kind === "param-source" &&
            paramIndex(n.label) < captures &&
            !read.has(n.outputs[0] as ValueId),
        )
        .map((n) => paramIndex(n.label)),
    );
    const drop = node.inputs.flatMap((v, i) => (literal.has(v) || unread.has(i) ? [i] : []));
    if (drop.length === 0) return node;
    const inner = node.closure.nodes.flatMap((n): DucNode[] => {
      const one = rewrite(n);
      return one === undefined ? [] : [one];
    });
    function rewrite(n: DucNode): DucNode | undefined {
      if (n.kind !== "param-source") return n;
      const at = paramIndex(n.label);
      if (at < captures && drop.includes(at) && unread.has(at)) return undefined;
      if (at < captures && drop.includes(at)) {
        const l = literal.get(node.inputs[at] as ValueId) as DucNode;
        return {
          id: n.id,
          inputs: [],
          outputs: n.outputs,
          kind: l.kind,
          ...(l.label !== undefined ? { label: l.label } : {}),
          ...(l.diamond !== undefined ? { diamond: l.diamond } : {}),
          ...(l.origin !== undefined ? { origin: l.origin } : {}),
        };
      }
      const shift = drop.filter((d) => d < at).length;
      return shift === 0 ? n : { ...n, label: `${at - shift}${isRestParam(n.label) ? "..." : ""}` };
    }
    return {
      ...node,
      inputs: node.inputs.filter((_, i) => !drop.includes(i)),
      closure: { ...node.closure, nodes: inner },
    };
  });
}

/**
 * A closure's graph with its captures renumbered: capture `order[k]` becomes capture k. The
 * captures are the closure graph's first parameters, one per input of the closure node.
 */
function withCaptureOrder(
  closure: DucGraph,
  order: readonly number[],
  older: number | undefined,
): DucGraph {
  // Graphs are immutable, so a closure renumbered one way is canonicalized once: without this, each
  // level of nesting canonicalizes the levels below it again, exponentially in the depth.
  let byOrder = renumbered.get(closure);
  if (byOrder === undefined) {
    byOrder = new Map();
    renumbered.set(closure, byOrder);
  }
  const key = `${older ?? ""}/${order.join(",")}`;
  const hit = byOrder.get(key);
  if (hit !== undefined) return hit;
  // A canonical graph whose captures keep their order is its own renumbering: canonicalizing it
  // again gives it back (lane:native's profile, #1331).
  if (canonicalUnder(closure, older) && order.every((old, pos) => old === pos)) {
    byOrder.set(key, closure);
    return closure;
  }
  const position = new Map(order.map((old, pos) => [old, pos] as const));
  const nodes = closure.nodes.map((n) => {
    if (n.kind !== "param-source") return n;
    const at = position.get(Number(n.label));
    return at === undefined ? n : { ...n, label: String(at) };
  });
  const graph = canonicalizeGraph(nodes, closure.obs, closure.branches ?? [], older);
  byOrder.set(key, graph);
  return graph;
}
const renumbered = new WeakMap<DucGraph, Map<string, DucGraph>>();

/**
 * How a closure uses its capture `k`: the operations that read it, and at which input (any input,
 * where canonicalization reorders the inputs). Captures the outer graph cannot tell apart are told apart by this first,
 * which is structure, and cheap; only those used alike are left to the search over orders.
 */
function captureUseOf(closure: DucGraph, k: number, depth = CAPTURE_USE_DEPTH): string {
  const param = closure.nodes.find((n) => n.kind === "param-source" && n.label === String(k));
  const value = param?.outputs[0];
  if (value === undefined) return "";
  return valueUseOf(closure, value, depth);
}

/**
 * How far past CAPTURE_USE_DEPTH captures still tied are told apart (#1368): cells used alike for
 * several steps (`ended.set(this, false); errored.set(this, false); ..`, TypeScript's private
 * fields) are apart only further along. Ties left are ordered by the least identity, when few.
 */
const CAPTURE_USE_MAX_DEPTH = 48;

/**
 * How many steps along its uses a capture's signature looks (#1292): a cell's capture is read with
 * `.value` by every closure that has one, so cells are told apart by what is done with what they
 * hold, a key here and a callee there.
 */
const CAPTURE_USE_DEPTH = 3;

/** Each value of a graph, with the nodes that read it and at which input. */
function readersOf(graph: DucGraph): ReadonlyMap<string, readonly (readonly [DucNode, number])[]> {
  let readers = valueReaders.get(graph);
  if (readers === undefined) {
    const index = new Map<string, (readonly [DucNode, number])[]>();
    for (const n of graph.nodes)
      n.inputs.forEach((v, i) => {
        const at = index.get(v);
        if (at === undefined) index.set(v, [[n, i]]);
        else at.push([n, i]);
      });
    readers = index;
    valueReaders.set(graph, readers);
  }
  return readers;
}
const valueReaders = new WeakMap<
  DucGraph,
  ReadonlyMap<string, readonly (readonly [DucNode, number])[]>
>();
/**
 * Uses already told, by graph, depth and value. Graphs are immutable: a value's use is told once,
 * where each capture of each closure at each level told it again and scanned the whole graph for
 * every step, which was most of the time a shave spent on a module of nested closures.
 */
const valueUses = new WeakMap<DucGraph, Map<string, string>>();

/** The operations that read a value, at which input, and (to `depth`) how their results are used. */
function valueUseOf(closure: DucGraph, value: string, depth: number): string {
  let told = valueUses.get(closure);
  if (told === undefined) {
    told = new Map();
    valueUses.set(closure, told);
  }
  const key = `${depth} ${value}`;
  const hit = told.get(key);
  if (hit !== undefined) return hit;
  const uses: string[] = [];
  for (const [n, i] of readersOf(closure).get(value) ?? []) {
    // Positions canonicalization reorders are not structure: a commutative operand, a loop's
    // invariant, a nested closure's capture.
    const at =
      (n.kind === "op" && COMMUTATIVE.has(n.label ?? "")) ||
      n.closure !== undefined ||
      (n.loop !== undefined && i >= invariantOffset(n))
        ? "*"
        : String(i);
    // A loop's input is its body's value (an invariant, or a carry's first value): how the body
    // uses it, at the same depth, since passing it in is no operation.
    const inner =
      n.loop === undefined
        ? undefined
        : i >= invariantOffset(n)
          ? n.loop.invariant[i - invariantOffset(n)]
          : i < n.loop.carry.length
            ? n.loop.carry[i]
            : undefined;
    // A nested closure's capture is its parameter of the same position (before it is renumbered):
    // how that closure uses it, one step further (#1292). Cells passed only into getters and
    // callbacks were told apart by nothing, and kept the order the source read them in.
    const captured =
      n.closure !== undefined && depth > 0
        ? n.closure.nodes.find((p) => p.kind === "param-source" && p.label === String(i))
            ?.outputs[0]
        : undefined;
    const next =
      inner !== undefined
        ? `(${valueUseOf(closure, inner, depth)})`
        : captured !== undefined
          ? `(${valueUseOf(n.closure as DucGraph, captured, depth - 1)})`
          : depth > 0 && n.outputs.length > 0 && n.closure === undefined && n.loop === undefined
            ? `(${n.outputs.map((o) => valueUseOf(closure, o, depth - 1)).join(";")})`
            : "";
    uses.push(
      `${n.kind}:${n.label ?? ""}:${at}:${structuralDiamond(n.diamond)?.symbol ?? ""}${next}`,
    );
  }
  // Past the usual depth (ties told apart further along), a use is hashed: written out, each step
  // nests every use after it, and a large module's grew past what a string holds (#1368).
  const joined = uses.sort().join("|");
  const use = depth > CAPTURE_USE_DEPTH ? sha256Hex(joined) : joined;
  told.set(key, use);
  return use;
}

/** Where a loop's invariants start among its inputs: after the carries' initial values and the iterable. */
function invariantOffset(node: DucNode): number {
  const loop = node.loop as DucLoop;
  return loop.carry.length + (loop.iterate !== undefined ? 1 : 0);
}

/**
 * The structural part of a reference label. A link (`spec`) is not structure (#1275, 2B): the same
 * logic is the same atom whatever its dependencies are linked to. Links travel with the graph.
 */
function structuralDiamond(d: DiamondLabel | undefined): Omit<DiamondLabel, "spec"> | undefined {
  if (d === undefined) return undefined;
  const { spec: _link, ...structure } = d;
  return structure;
}

/** Stable JSON: object keys sorted, and undefined members dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value as object).sort();
  return `{${keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

/**
 * Literals are constants, so where one is written and how often carry no structure (#1283). Each
 * literal becomes one top-level source per value, visible in every region: a loop no longer takes
 * one as an invariant, and a branch left with nothing inside is no branch at all (its joins are
 * selects of existing values, which is the same graph).
 */
function hoistLiterals(
  nodes: readonly DucNode[],
  obs: readonly ValueId[],
  branches: readonly DucBranch[],
): { nodes: DucNode[]; obs: ValueId[]; branches: DucBranch[] } {
  const subst = new Map<ValueId, ValueId>();
  const sub = (v: ValueId): ValueId => {
    let at = v;
    for (let next = subst.get(at); next !== undefined; next = subst.get(at)) at = next;
    return at;
  };
  const kept = new Map<string, ValueId>();
  const literalValues = new Set<ValueId>();
  let out: DucNode[] = [];
  for (const node of nodes) {
    if (node.kind !== "literal-source") {
      out.push(node);
      continue;
    }
    const v = node.outputs[0] as ValueId;
    const first = kept.get(node.label ?? "");
    if (first !== undefined) {
      subst.set(v, first);
      continue;
    }
    kept.set(node.label ?? "", v);
    literalValues.add(v);
    const { region: _region, ...top } = node;
    out.push(top);
  }

  // An invariant whose outer value is a literal is that literal. Inner loops see the substitution
  // of the outer one, so nested invariants fall away in turn.
  const dropped = new Set<ValueId>();
  for (let changed = true; changed; ) {
    changed = false;
    out = out.map((node) => {
      if (node.loop === undefined) return node;
      const offset = invariantOffset(node);
      const keep: number[] = [];
      node.loop.invariant.forEach((inv, j) => {
        const outer = sub(node.inputs[offset + j] as ValueId);
        if (literalValues.has(outer)) {
          subst.set(inv, outer);
          dropped.add(inv);
          changed = true;
        } else keep.push(j);
      });
      if (keep.length === node.loop.invariant.length) return node;
      return {
        ...node,
        inputs: [
          ...node.inputs.slice(0, offset),
          ...keep.map((j) => node.inputs[offset + j] as ValueId),
        ],
        loop: {
          ...node.loop,
          invariant: keep.map((j) => (node.loop as DucLoop).invariant[j] as ValueId),
        },
      };
    });
  }
  // The remaining invariant sources take their new positions.
  const invariantPosition = new Map<ValueId, number>();
  for (const node of out) node.loop?.invariant.forEach((v, j) => invariantPosition.set(v, j));
  out = out
    .filter((n) => !(n.kind === "carry-source" && dropped.has(n.outputs[0] as ValueId)))
    .map((n) => {
      const pos =
        n.kind === "carry-source" ? invariantPosition.get(n.outputs[0] as ValueId) : undefined;
      const relabelled = pos !== undefined ? { ...n, label: `invariant:${pos}` } : n;
      const loop = relabelled.loop;
      return {
        ...relabelled,
        inputs: relabelled.inputs.map(sub),
        ...(loop !== undefined
          ? {
              loop: {
                ...loop,
                next: loop.next.map(sub),
                ...(loop.cond !== undefined ? { cond: sub(loop.cond) } : {}),
              },
            }
          : {}),
      };
    });

  let observed = obs.map(sub);
  const undefinedValue = kept.get("undefined");
  let kept2 = branches.map((b) => ({ ...b, cond: sub(b.cond) }));

  // Dead structure: a literal or a select nothing reads has no effect, and a branch with nothing
  // inside either side, nor any branch within it, is no branch. A select of one value on both sides
  // is that value. Removing one can make another dead.
  for (let changed = true; changed; ) {
    changed = false;
    // A select on c inside an arm of a select on the same c takes the same arm: sel(c, a, sel(c, b, x))
    // is sel(c, a, x), and sel(c, sel(c, x, b), a) is sel(c, x, a).
    // Only when the arm taken is visible where the inner select is: one made on a side of a branch
    // inside it is not, and the outer select could not read it (#1330).
    const selOf = new Map<ValueId, DucNode>();
    const regionOf = new Map<ValueId, string | undefined>();
    for (const n of out) {
      if (n.kind === "sel" && n.inputs.length === 3) selOf.set(n.outputs[0] as ValueId, n);
      for (const v of n.outputs) regionOf.set(v, n.region);
    }
    const visibleAt = (v: ValueId, region: string | undefined): boolean => {
      const r = regionOf.get(v);
      return (
        r === undefined || (region !== undefined && (r === region || region.startsWith(`${r}/`)))
      );
    };
    out = out.map((n) => {
      if (n.kind !== "sel" || n.inputs.length !== 3) return n;
      const [c, t, e] = n.inputs as [ValueId, ValueId, ValueId];
      const inT = selOf.get(t);
      const inE = selOf.get(e);
      const t2 =
        inT !== undefined && inT.inputs[0] === c && visibleAt(inT.inputs[1] as ValueId, inT.region)
          ? (inT.inputs[1] as ValueId)
          : t;
      const e2 =
        inE !== undefined && inE.inputs[0] === c && visibleAt(inE.inputs[2] as ValueId, inE.region)
          ? (inE.inputs[2] as ValueId)
          : e;
      if (t2 === t && e2 === e) return n;
      changed = true;
      return { ...n, inputs: [c, t2, e2] };
    });
    const trivial = out.filter(
      (n) => n.kind === "sel" && n.inputs.length === 3 && n.inputs[1] === n.inputs[2],
    );
    if (trivial.length > 0) {
      for (const n of trivial) subst.set(n.outputs[0] as ValueId, n.inputs[1] as ValueId);
      const gone = new Set(trivial);
      out = out
        .filter((n) => !gone.has(n))
        .map((n) => ({
          ...n,
          inputs: n.inputs.map(sub),
          ...(n.loop !== undefined
            ? {
                loop: {
                  ...n.loop,
                  next: n.loop.next.map(sub),
                  ...(n.loop.cond !== undefined ? { cond: sub(n.loop.cond) } : {}),
                },
              }
            : {}),
        }));
      observed = observed.map(sub);
      kept2 = kept2.map((b) => ({ ...b, cond: sub(b.cond) }));
      changed = true;
    }
    // A function whose one result is undefined on every path has no result to observe: it is the
    // same as a function that returns nothing (#1276).
    if (observed.length === 1 && observed[0] === undefinedValue) observed = [];
    const read = new Set<ValueId>([...observed, ...kept2.map((b) => b.cond)]);
    for (const n of out) {
      for (const v of n.inputs) read.add(v);
      if (n.loop !== undefined)
        for (const v of [...n.loop.next, ...(n.loop.cond !== undefined ? [n.loop.cond] : [])])
          read.add(v);
    }
    const live = out.filter(
      (n) =>
        (n.kind !== "literal-source" && n.kind !== "sel") || n.outputs.some((v) => read.has(v)),
    );
    if (live.length !== out.length) changed = true;
    out = live;
    // Every region path that holds a node or a branch, with all its prefixes: a branch side is used
    // when its path is one of them.
    const occupied = new Set<string>();
    const occupy = (region: string | undefined): void => {
      if (region === undefined || occupied.has(region)) return;
      occupied.add(region);
      const cut = region.lastIndexOf("/");
      if (cut !== -1) occupy(region.slice(0, cut));
    };
    for (const n of out) occupy(n.region);
    for (const b of kept2) occupy(b.within);
    kept2 = kept2.filter((b) => {
      const prefix = `${b.within !== undefined ? `${b.within}/` : ""}${b.id}.`;
      const used = occupied.has(`${prefix}t`) || occupied.has(`${prefix}e`);
      if (!used) changed = true;
      return used;
    });
  }
  return { nodes: out, obs: observed, branches: kept2 };
}

/**
 * Call `visit` on every node reachable from `nodes` in post-order of `deps` (a node after what it
 * depends on), with an explicit stack: the walk itself does not recurse. A dependency already on
 * the walk's path (a cycle) is not waited for.
 */
function warmSignatures(
  nodes: readonly DucNode[],
  deps: (node: DucNode) => readonly DucNode[],
  visit: (node: DucNode) => unknown,
): void {
  const state = new Map<DucNode, "open" | "done">();
  for (const root of nodes) {
    if (state.has(root)) continue;
    const stack: { node: DucNode; deps: readonly DucNode[]; next: number }[] = [
      { node: root, deps: deps(root), next: 0 },
    ];
    state.set(root, "open");
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as (typeof stack)[number];
      const dep = top.deps[top.next++];
      if (dep !== undefined) {
        if (!state.has(dep)) {
          state.set(dep, "open");
          stack.push({ node: dep, deps: deps(dep), next: 0 });
        }
        continue;
      }
      stack.pop();
      state.set(top.node, "done");
      visit(top.node);
    }
  }
}

/**
 * One canonical loop exit (#2896, graph format 9), as rules of the canonical form, graph to graph:
 *
 * - R1: a branch or a select on a negation (`js.not`) is one on the negated value with its sides
 *   swapped, repeated until its test is no negation. A branch and a select both test truthiness,
 *   so this holds for any value.
 * - R2: `x && true` (`js.and` with the literal `true` second) read only for its truth, as a loop's
 *   or a branch's condition or a select's test, is `x`.
 *
 * So `if (!t) A else B` is `if (t) B else A`, `while (true) { … break … }` is `for (;;) { … break …
 * }`, and the emitter's exit flag is the `break` form. The negations and conjunctions this leaves
 * unread go, and a literal they alone read.
 */
function canonicalExits(
  nodes: readonly DucNode[],
  obs: readonly ValueId[],
  branches: readonly DucBranch[],
): { nodes: readonly DucNode[]; branches: readonly DucBranch[] } {
  // Indexed once, and kept as the rules change inputs and conditions: a raised C function has
  // thousands of nodes, so no rule scans the graph for each value it looks at.
  const cur: DucNode[] = [...nodes];
  const outBranches: DucBranch[] = [...branches];
  const producer = new Map<ValueId, number>();
  const readers = new Map<ValueId, Set<number>>();
  const read = (v: ValueId, i: number): void => {
    const rs = readers.get(v);
    if (rs === undefined) readers.set(v, new Set([i]));
    else rs.add(i);
  };
  cur.forEach((n, i) => {
    for (const v of n.outputs) producer.set(v, i);
    for (const v of n.inputs) read(v, i);
  });
  const byCond = new Map<ValueId, Set<number>>();
  const onCond = (v: ValueId, j: number): void => {
    const bs = byCond.get(v);
    if (bs === undefined) byCond.set(v, new Set([j]));
    else bs.add(j);
  };
  outBranches.forEach((b, j) => onCond(b.cond, j));
  const observed = new Set(obs);
  // What a loop reads: neither rule touches it, a loop's condition aside for R2.
  const looped = new Set<ValueId>();
  const loopConds = new Map<ValueId, number[]>();
  cur.forEach((n, i) => {
    if (n.loop === undefined) return;
    for (const v of [...n.loop.carry, ...n.loop.next, ...n.loop.invariant]) looped.add(v);
    if (n.loop.cond !== undefined)
      loopConds.set(n.loop.cond, [...(loopConds.get(n.loop.cond) ?? []), i]);
  });
  const isSel = (n: DucNode): boolean => n.kind === "sel" && n.inputs.length === 3;
  const produced = (v: ValueId): DucNode | undefined => {
    const i = producer.get(v);
    return i === undefined ? undefined : cur[i];
  };
  // Every reader of `v` is a select that tests it and yields something else.
  const testsOnly = (v: ValueId): boolean => {
    for (const i of readers.get(v) ?? []) {
      const m = cur[i] as DucNode;
      if (!isSel(m) || m.inputs[0] !== v || m.inputs[1] === v || m.inputs[2] === v) return false;
    }
    return true;
  };
  const setInputs = (i: number, inputs: ValueId[]): void => {
    const m = cur[i] as DucNode;
    for (const v of m.inputs) readers.get(v)?.delete(i);
    cur[i] = { ...m, inputs };
    for (const v of inputs) read(v, i);
  };
  const setCond = (j: number, x: ValueId): void => {
    const b = outBranches[j] as DucBranch;
    byCond.get(b.cond)?.delete(j);
    outBranches[j] = { ...b, cond: x };
    onCond(x, j);
  };
  let changed = false;
  // R2: a conjunction with `true` read only for its truth.
  for (const n of nodes) {
    const v = n.outputs[0];
    if (v === undefined || n.outputs.length !== 1) continue;
    if (n.kind !== "op" || n.label !== "js.and" || n.inputs.length !== 2) continue;
    const lit = produced(n.inputs[1] as ValueId);
    if (lit?.kind !== "literal-source" || lit.label !== "true") continue;
    const x = n.inputs[0] as ValueId;
    if (observed.has(v) || looped.has(v) || !testsOnly(v)) continue;
    changed = true;
    for (const i of [...(readers.get(v) ?? [])]) {
      const m = cur[i] as DucNode;
      setInputs(i, [x, m.inputs[1] as ValueId, m.inputs[2] as ValueId]);
    }
    for (const j of [...(byCond.get(v) ?? [])]) setCond(j, x);
    const ls = loopConds.get(v);
    if (ls !== undefined) {
      for (const i of ls) {
        const m = cur[i] as DucNode;
        cur[i] = { ...m, loop: { ...(m.loop as DucLoop), cond: x } };
      }
      loopConds.delete(v);
      loopConds.set(x, [...(loopConds.get(x) ?? []), ...ls]);
    }
  }
  // R1: a negation read only as tests, by branches and selects, is gone, and each of them has its
  // sides swapped, together: a branch and the joins it makes stay one. A negation that is also a
  // value (the lift's `!d && c`, `sel(!d, c, !d)`, or one observed or a loop reads) stays. Once it
  // goes, the negation it negated may be read by tests only, and is looked at again.
  const isNot = (n: DucNode | undefined): boolean =>
    n?.kind === "op" && n.label === "js.not" && n.inputs.length === 1 && n.outputs.length === 1;
  const gone = new Set<number>();
  const flips = new Set<string>();
  const work: number[] = [];
  cur.forEach((n, i) => {
    if (isNot(n)) work.push(i);
  });
  while (work.length > 0) {
    const i = work.pop() as number;
    const neg = cur[i] as DucNode;
    if (gone.has(i)) continue;
    const v = neg.outputs[0] as ValueId;
    const x = neg.inputs[0] as ValueId;
    if (observed.has(v) || looped.has(v) || loopConds.has(v)) continue;
    const rs = readers.get(v) ?? new Set<number>();
    const bs = byCond.get(v) ?? new Set<number>();
    if ((rs.size === 0 && bs.size === 0) || !testsOnly(v)) continue;
    for (const r of [...rs]) {
      const m = cur[r] as DucNode;
      setInputs(r, [x, m.inputs[2] as ValueId, m.inputs[1] as ValueId]);
    }
    for (const j of [...bs]) {
      setCond(j, x);
      const id = (outBranches[j] as DucBranch).id;
      if (flips.has(id)) flips.delete(id);
      else flips.add(id);
    }
    gone.add(i);
    readers.get(x)?.delete(i);
    changed = true;
    const p = producer.get(x);
    if (p !== undefined && isNot(cur[p])) work.push(p);
  }
  let out = cur.filter((_, i) => !gone.has(i));
  if (flips.size > 0) {
    const sides = new Map<string, string>();
    for (const id of flips) {
      sides.set(`${id}.t`, `${id}.e`);
      sides.set(`${id}.e`, `${id}.t`);
    }
    const swap = (r: string): string =>
      r
        .split("/")
        .map((seg) => sides.get(seg) ?? seg)
        .join("/");
    out = out.map((n) => (n.region === undefined ? n : { ...n, region: swap(n.region) }));
    for (let j = 0; j < outBranches.length; j++) {
      const b = outBranches[j] as DucBranch;
      if (b.within !== undefined) outBranches[j] = { ...b, within: swap(b.within) };
    }
  }
  if (!changed) return { nodes, branches };
  // What the rules left unread: negations, conjunctions, and a literal only they read. (Only what
  // something read before: an unread node the lift left is not this pass's to drop.)
  const readBefore = new Set<ValueId>(obs);
  for (const n of nodes) {
    for (const v of n.inputs) readBefore.add(v);
    if (n.loop?.cond !== undefined) readBefore.add(n.loop.cond);
    for (const v of [
      ...(n.loop?.next ?? []),
      ...(n.loop?.carry ?? []),
      ...(n.loop?.invariant ?? []),
    ])
      readBefore.add(v);
  }
  for (const b of branches) readBefore.add(b.cond);
  const wasRead = new Set(out.filter((n) => n.outputs.some((v) => readBefore.has(v))));
  const keep = new Set(out);
  for (let again = true; again; ) {
    again = false;
    const read = new Set<ValueId>(obs);
    for (const n of keep) {
      for (const v of n.inputs) read.add(v);
      if (n.loop !== undefined) {
        if (n.loop.cond !== undefined) read.add(n.loop.cond);
        for (const v of [...n.loop.next, ...n.loop.carry, ...n.loop.invariant]) read.add(v);
      }
    }
    for (const b of outBranches) read.add(b.cond);
    for (const n of keep) {
      const dead =
        (n.kind === "literal-source" ||
          (n.kind === "op" && (n.label === "js.not" || n.label === "js.and"))) &&
        wasRead.has(n) &&
        n.outputs.every((v) => !read.has(v));
      if (dead) {
        keep.delete(n);
        again = true;
      }
    }
  }
  return { nodes: out.filter((n) => keep.has(n)), branches: outBranches };
}

/**
 * Renumber a graph into canonical form. Node ids become `n0, n1, ...` in signature order,
 * value ids become `v0, v1, ...` in the same order, branch ids become `b0, b1, ...` in the
 * order of their condition signatures, and loop ids become `L<i>`, where `i` is the loop node's
 * canonical index. Parameters keep their original order, and observations keep their order.
 * A cyclic graph has no canonical numbering; the lifter never produces one, and for such a graph
 * this returns the input numbering unchanged.
 *
 * `formatVersion` is the graph format whose rules apply, the current one when absent: a graph
 * stored at an earlier format is canonicalized, and so identified, by that format's rules, or the
 * identity recomputed from it is not the one it was stored and shared under (#2896, format 9: the
 * exit rules R1 and R2 apply from version 9 on).
 */
export function canonicalizeGraph(
  rawNodes: readonly DucNode[],
  rawObs: readonly ValueId[],
  rawBranches: readonly DucBranch[] = [],
  formatVersion?: number,
): DucGraph {
  const rules = formatVersion ?? ambientFormat;
  const older = rules !== undefined && rules < EXITS_FORMAT ? rules : undefined;
  const exits =
    older === undefined
      ? canonicalExits(rawNodes, rawObs, rawBranches)
      : { nodes: rawNodes, branches: rawBranches };
  const hoisted = hoistLiterals(exits.nodes, rawObs, exits.branches);
  const { obs, branches } = hoisted;
  const nodes = inlineLiteralCaptures(hoisted.nodes);
  // A capture inlined leaves its outer source unread, which the next pass removes (with what it
  // alone read): canonicalizing is idempotent only after that pass, so it runs here (#1292).
  const inlined = nodes.some((n, i) => n !== hoisted.nodes[i]);
  const producer = new Map<ValueId, { node: DucNode; index: number }>();
  for (const node of nodes) node.outputs.forEach((v, index) => producer.set(v, { node, index }));

  const memo = new Map<DucNode, string>();
  const onPath = new Set<DucNode>();
  let cyclic = false;
  const sigOfValue = (v: ValueId): string => {
    const p = producer.get(v);
    if (p === undefined) return "undefined-value";
    return `${sigOfNode(p.node)}#${p.index}`;
  };

  // A branch is identified by the structure of its condition, not by its lifting id.
  const condOf = new Map<string, ValueId>(branches.map((b) => [b.id, b.cond] as const));
  const branchSigOf = (id: string): string | undefined => {
    const cond = condOf.get(id);
    return cond === undefined ? undefined : sigOfValue(cond);
  };

  // A loop is identified by its node. That node depends on what the loop reads from outside, never
  // on its body, which depends on the loop; the body is summarized by the kinds and labels inside.
  const loopNodeOf = new Map<string, DucNode>();
  for (const node of nodes) if (node.loop !== undefined) loopNodeOf.set(node.loop.id, node);
  // An invariant source stands for an outer value. Its identity is that value's, not its position
  // among the loop's invariants, so the order the body happened to read them in does not matter.
  const invariantOuterOf = new Map<DucNode, ValueId>();
  for (const node of nodes) {
    if (node.loop === undefined) continue;
    const offset = invariantOffset(node);
    node.loop.invariant.forEach((v, j) => {
      const p = producer.get(v);
      const outer = node.inputs[offset + j];
      if (p !== undefined && outer !== undefined) invariantOuterOf.set(p.node, outer);
    });
  }
  const bodySummaries = new Map<string, string>();
  let bySegment: Map<string, DucNode[]> | undefined;
  const bodySummaryOf = (id: string): string => {
    const cached = bodySummaries.get(id);
    if (cached !== undefined) return cached;
    // The nodes whose region has the loop's body as a segment, indexed once: filtering every node
    // for each loop was quadratic in a minified module's graph (#1368).
    if (bySegment === undefined) {
      // (Each region's path split once: its nodes share it, and a deep one is long.)
      const segmentsOf = new Map<string, readonly string[]>();
      bySegment = new Map();
      for (const n of nodes) {
        if (n.region === undefined) continue;
        let segs = segmentsOf.get(n.region);
        if (segs === undefined) {
          segs = [...new Set(n.region.split("/"))];
          segmentsOf.set(n.region, segs);
        }
        for (const seg of segs) {
          const list = bySegment.get(seg);
          if (list === undefined) bySegment.set(seg, [n]);
          else list.push(n);
        }
      }
    }
    // Sorted by counting: a body is large (a C state machine's loop holds most of its graph) and
    // has few distinct entries. The same array as sorting them all.
    const counts = new Map<string, number>();
    for (const n of bySegment.get(`${id}.b`) ?? []) {
      const entry = `${n.kind}:${invariantOuterOf.has(n) ? "invariant" : (n.label ?? "")}:${n.diamond?.symbol ?? ""}`;
      counts.set(entry, (counts.get(entry) ?? 0) + 1);
    }
    const body: string[] = [];
    for (const entry of [...counts.keys()].sort())
      for (let k = counts.get(entry) ?? 0; k > 0; k--) body.push(entry);
    const summary = canonicalJson(body);
    bodySummaries.set(id, summary);
    return summary;
  };
  const segmentSig = (id: string, side: string): string => {
    if (id.startsWith("L")) {
      const loopNode = loopNodeOf.get(id);
      return `${loopNode === undefined ? "missing-loop" : sigOfNode(loopNode)}.${side}`;
    }
    return `${branchSigOf(id) ?? id}.${side}`;
  };
  // (By region: many nodes share one, and its segments' signatures are memoized as nodes' are.)
  const regionSigs = new Map<string, string>();
  const regionSig = (region: string | undefined): string | null => {
    if (region === undefined) return null;
    const known = regionSigs.get(region);
    if (known !== undefined) return known;
    const sig = region
      .split("/")
      .map((seg) => {
        const [id = "", side = ""] = seg.split(".");
        return segmentSig(id, side);
      })
      .join("/");
    regionSigs.set(region, sig);
    return sig;
  };

  // A closure's captures are ordered by the structure of the values they capture, so the order its
  // body happened to read them in does not matter; its graph is renumbered to match.
  const captureOrders = new Map<DucNode, number[]>();
  const captureOrderOf = (node: DucNode): number[] => {
    const cached = captureOrders.get(node);
    if (cached !== undefined) return cached;
    const sigs = node.inputs.map((v, k) =>
      node.closure === undefined
        ? sigOfValue(v)
        : `${sigOfValue(v)}/${captureUseOf(node.closure, k)}`,
    );
    // Ties are looked at further along their uses, each tied capture's deeper use appended to its
    // signature: captures already apart keep their order, and a closure with no tie is unchanged.
    if (node.closure !== undefined) {
      const closure = node.closure;
      for (let depth = CAPTURE_USE_DEPTH * 2; depth <= CAPTURE_USE_MAX_DEPTH; depth *= 2) {
        const count = new Map<string, number>();
        for (const sig of sigs) count.set(sig, (count.get(sig) ?? 0) + 1);
        const tied = sigs.flatMap((sig, k) => ((count.get(sig) ?? 0) > 1 ? [k] : []));
        if (tied.length === 0) break;
        for (const k of tied) sigs[k] = `${sigs[k]}|${captureUseOf(closure, k, depth)}`;
      }
    }
    let order = sigs
      .map((_, i) => i)
      .sort((a, b) => {
        const sa = sigs[a] as string;
        const sb = sigs[b] as string;
        return sa < sb ? -1 : sa > sb ? 1 : a - b;
      });
    // Captures the outer graph cannot tell apart (equal signatures) are ordered by how the closure
    // uses them: of the orders the ties allow, the one that gives the closure the least identity.
    // Otherwise their order would be the source's, and two lifts of one closure could differ.
    const runs: [number, number][] = [];
    for (let i = 0; i < order.length; ) {
      let j = i + 1;
      while (j < order.length && sigs[order[j] as number] === sigs[order[i] as number]) j++;
      if (j - i > 1) runs.push([i, j]);
      i = j;
    }
    const factorial = (k: number): number => (k <= 1 ? 1 : k * factorial(k - 1));
    const choices = runs.reduce((n, [i, j]) => n * factorial(j - i), 1);
    if (runs.length > 0 && choices <= 720 && node.closure !== undefined) {
      const permutations = (xs: readonly number[]): number[][] =>
        xs.length <= 1
          ? [[...xs]]
          : xs.flatMap((x, k) =>
              permutations([...xs.slice(0, k), ...xs.slice(k + 1)]).map((p) => [x, ...p]),
            );
      let candidates: number[][] = [order];
      for (const [i, j] of runs) {
        candidates = candidates.flatMap((c) =>
          permutations(c.slice(i, j)).map((p) => [...c.slice(0, i), ...p, ...c.slice(j)]),
        );
      }
      let best: { order: number[]; id: string } | undefined;
      for (const c of candidates) {
        const id = graphIdentity(withCaptureOrder(node.closure, c, older));
        if (best === undefined || id < best.id) best = { order: c, id };
      }
      if (best !== undefined) order = best.order;
    }
    captureOrders.set(node, order);
    return order;
  };
  const closures = new Map<DucNode, DucGraph>();
  const closureOf = (node: DucNode): DucGraph => {
    const cached = closures.get(node);
    if (cached !== undefined) return cached;
    const graph = withCaptureOrder(node.closure as DucGraph, captureOrderOf(node), older);
    closures.set(node, graph);
    return graph;
  };

  const sigOfNode = (node: DucNode): string => {
    const cached = memo.get(node);
    if (cached !== undefined) return cached;
    if (onPath.has(node)) {
      cyclic = true;
      return "cycle";
    }
    onPath.add(node);
    let inputSigs = node.inputs.map(sigOfValue);
    if (node.kind === "op" && COMMUTATIVE.has(node.label ?? "") && inputSigs.length === 2) {
      inputSigs = [...inputSigs].sort();
    }
    if (node.loop !== undefined) {
      const offset = invariantOffset(node);
      inputSigs = [...inputSigs.slice(0, offset), ...inputSigs.slice(offset).sort()];
    }
    if (node.closure !== undefined) inputSigs = [...inputSigs].sort();
    const outer = invariantOuterOf.get(node);
    const label = outer !== undefined ? `invariant@${sigOfValue(outer)}` : (node.label ?? null);
    onPath.delete(node);
    const fields: unknown[] = [
      node.kind,
      label,
      structuralDiamond(node.diamond) ?? null,
      node.outputs.length,
      inputSigs,
      regionSig(node.region),
      node.order ?? 0,
    ];
    if (node.loop !== undefined) fields.push(bodySummaryOf(node.loop.id));
    if (node.closure !== undefined) fields.push(graphIdentity(closureOf(node)));
    // A function's or class's name (#1825): two that differ only in it are told apart.
    if (node.name !== undefined) fields.push({ name: node.name });
    if (node.namedByKey !== undefined) fields.push({ namedByKey: 1 });
    const sig = sha256Hex(canonicalJson(fields));
    memo.set(node, sig);
    return sig;
  };

  // A signature looks behind a node, at its inputs. Two nodes with the same structure behind them
  // can still be used differently (two reads of `Buffer.from`, each called on different arrays), and
  // then numbering them by lifting order would wire their users differently for the same program.
  // So the key also looks ahead, at how a node is used, and is refined until it stops splitting.
  const uses = new Map<DucNode, { by: DucNode | string; tag: string }[]>();
  const addUse = (v: ValueId, by: DucNode | string, tag: string): void => {
    const p = producer.get(v);
    if (p === undefined) return;
    const list = uses.get(p.node) ?? [];
    list.push({ by, tag: `${tag}#${p.index}` });
    uses.set(p.node, list);
  };
  for (const node of nodes) {
    // A position that canonical form reorders (commutative operands, invariants) is one position.
    const commutative =
      node.kind === "op" && COMMUTATIVE.has(node.label ?? "") && node.inputs.length === 2;
    const invariantsFrom =
      node.loop !== undefined ? invariantOffset(node) : Number.POSITIVE_INFINITY;
    const captures = node.closure !== undefined;
    node.inputs.forEach((v, i) =>
      addUse(
        v,
        node,
        captures ? "cap" : commutative ? "in*" : i >= invariantsFrom ? "inv" : `in${i}`,
      ),
    );
    const loop = node.loop;
    if (loop !== undefined) {
      loop.next.forEach((v, i) => addUse(v, node, `next${i}`));
      if (loop.cond !== undefined) addUse(loop.cond, node, "cond");
    }
  }
  // An invariant's position is not structure ("inv"), so two outer values that are equal in
  // themselves (two `[]`) are told apart by how the body uses them: the invariant source standing
  // for each is a use of it (#1292).
  for (const [inner, outer] of invariantOuterOf) addUse(outer, inner, "invariant-source");
  // Signatures are computed from the leaves up, so sigOfNode's recursion stops at signatures
  // already known: a graph as deep as a large C function (QuickJS's interpreter loop) would
  // otherwise overflow the stack. An acyclic graph's signatures do not depend on the order they
  // are computed in, and a cyclic one keeps its input numbering, so identities are unchanged.
  // What a region's segments depend on, by region: the nodes of one share it, and a deep region's
  // path is long (a C state machine's nodes sit dozens of branches deep), so it is split once (#1652).
  const regionDeps = new Map<string, readonly DucNode[]>();
  const regionDepsOf = (region: string): readonly DucNode[] => {
    const known = regionDeps.get(region);
    if (known !== undefined) return known;
    const deps: DucNode[] = [];
    for (const seg of region.split("/")) {
      const id = seg.split(".")[0] ?? "";
      if (id.startsWith("L")) {
        const loopNode = loopNodeOf.get(id);
        if (loopNode !== undefined) deps.push(loopNode);
      } else {
        const cond = condOf.get(id);
        const p = cond === undefined ? undefined : producer.get(cond);
        if (p !== undefined) deps.push(p.node);
      }
    }
    regionDeps.set(region, deps);
    return deps;
  };
  warmSignatures(
    nodes,
    (node) => {
      const deps: DucNode[] = [];
      const add = (v: ValueId | undefined): void => {
        const p = v === undefined ? undefined : producer.get(v);
        if (p !== undefined) deps.push(p.node);
      };
      node.inputs.forEach(add);
      add(invariantOuterOf.get(node));
      if (node.region !== undefined) for (const d of regionDepsOf(node.region)) deps.push(d);
      return deps;
    },
    sigOfNode,
  );
  obs.forEach((v, k) => addUse(v, "obs", `obs${k}`));
  for (const b of branches)
    addUse(b.cond, "branch", `cond:${branchSigOf(b.id) ?? ""}|${regionSig(b.within) ?? ""}`);
  // Refined by position: each round's keys in an array, and each use's fixed part of its text
  // built once. The text hashed is the same as before, so the keys are the same.
  const position = new Map(nodes.map((node, i) => [node, i] as const));
  // Flat, one entry per use: node i's uses are useAt/useText[useStart[i] .. useStart[i + 1]]. A
  // use by a node (useAt >= 0) is that node's key, then its text; one by an observation or a
  // branch (useAt = -1) is its text alone. Equal texts share one string.
  const texts = new Map<string, string>();
  const shared = (text: string): string => {
    const known = texts.get(text);
    if (known !== undefined) return known;
    texts.set(text, text);
    return text;
  };
  const useStart = new Int32Array(nodes.length + 1);
  nodes.forEach((node, i) => {
    useStart[i + 1] = (useStart[i] ?? 0) + (uses.get(node)?.length ?? 0);
  });
  const useAt = new Int32Array(useStart[nodes.length] ?? 0);
  const useText = new Array<string>(useAt.length);
  nodes.forEach((node, i) => {
    let k = useStart[i] ?? 0;
    for (const { by, tag } of uses.get(node) ?? []) {
      useAt[k] = typeof by === "string" ? -1 : (position.get(by) ?? -1);
      useText[k] = shared(typeof by === "string" ? `${by}:${tag}` : `:${tag}`);
      k++;
    }
  });
  uses.clear();
  texts.clear();
  // An invariant source stands for its outer value, so it is told apart as that value is: two
  // cells equal in themselves, told apart by what is written into them, are two invariants
  // (#1292). Its label holds the outer value's signature before refinement only.
  const standsFor = nodes.map((node) => {
    const outer = invariantOuterOf.get(node);
    const p = outer === undefined ? undefined : producer.get(outer);
    return p === undefined ? undefined : { at: position.get(p.node) ?? -1, text: `#${p.index}` };
  });
  let keys = nodes.map((node) => sigOfNode(node));
  let classes = new Set(keys).size;
  for (let round = 0; round < nodes.length; round++) {
    const refined = new Array<string>(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      const used: string[] = [];
      for (let k = useStart[i] ?? 0; k < (useStart[i + 1] ?? 0); k++) {
        const at = useAt[k] ?? -1;
        const text = useText[k] ?? "";
        used.push(at < 0 ? text : `${keys[at]}${text}`);
      }
      used.sort();
      const stands = standsFor[i];
      // Every member is a string, so JSON.stringify writes what canonicalJson would.
      refined[i] = sha256Hex(
        JSON.stringify(
          stands === undefined
            ? [keys[i], used]
            : [keys[i], used, `${keys[stands.at]}${stands.text}`],
        ),
      );
    }
    const count = new Set(refined).size;
    keys = refined;
    if (count === classes) break;
    classes = count;
  }
  const key = new Map(nodes.map((node, i) => [node, keys[i] as string] as const));

  // Parameters keep their original order: parameter index is part of the interface.
  // Every other node is numbered by its key.
  const originalIndex = new Map(nodes.map((node, i) => [node, i] as const));
  const ordered = nodes
    .map((node) => ({ node, sig: key.get(node) as string }))
    .sort((a, b) => {
      const aParam = a.node.kind === "param-source";
      const bParam = b.node.kind === "param-source";
      if (aParam !== bParam) return aParam ? -1 : 1;
      if (aParam && bParam) {
        // A parameter's label is its index in the interface.
        const la = paramIndex(a.node.label);
        const lb = paramIndex(b.node.label);
        if (!Number.isNaN(la) && !Number.isNaN(lb) && la !== lb) return la - lb;
        return (originalIndex.get(a.node) ?? 0) - (originalIndex.get(b.node) ?? 0);
      }
      if (a.sig !== b.sig) return a.sig < b.sig ? -1 : 1;
      // Structurally equal nodes are interchangeable for identity; break the tie by annotation.
      const aa = canonicalJson(a.node.origin ?? null);
      const bb = canonicalJson(b.node.origin ?? null);
      return aa < bb ? -1 : aa > bb ? 1 : 0;
    });
  if (cyclic) {
    return {
      nodes: [...nodes],
      values: nodes.flatMap((n) => n.outputs),
      obs: [...obs],
      branches: [...branches],
    };
  }

  // Branches: numbered by condition signature and location, ties broken by lifting id (equal
  // conditions in the same place are the same structure, so the tie does not affect identity).
  // Each branch's key is built once, not in every comparison: a region's signature is long (a
  // deep state machine's regions are dozens of segments), and the sort compares each many times.
  const branchKeys = new Map<DucBranch, string>(
    branches.map((b) => [b, `${branchSigOf(b.id) ?? ""}|${regionSig(b.within) ?? ""}`] as const),
  );
  const branchKey = (b: DucBranch): string => branchKeys.get(b) ?? "";
  const contentsMemo = new Map<string, string>();
  // A side holds the nodes whose region has it as a segment: a nested branch's side is a segment
  // after its enclosing ones (#1368: two `if (!e)` inside one branch's side were told apart by
  // nothing, and numbered in the order the source had them). Indexed once; filtering every node for
  // each branch was quadratic in a minified module's graph, thousands of branches each.
  // Only the sides of branches whose keys tie are ever looked at (the sort below reads a branch's
  // contents only then), so only those are indexed: a deep state machine's nodes sit in dozens of
  // sides each. Which of a region's segments are wanted is worked out once per region.
  const keyCount = new Map<string, number>();
  for (const b of branches) keyCount.set(branchKey(b), (keyCount.get(branchKey(b)) ?? 0) + 1);
  const wanted = new Set<string>();
  for (const b of branches) {
    if ((keyCount.get(branchKey(b)) ?? 0) > 1) wanted.add(`${b.id}.t`).add(`${b.id}.e`);
  }
  let bySide: Map<string, string[]> | undefined;
  const sideKeys = (side: string): readonly string[] => {
    if (bySide === undefined) {
      const index = new Map<string, string[]>();
      const wantedOf = new Map<string, string[]>();
      for (const n of nodes) {
        if (n.region === undefined) continue;
        let segs = wantedOf.get(n.region);
        if (segs === undefined) {
          segs = [...new Set(n.region.split("/"))].filter((seg) => wanted.has(seg));
          wantedOf.set(n.region, segs);
        }
        for (const seg of segs) {
          const list = index.get(seg);
          if (list === undefined) index.set(seg, [key.get(n) ?? ""]);
          else list.push(key.get(n) ?? "");
        }
      }
      bySide = index;
    }
    return bySide.get(side) ?? [];
  };
  const contentsKey = (b: DucBranch): string => {
    const known = contentsMemo.get(b.id);
    if (known !== undefined) return known;
    const side = (s: "t" | "e"): string => [...sideKeys(`${b.id}.${s}`)].sort().join(",");
    const k = sha256Hex(`${side("t")}|${side("e")}`);
    contentsMemo.set(b.id, k);
    return k;
  };
  const branchRank = new Map<string, string>();
  [...branches]
    .sort((a, b) => {
      const ka = branchKey(a);
      const kb = branchKey(b);
      if (ka !== kb) return ka < kb ? -1 : 1;
      // Branches on the same condition are told apart by what their sides hold.
      const ca = contentsKey(a);
      const cb = contentsKey(b);
      if (ca !== cb) return ca < cb ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .forEach((b, i) => branchRank.set(b.id, `b${i}`));

  // Loops: numbered by the position of their node.
  const loopRank = new Map<string, string>();
  ordered.forEach(({ node }, i) => {
    if (node.loop !== undefined) loopRank.set(node.loop.id, `L${i}`);
  });

  // (By region, as its signature is: many nodes share one.)
  const canonicalRegions = new Map<string, string>();
  const canonicalRegion = (region: string | undefined): string | undefined => {
    if (region === undefined) return undefined;
    const known = canonicalRegions.get(region);
    if (known !== undefined) return known;
    const ranked = region
      .split("/")
      .map((seg) => {
        const [id = "", side = ""] = seg.split(".");
        const rank = id.startsWith("L") ? loopRank.get(id) : branchRank.get(id);
        return `${rank ?? id}.${side}`;
      })
      .join("/");
    canonicalRegions.set(region, ranked);
    return ranked;
  };

  // Two passes: assign every output a canonical id first, since an input may be produced
  // by a node that sorts later.
  const renamed = new Map<ValueId, ValueId>();
  let valueCount = 0;
  const outputsOf = ordered.map(({ node }) =>
    node.outputs.map((v) => {
      const nv = `v${valueCount++}` as ValueId;
      renamed.set(v, nv);
      return nv;
    }),
  );
  const renameValue = (v: ValueId): ValueId => renamed.get(v) ?? v;
  /** A value's place in canonical numbering (a value from outside the graph sorts last). */
  const valueRank = (v: ValueId): number => {
    const r = renamed.get(v);
    return r === undefined ? Number.POSITIVE_INFINITY : Number(r.slice(1));
  };

  // Invariants in canonical order, by the signature of the outer value each stands for; the
  // sources are renumbered to match.
  const invariantOrder = new Map<DucNode, number[]>();
  const relabel = new Map<DucNode, string>();
  for (const node of nodes) {
    if (node.loop === undefined) continue;
    const offset = invariantOffset(node);
    const order = node.loop.invariant
      .map((_, j) => j)
      .sort((a, b) => {
        const va = node.inputs[offset + a] as ValueId;
        const vb = node.inputs[offset + b] as ValueId;
        const sa = sigOfValue(va);
        const sb = sigOfValue(vb);
        if (sa !== sb) return sa < sb ? -1 : 1;
        // Equal in themselves (two `[]`): by their canonical numbering, which tells them apart by
        // their uses; not by the order the body read them in (#1292).
        const ra = valueRank(va);
        const rb = valueRank(vb);
        return ra !== rb ? ra - rb : a - b;
      });
    invariantOrder.set(node, order);
    order.forEach((j, k) => {
      const p = producer.get(node.loop?.invariant[j] as ValueId);
      if (p !== undefined) relabel.set(p.node, `invariant:${k}`);
    });
  }

  const canonicalNodes: DucNode[] = ordered.map(({ node }, i) => {
    const region = canonicalRegion(node.region);
    let inputs = node.inputs;
    if (node.kind === "op" && COMMUTATIVE.has(node.label ?? "") && inputs.length === 2) {
      const [a, b] = inputs as [ValueId, ValueId];
      if (sigOfValue(b) < sigOfValue(a)) inputs = [b, a];
    }
    if (node.closure !== undefined) {
      const captureOrder = captureOrderOf(node);
      inputs = captureOrder.map((i) => inputs[i] as ValueId);
    }
    const order = invariantOrder.get(node);
    if (order !== undefined) {
      const offset = invariantOffset(node);
      inputs = [...inputs.slice(0, offset), ...order.map((j) => inputs[offset + j] as ValueId)];
    }
    const loop: DucLoop | undefined =
      node.loop === undefined
        ? undefined
        : {
            id: loopRank.get(node.loop.id) ?? node.loop.id,
            carry: node.loop.carry.map(renameValue),
            invariant: (order ?? node.loop.invariant.map((_, j) => j)).map((j) =>
              renameValue(node.loop?.invariant[j] as ValueId),
            ),
            next: node.loop.next.map(renameValue),
            ...(node.loop.cond !== undefined ? { cond: renameValue(node.loop.cond) } : {}),
            ...(node.loop.iterate !== undefined
              ? {
                  iterate: {
                    element: renameValue(node.loop.iterate.element),
                    of: node.loop.iterate.of,
                  },
                }
              : {}),
          };
    const label = relabel.get(node) ?? node.label;
    return {
      id: `n${i}` as DucNode["id"],
      inputs: inputs.map(renameValue),
      outputs: outputsOf[i] ?? [],
      kind: node.kind,
      ...(label !== undefined ? { label } : {}),
      ...(node.order !== undefined ? { order: node.order } : {}),
      ...(node.diamond !== undefined ? { diamond: node.diamond } : {}),
      ...(node.origin !== undefined ? { origin: node.origin } : {}),
      ...(region !== undefined ? { region } : {}),
      ...(loop !== undefined ? { loop } : {}),
      ...(node.closure !== undefined ? { closure: closureOf(node) } : {}),
      ...(node.name !== undefined ? { name: node.name } : {}),
      ...(node.namedByKey !== undefined ? { namedByKey: node.namedByKey } : {}),
    };
  });

  // Observations keep their order: it follows the return statements, which is semantic.
  const canonicalObs = [...new Set(obs)].map(renameValue);
  const canonicalBranches: DucBranch[] = [...branches]
    .map((b) => {
      const within = canonicalRegion(b.within);
      return {
        id: branchRank.get(b.id) ?? b.id,
        cond: renameValue(b.cond),
        ...(within !== undefined ? { within } : {}),
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const graph: DucGraph = {
    nodes: canonicalNodes,
    values: canonicalNodes.flatMap((n) => n.outputs),
    obs: canonicalObs,
    ...(canonicalBranches.length > 0 ? { branches: canonicalBranches } : {}),
  };
  if (inlined) return canonicalizeGraph(graph.nodes, graph.obs, graph.branches ?? [], older);
  if (older === undefined) canonicalGraphs.add(graph);
  else {
    rulesFormat.set(graph, older);
    canonicalAtOlder.add(graph);
  }
  return graph;
}

/**
 * The identity of a graph: a hash of its structure alone (D6, #1275). The graph is first
 * canonicalized, then node kinds, labels, inputs, outputs, diamond labels, regions, loop bodies,
 * branches and observations are hashed. Origin annotations are excluded.
 */
export function graphIdentity(g: DucGraph): string {
  const known = identities.get(g);
  if (known !== undefined) return known;
  const id = computeIdentity(g);
  identities.set(g, id);
  return id;
}
const identities = new WeakMap<DucGraph, string>();

/**
 * The graphs `canonicalizeGraph` made (#1331). Canonicalizing is idempotent, so one of these needs
 * no second pass: each closure was canonicalized when its lifter finished, and again by each level
 * around it, and again for its identity.
 */
const canonicalGraphs = new WeakSet<DucGraph>();

/** The first graph format whose canonical form has the exit rules R1 and R2 (#2896). */
const EXITS_FORMAT = 9;

/**
 * The graphs identified by an earlier format's rules than the current one's, with that format: a
 * graph read from storage at that format (and the closures inside it), and what canonicalizing one
 * gives. Absent, a graph is identified by the current rules.
 */
const rulesFormat = new WeakMap<DucGraph, number>();
/** The graphs `canonicalizeGraph` made under the rules of their `rulesFormat`. */
const canonicalAtOlder = new WeakSet<DucGraph>();

/** Whether a graph is canonical under the rules of `older` (the current rules when undefined). */
function canonicalUnder(g: DucGraph, older: number | undefined): boolean {
  return older === undefined
    ? canonicalGraphs.has(g) && !rulesFormat.has(g)
    : canonicalAtOlder.has(g) && rulesFormat.get(g) === older;
}

/**
 * Mark a graph read from storage at `formatVersion`, and each closure inside it, as identified by
 * that format's rules (DEC-DUC-FORMAT-001): its identity, recomputed by a receiver's integrity check
 * or anywhere else, is then the one it was stored under. A format whose rules are the current ones
 * marks nothing.
 */
export function readAtFormat(graph: DucGraph, formatVersion: number): void {
  if (formatVersion >= EXITS_FORMAT) return;
  const mark = (g: DucGraph): void => {
    if (rulesFormat.has(g)) return;
    rulesFormat.set(g, formatVersion);
    for (const n of g.nodes) if (n.closure !== undefined) mark(n.closure);
  };
  mark(graph);
}

/** The format whose rules `canonicalizeGraph` applies where its caller names none (underFormatRules). */
let ambientFormat: number | undefined;

/**
 * `fn`'s result, with `canonicalizeGraph` applying the rules of `formatVersion` (the current rules
 * when undefined) wherever its caller names no format: a pass written for the current format, run
 * over a graph stored at an earlier one, canonicalizes what it makes by that format's rules. The
 * receiver chooses a stored graph's operations again this way (#2896).
 */
export function underFormatRules<T>(formatVersion: number | undefined, fn: () => T): T {
  const before = ambientFormat;
  ambientFormat = formatVersion;
  try {
    return fn();
  } finally {
    ambientFormat = before;
  }
}

/** The format whose rules identify a graph, when it is an earlier one than the current (readAtFormat). */
export function rulesFormatOf(g: DucGraph): number | undefined {
  return rulesFormat.get(g);
}

/** The graph canonical: itself when `canonicalizeGraph` made it, or a copy that changed no structure. */
export function canonicalGraph(g: DucGraph): DucGraph {
  const older = rulesFormat.get(g);
  return canonicalUnder(g, older) ? g : canonicalizeGraph(g.nodes, g.obs, g.branches ?? [], older);
}

/**
 * `to`, a copy of `from` that changes no structure (a link's `spec`, which canonical form ignores, or
 * the graph's `mode`), canonical when `from` is: canonicalizing it again would give it back.
 */
export function keepCanonical(from: DucGraph, to: DucGraph): DucGraph {
  if (canonicalGraphs.has(from)) canonicalGraphs.add(to);
  const older = rulesFormat.get(from);
  if (older !== undefined) rulesFormat.set(to, older);
  if (canonicalAtOlder.has(from)) canonicalAtOlder.add(to);
  return to;
}

function computeIdentity(g: DucGraph): string {
  const canon = canonicalGraph(g);
  const structure = {
    nodes: canon.nodes.map((n) => ({
      kind: n.kind,
      ...(n.label !== undefined ? { label: n.label } : {}),
      ...(n.order !== undefined ? { order: n.order } : {}),
      inputs: n.inputs,
      outputs: n.outputs,
      ...(n.diamond !== undefined ? { diamond: structuralDiamond(n.diamond) } : {}),
      ...(n.region !== undefined ? { region: n.region } : {}),
      ...(n.loop !== undefined ? { loop: n.loop } : {}),
      ...(n.closure !== undefined ? { closure: graphIdentity(n.closure) } : {}),
      ...(n.name !== undefined ? { name: n.name } : {}),
      ...(n.namedByKey !== undefined ? { namedByKey: n.namedByKey } : {}),
    })),
    obs: canon.obs,
    ...(canon.branches !== undefined ? { branches: canon.branches } : {}),
    ...(g.mode !== undefined ? { mode: g.mode } : {}),
  };
  // BLAKE3, as every other content address in yakcc (#1306).
  return bytesToHex(blake3(new TextEncoder().encode(canonicalJson(structure))));
}
