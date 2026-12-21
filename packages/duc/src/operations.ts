// SPDX-License-Identifier: Apache-2.0
/**
 * Operations as references (DEC-DUC-OPERATIONS-AS-ATOMS-001, step 2, #1362).
 *
 * An operation that is not a leaf (`leaves.ts`) is an atom. In a graph it keeps a readable label,
 * `Math.sin`, and the label is a reference: the graph's links bind it to the root of the atom that
 * implements it, with the link reason `operation`. The root of a graph commits to its links, so it
 * says which implementation the graph uses.
 *
 * `Math`'s atoms are CORE-MATH's correctly rounded functions with what they call from musl, `pow`
 * through QuickJS's `js_pow` (`atoms/math.ts`, DEC-DUC-MATH-APPROXIMATED-001, #1332). An atom calls other atoms by name
 * (`cr_sin_large__sin`, `fma`): those are references too, linked to the callee's root; and it calls leaf
 * functions (`__ykF64Bits`), which are not linked.
 *
 * The label means what ECMAScript's function means, ToNumber of its arguments included, as `js.add`
 * means `+`; the atom implements it on numbers.
 */
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { MATH_ATOM_ROOTS } from "./atoms/math-roots.js";
import { MATH_ATOM_SOURCES } from "./atoms/math.js";
import { isLeafFunction } from "./leaves.js";
import { liftAtom } from "./lift.js";
import { OPERATION_REFERENCES } from "./operation-refs.js";
import { GRAPH_FORMAT_VERSION, rootedGraph, setOperationRoots } from "./root.js";
import { LIFTER_VERSION } from "./store.js";
import type { DucGraph, DucNode } from "./types.js";

export {
  mathOperation,
  OPERATION_REFERENCES,
  type OperationReference,
  operationReference,
} from "./operation-refs.js";

/** The names of every atom in the library. */
export function atomNames(): readonly string[] {
  return Object.keys(MATH_ATOM_SOURCES);
}

/** An atom's source, as shaved: the TypeScript the lifter reads. */
export function atomSource(atom: string): string {
  const a = MATH_ATOM_SOURCES[atom];
  if (a === undefined) throw new Error(`no atom named ${atom}`);
  return a.source;
}

const lifted = new Map<string, DucGraph>();
const linkedGraphs = new Map<string, DucGraph>();
const roots = new Map<string, string>();
const rooting = new Set<string>();

/** An atom's graph, as lifted from its source, with no links. */
export function atomGraph(atom: string): DucGraph {
  let g = lifted.get(atom);
  if (g === undefined) {
    g = liftAtom(atomSource(atom));
    lifted.set(atom, g);
  }
  return g;
}

/** The atoms an atom references by name: the free names that are atoms of the library. */
export function atomCallees(atom: string): readonly string[] {
  const out = new Set<string>();
  const visit = (g: DucGraph): void => {
    for (const n of g.nodes) {
      const d = n.diamond;
      if (d !== undefined && d.reason === "free-identifier" && d.symbol in MATH_ATOM_SOURCES)
        out.add(d.symbol);
      if (n.closure !== undefined) visit(n.closure);
    }
  };
  visit(atomGraph(atom));
  return [...out].sort();
}

/**
 * An atom's graph with every reference linked: a callee atom to its root (in the reference's `spec`,
 * as a link to any atom is), so that packing it gives the atom's root. A call of the atom itself
 * (CORE-MATH's `add_qint`, which calls itself with its operands swapped) is not linked: a root
 * cannot contain itself, and the graph's identity already commits to what it calls.
 */
export function linkedAtomGraph(atom: string): DucGraph {
  let g = linkedGraphs.get(atom);
  if (g !== undefined) return g;
  g = link(atom, atomRoot);
  linkedGraphs.set(atom, g);
  return g;
}

/** An atom's graph with each reference to another atom given that atom's root by `rootOf`. */
function link(atom: string, rootOfCallee: (callee: string) => string): DucGraph {
  const visit = (graph: DucGraph): DucGraph => ({
    ...graph,
    nodes: graph.nodes.map((n): DucNode => {
      let out = n;
      const d = n.diamond;
      if (
        d !== undefined &&
        d.reason === "free-identifier" &&
        d.symbol in MATH_ATOM_SOURCES &&
        d.symbol !== atom
      )
        out = { ...out, diamond: { ...d, spec: rootOfCallee(d.symbol) } };
      if (out.closure !== undefined) out = { ...out, closure: visit(out.closure) };
      return out;
    }),
  });
  return visit(atomGraph(atom));
}

/**
 * What the committed table of atom roots (`atoms/math-roots.ts`) was computed from: the lifter's
 * version, the graph format's, and every atom's source. Read when first needed: store.ts, which
 * defines LIFTER_VERSION, loads this module.
 */
let tableKey: string | undefined;
export function mathAtomRootsKey(): string {
  tableKey ??= bytesToHex(
    blake3(
      utf8ToBytes(
        JSON.stringify([
          LIFTER_VERSION,
          GRAPH_FORMAT_VERSION,
          Object.keys(MATH_ATOM_SOURCES)
            .sort()
            .map((n) => [n, MATH_ATOM_SOURCES[n]?.source]),
        ]),
      ),
    ),
  );
  return tableKey;
}

function rootOf(atom: string, cache: Map<string, string>, table: boolean): string {
  const known = cache.get(atom);
  if (known !== undefined) return known;
  // The committed table, when it was computed from these sources by this lifter (#1930): lifting
  // CORE-MATH's cr_pow alone takes 2 s, paid by each hook process on its first Math.pow.
  if (table && MATH_ATOM_ROOTS.key === mathAtomRootsKey()) {
    const r = MATH_ATOM_ROOTS.roots[atom];
    if (r !== undefined) {
      cache.set(atom, r);
      return r;
    }
  }
  if (rooting.has(atom)) throw new Error(`the atom ${atom} references itself through its callees`);
  rooting.add(atom);
  try {
    // The root alone (#1930): packing would also brotli-compress the structure at quality 11, and
    // nothing here reads it.
    const root = rootedGraph(link(atom, (a) => rootOf(a, cache, table))).root;
    cache.set(atom, root);
    return root;
  } finally {
    rooting.delete(atom);
  }
}

/**
 * An atom's root: its graph's identity and its links (to its callees' roots), committed to as any
 * graph's root is (DEC-DUC-GRAPH-ROOT-001). A change to an atom changes its root, and the root of
 * every atom and graph that references it.
 */
export function atomRoot(atom: string): string {
  return rootOf(atom, roots, true);
}

/**
 * Every atom's root computed from its source, not read from the committed table: what
 * `scripts/gen-math-roots.ts` writes, and what a test checks the table against.
 */
export function computeAtomRoots(): Record<string, string> {
  const cache = new Map<string, string>();
  const out: Record<string, string> = {};
  for (const name of atomNames().slice().sort()) out[name] = rootOf(name, cache, false);
  return out;
}

/** The root of the atom an operation label references. */
export function operationRoot(label: string): string {
  const ref = OPERATION_REFERENCES.get(label);
  if (ref === undefined) throw new Error(`${label} is not an operation reference`);
  return atomRoot(ref.atom);
}

/** True when a free name read by an atom is a leaf function or another atom of the library. */
export function resolvesInLibrary(name: string): boolean {
  return isLeafFunction(name) || name in MATH_ATOM_SOURCES;
}

// A graph's root links each operation reference to its atom's root: the atoms are here.
setOperationRoots(operationRoot);
