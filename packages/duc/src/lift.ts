// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-DUC-GRAPH-MODEL-001 (the lifter)
// The lifter is yakcc's realization of a DUC "lift": it emits a def-use graph
// from an artifact (here, a strict-TS atom body) whose node semantics it never
// models. It follows the conservative-builder discipline (DUC §3, `push_op`):
// every use is resolved to an already-emitted value, or connected to a freshly
// emitted diamond-source, and *never silently dropped*. Control decisions flow
// as ordinary data into `sel` gates (Norm 2), so implicit flows are influence
// edges by construction.
//
// @decision DEC-DUC-SCOPE-001 (lift scope + soundness posture)
// The base graph is finite, acyclic, and path-insensitive. Precision is a
// refinement axis, not a soundness requirement: at any construct the lifter
// cannot model precisely it falls back to a single opaque node whose inputs are
// *all* the values the construct reads and whose outputs re-define every outer
// name it may assign. That is the coarsest sound summary opacity permits (the
// complete input->output relation), so the lift only ever over-approximates
// influence, never under-approximates it. Loops are summarized as one opaque
// node (mirrors shave's loop-is-the-atom bottoming-out); recursion-as-fixpoint
// is out of scope.

import { createHash } from "node:crypto";
import { getHeapStatistics } from "node:v8";
import {
  type CallExpression,
  type Identifier,
  type KindToNodeMappings,
  type LabeledStatement,
  Node,
  Project,
  ScriptKind,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
  VariableDeclarationKind,
  type VariableDeclarationList,
  type VariableStatement,
  ts,
} from "ts-morph";
import { KNOWN_PRIMITIVES } from "./base-set.js";
import { canonicalizeGraph } from "./canonical.js";
import { constAssigned, deadZoneReference } from "./const-assign.js";
import { isHeapLabel, mayCallUserCode, primitiveLiteral, primitiveResult } from "./heap-labels.js";
import { normalizeLiteral } from "./literal.js";
import { mathOperation } from "./operations.js";
import { jsOperation } from "./ops.js";
import { PRIMITIVE_COMMENT, PRIMITIVE_PARAM } from "./params.js";
import { RUNTIME_MODULE } from "./runtime.js";
import type {
  DiamondReason,
  DucBranch,
  DucGraph,
  DucLoop,
  DucNode,
  FunctionMode,
  IterateKind,
  NodeId,
  ValueId,
} from "./types.js";
import { ITERATE_LABEL } from "./types.js";

/** Thrown when the source cannot be parsed into a graph (syntax error). */
export class DucLiftError extends Error {
  constructor(
    message: string,
    public readonly diagnostics: readonly string[],
  ) {
    super(message);
    this.name = "DucLiftError";
  }
}

/** Options controlling how free identifiers are classified into diamond reasons. */
export interface LiftOptions {
  /**
   * Free identifiers that name one of these are labelled `platform-primitive` rather
   * than `free-identifier`. Defaults to the standard JS ambient globals a pure
   * atom may reference (Math, JSON, ...). They are still diamond-sources — the
   * label only records *why* the use is unresolved.
   */
  readonly ambientGlobals?: readonly string[];
  /**
   * Names of bindings outside the atom that something reassigns: a module `let` the module writes,
   * an imported live binding (#1375). The atom's context knows them; the atom alone does not. A read
   * of one is a heap operation, ordered with the calls and writes around it, as a read of a binding
   * the atom writes itself is: a call between two reads may change it. A name a scope of the atom
   * declares is the atom's own and stays as it is.
   */
  readonly mutableOuter?: readonly string[];
}

// The platform primitives are the per-target base sets in base-set.ts (D5, #1282).

interface ImportBinding {
  readonly reason: DiamondReason;
  readonly module: string;
}

interface MutableNode {
  readonly id: NodeId;
  inputs: ValueId[];
  order?: 1;
  readonly outputs: ValueId[];
  loop?: DucLoop;
  closure?: DucGraph;
  readonly kind: DucNode["kind"];
  readonly diamond?: DucNode["diamond"];
  origin?: DucNode["origin"];
  readonly label?: string;
  readonly region?: string;
  readonly name?: string;
  readonly namedByKey?: 1;
}

/**
 * Lift a strict-TS atom source into a DUC graph. The graph is single-assignment,
 * acyclic (loops are opaque nodes), and conservation-complete: every use is
 * resolved to a def or to a declared diamond-source. Deterministic: value and
 * node ids follow emission order, so the same source lifts to the same graph.
 *
 * @throws {DucLiftError} on a TypeScript *syntax* error (semantic errors such as
 *   "cannot find name" are expected — an unresolved name is exactly a
 *   diamond-source — and never throw).
 */
export function liftAtom(source: string, options: LiftOptions = {}): DucGraph {
  // (A graph is a function of its source and options, and is not changed once made: a shave lifts
  // each atom several times, for its calls, its platform, the gate and its implementation (#1652).)
  const key = JSON.stringify([source, options.ambientGlobals ?? null, options.mutableOuter ?? []]);
  const known = lifted.get(key);
  if (known !== undefined) return known.graph;
  const graph = liftAtomUncached(source, options);
  const size = nodesIn(graph);
  if (size <= LIFTED_NODES) {
    lifted.set(key, { graph, size });
    liftedNodes += size;
    for (const [k, g] of lifted) {
      if (liftedNodes <= LIFTED_NODES) break;
      lifted.delete(k);
      liftedNodes -= g.size;
    }
  }
  return graph;
}

/** A graph's nodes, its closures' included: what holding it costs. */
function nodesIn(g: DucGraph): number {
  let n = g.nodes.length;
  for (const x of g.nodes) if (x.closure !== undefined) n += nodesIn(x.closure);
  return n;
}

/**
 * The graphs lifted, oldest first, and their nodes, closures' included: at most LIFTED_NODES of
 * them held. (A module's graph is a few hundred nodes at its top and its functions' are in their
 * closures: counted at the top alone, validator's 4,207-line closure held about 2 MB a lift past
 * the readable worker's 512 MB heap, #2348.)
 */
const lifted = new Map<string, { graph: DucGraph; size: number }>();
let liftedNodes = 0;
/**
 * (About 1.5 GB of graphs; llhttp.c's 64 functions are 0.7 million nodes, 0.5 GB.) Never more than
 * a quarter of the heap this process has, at about 750 bytes a node: the readable worker's is 512
 * MB (YAKCC_READABLE_HEAP_MB). A cache only: what is lifted is the same either way.
 */
const LIFTED_NODES = Math.min(2_000_000, Math.floor(getHeapStatistics().heap_size_limit / 4 / 750));

function liftAtomUncached(source: string, options: LiftOptions): DucGraph {
  // A shaved fragment is not always a standalone statement: it may be an anonymous
  // function expression (`function (a, b) {…}`) or a bare function body (`{ … return }`).
  // We try the source as written first. Only when it does not parse do we try the
  // analysis forms in order (a named function, then a function body, then an
  // expression). Each form keeps the fragment's parameters as parameter-sources and
  // its returns as observations, so no influence edge is lost. The first form that
  // parses wins. If none parses, the error reported is for the source as written.
  const parsed = parseAtomSource(source);
  // An assignment to a `const` throws where it runs: refused, not read as a cell (#1667).
  const constant = constAssigned(parsed.file);
  if (constant !== undefined)
    throw new DucLiftError(`assignment to the constant ${constant}, which throws where it runs`, [
      `${constant} is declared const (or imported) and assigned`,
    ]);
  // A `let`, `const` or class read before its declaration has run throws there: refused, not read
  // as the outer binding of the same name (#2895).
  const early = deadZoneReference(parsed.file);
  if (early !== undefined)
    throw new DucLiftError(`${early} is read before its declaration, which throws where it runs`, [
      `${early} is a let, const or class referred to in its temporal dead zone`,
    ]);
  const file = normalizeJumps(parsed.file);
  // Names a target provides are platform primitives (D5); which target is checked by the closure check.
  const ambient = new Set(options.ambientGlobals ?? KNOWN_PRIMITIVES);
  const builder = new Lifter(ambient);
  builder.collectImports(file);
  builder.outerBindings(file, options.mutableOuter ?? []);
  builder.run(file);
  return builder.finish();
}

/**
 * The atom's source parsed: as written, or else the first analysis form that parses (a named
 * function, a function body, an expression). Throws DucLiftError when none parses.
 */
/** The functions in a statement, itself included: each makes a closure when it runs. */
function functionsWithin(node: Node): Node[] {
  const fns: Node[] = descendantsOfKinds(node, FUNCTION_LIKE_KINDS);
  if (isFunctionLikeNode(node)) fns.unshift(node);
  return fns;
}

/** The label prefix of a module statement's one result: the names it declares, and their values. */
export const DECLARES = "declares:";

/** The names a module statement's graph declares, in order, when it is one (#1290, #1292). */
/**
 * The label prefix of a fragment's one result when the fragment can return (#1297): its completion
 * record. The inputs are whether it returned, the value it returned, then its declared values, in
 * the order the label names them.
 */
export const COMPLETES = "completes:";

/** The two module names a completion's TypeScript form gives the returned flag and the value. */
export const RETURNED_NAME = "__yakccReturned";

/** Origins whose text is the source's name for the value (source-names.ts reads the same kinds). */
const NAMING_ORIGINS = new Set(["Parameter", "Capture", "LoopCarry", "LoopElement", "IfJoin"]);
export const RETURN_VALUE_NAME = "__yakccReturnValue";

/** A fragment's completion, when its one result is a completion record: the names it declares. */
export function completionOf(graph: {
  readonly nodes: readonly { readonly outputs: readonly string[]; readonly label?: string }[];
  readonly obs: readonly string[];
}): string[] | undefined {
  if (graph.obs.length !== 1) return undefined;
  const node = graph.nodes.find((n) => n.outputs.includes(graph.obs[0] as string));
  const label = node?.label;
  return label?.startsWith(COMPLETES) === true
    ? (JSON.parse(label.slice(COMPLETES.length)) as string[])
    : undefined;
}

export function declaredNamesOf(graph: {
  readonly nodes: readonly { readonly outputs: readonly string[]; readonly label?: string }[];
  readonly obs: readonly string[];
}): string[] | undefined {
  if (graph.obs.length !== 1) return undefined;
  const node = graph.nodes.find((n) => n.outputs.includes(graph.obs[0] as string));
  const label = node?.label;
  return label?.startsWith(DECLARES) === true
    ? (JSON.parse(label.slice(DECLARES.length)) as string[])
    : undefined;
}

export function parseAtomSource(source: string): { project: Project; file: SourceFile } {
  const forms = [source, ...wrapForms(source)];
  let file: SourceFile | undefined;
  let firstError: string[] = [];
  let project: Project | undefined;
  for (const [index, candidate] of forms.entries()) {
    // noLib + syntactic-only diagnostics: we never type-check (an unresolved name
    // is a diamond-source, not an error), so we skip loading lib.d.ts and the
    // semantic pass entirely. This is the difference between a fast lift and a
    // multi-second one under coverage instrumentation.
    const attempt = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { allowJs: false, noEmit: true, noLib: true, skipLibCheck: true },
    });
    let sf = attempt.createSourceFile("atom.ts", candidate, { scriptKind: ScriptKind.TS });
    // A fragment of an async function's body awaits at its top level: as a script, `await x` is a
    // call of a name `await`; as a module it is the await it means (#1297).
    if (
      /\bawait\b/.test(candidate) &&
      descendantsOfKind(sf, SyntaxKind.Identifier).some((id) => id.getText() === "await")
    ) {
      // An empty export list makes the file a module, and lifts to nothing.
      const asModule = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: { allowJs: false, noEmit: true, noLib: true, skipLibCheck: true },
      });
      const moduleFile = asModule.createSourceFile("atom.ts", `${candidate}\nexport {};`, {
        scriptKind: ScriptKind.TS,
      });
      if (asModule.getProgram().getSyntacticDiagnostics(moduleFile).length === 0) sf = moduleFile;
    }
    const diagnostics = sf.getProject().getProgram().getSyntacticDiagnostics(sf);
    if (diagnostics.length === 0) {
      project = sf.getProject();
      file = sf;
      // A fragment of a generator's body yields: outside a generator, `yield* g()` is a name
      // `yield` times g(), and `yield` is never a name in a module. It is the body of the
      // generator it was sliced from (#1330), async when it awaits too.
      const asName = descendantsOfKind(sf, SyntaxKind.Identifier).some(
        (id) => id.getText() === "yield" && isValueRead(id),
      );
      if (asName) {
        const generator = new Project({
          useInMemoryFileSystem: true,
          compilerOptions: { allowJs: false, noEmit: true, noLib: true, skipLibCheck: true },
        });
        const awaits = /\bawait\b/.test(source) ? "async " : "";
        const body = generator.createSourceFile(
          "atom.ts",
          `${awaits}function* __atom__() {\n${source}\n}`,
          { scriptKind: ScriptKind.TS },
        );
        if (generator.getProgram().getSyntacticDiagnostics(body).length === 0) {
          project = generator;
          file = body;
        }
      }
      break;
    }
    if (index === 0) {
      firstError = diagnostics.map((d) => {
        const msg = d.getMessageText();
        return typeof msg === "string" ? msg : msg.getMessageText();
      });
    }
  }
  if (project === undefined || file === undefined) {
    throw new DucLiftError(
      `TypeScript syntax error(s) in atom source: ${firstError[0] ?? "unknown"}`,
      firstError,
    );
  }

  return { project, file };
}

/** What an atom's source is, as a module sees it (#1290). */
export type AtomShape =
  | { readonly kind: "function"; readonly name?: string }
  | { readonly kind: "statement"; readonly names: readonly string[] };

/**
 * Whether an atom is a function or module statements, and for statements the names its graph
 * observes, in the graph's observation order: the exported names, then the names it declares.
 */
export function atomShape(source: string): AtomShape {
  const { file } = parseAtomSource(source);
  const primary = findPrimaryFunction(file);
  if (primary !== undefined) {
    const name = Node.isFunctionDeclaration(primary)
      ? primary.getName()
      : primary.getParentIfKind(SyntaxKind.VariableDeclaration)?.getName();
    // `__atom__` is the analysis form's name for an anonymous function, not the atom's.
    return name !== undefined && name !== "__atom__"
      ? { kind: "function", name }
      : { kind: "function" };
  }
  const names = exportedBindingNames(file);
  // A top-level `for (var …)` header a function captures is declared before its loop when lifted
  // (forVarDeclaredBefore), so its names are the statement's, as the lift declares them (#2128).
  const hoisted = forVarDeclaredBefore(file);
  const declared = moduleDeclaredNames(hoisted !== undefined ? parsedAlone(hoisted) : file);
  for (const name of declared) if (!names.includes(name)) names.push(name);
  return { kind: "statement", names };
}

/**
 * Jumps that cross a loop, rewritten to jumps that do not (#1276): a return inside an inner loop,
 * and a labelled break or continue of an outer loop, set a flag and break out of their own loop,
 * and after it `if (flag)` jumps again, one loop further out, until each jump is one of its own
 * loop's. A label whose jumps are all of its own loop is dropped. A jump with a switch between it
 * and its loop, or to a labelled block, is left as it is.
 */
function normalizeJumps(
  file: SourceFile,
  reparse: (text: string) => SourceFile = parsedAlone,
): SourceFile {
  let sf = file;
  for (let round = 0; round < 64; round++) {
    const text = enumsAsEmitted(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = unparenthesizedTargets(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = forHeadTargetsAsAssignments(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = dropUnreachable(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  const braced = braceLoopBodies(sf);
  if (braced !== undefined) sf = reparse(braced);
  const hoisted = forVarDeclaredBefore(sf);
  if (hoisted !== undefined) sf = reparse(hoisted);
  for (let round = 0; round < 64; round++) {
    const text = loopVarsDeclaredBefore(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = finallyJumpsInline(sf, round);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = tryContinuesThroughSwitch(sf, round);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = forHeadReboundInTry(sf, round);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = perPassForBinding(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = forUpdateAsTail(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = labeledBlockAsLoop(sf);
    if (text === undefined) break;
    sf = reparse(text);
  }
  for (let round = 0; round < 64; round++) {
    const text = nextJumpRewrite(sf, round);
    if (text === undefined) return sf;
    sf = reparse(text);
  }
  // Past those rounds, a labelled break out of several loops says which loop it leaves in one name,
  // tested once after each loop it leaves (ladderJumps). The jumps left then leave the same region
  // together, a round per level (#1517: raise-c's gotos of a Rust `match`, 44 labelled blocks deep,
  // took 1,809 rounds one jump at a time). Only lists that took more rounds lift these ways, so no
  // other graph changes.
  const ladder = ladderJumps(sf, 64);
  if (ladder !== undefined) sf = reparse(ladder);
  for (let round = 64; round < 64 + 512; round++) {
    const text = nextJumpRewrite(sf, round, true);
    if (text === undefined) return sf;
    sf = reparse(text);
  }
  return sf;
}

/**
 * Whether a scope between a node and `scope` (exclusive) declares `name`: a block's or a clause's
 * own declaration, a function's parameter, a loop header's or a catch clause's binding. A read of the
 * name from the node is that declaration's, not one in `scope`.
 */
function declaredBetween(node: Node, name: string, scope: Node | undefined): boolean {
  const declares = (st: Node): boolean =>
    Node.isVariableStatement(st)
      ? st.getDeclarations().some((d) => patternNames(d.getNameNode()).includes(name))
      : (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) && st.getName() === name;
  for (
    let p: Node | undefined = node.getParent();
    p !== undefined && p.compilerNode !== scope?.compilerNode;
    p = p.getParent()
  ) {
    if (Node.isBlock(p) || Node.isCaseClause(p) || Node.isDefaultClause(p)) {
      if (p.getStatements().some(declares)) return true;
    } else if (isFunctionLikeNode(p)) {
      if (
        (p as FunctionLike)
          .getParameters()
          .some((param) => patternNames(param.getNameNode()).includes(name))
      )
        return true;
    } else if (Node.isForStatement(p) || Node.isForOfStatement(p) || Node.isForInStatement(p)) {
      const init = p.getInitializer();
      if (
        init !== undefined &&
        Node.isVariableDeclarationList(init) &&
        init.getDeclarations().some((d) => patternNames(d.getNameNode()).includes(name))
      )
        return true;
    } else if (Node.isCatchClause(p)) {
      const v = p.getVariableDeclaration();
      if (v !== undefined && patternNames(v.getNameNode()).includes(name)) return true;
    }
  }
  return false;
}

/**
 * A loop's carried names in the order they are declared (#1292), not the order the loop first
 * assigns them: the emitted loop declares its carries, in order, just before it, and assigns each
 * where its next value is ready, so only the declarations' order is the same in both. A name with no
 * declaration in sight (a binding outside the atom) keeps its place after the declared ones.
 */
/**
 * The loop a synthetic function re-parses (testedInBody), by the function: a loop in it carries the
 * names the original's scopes declare, which the synthetic file cannot see (#2896, R3).
 */
const testedFrom = new WeakMap<Node, Node>();

function byDeclaration(loop: Node, names: readonly string[]): string[] {
  // Each scope out from the loop is read once, for every name still unplaced: a raised C function
  // declares thousands of names in its body, and its loops carry hundreds (#1517).
  const position = new Map<string, number>();
  const unplaced = new Set(names);
  // The first declaration of a name in a scope places it. Past a synthetic function, the walk goes
  // on in the original's file, whose declarations come before any in the synthetic one.
  let outside = 0;
  const place = (decls: Iterable<{ getNameNode(): Node; getStart(): number }>): void => {
    for (const d of decls) {
      for (const name of patternNames(d.getNameNode()))
        if (unplaced.has(name)) {
          unplaced.delete(name);
          position.set(name, d.getStart() - outside * 1e12);
        }
      if (unplaced.size === 0) return;
    }
  };
  for (
    let p: Node | undefined = loop.getParent();
    p !== undefined && unplaced.size > 0;
    p = p.getParent()
  ) {
    if (
      Node.isBlock(p) ||
      Node.isSourceFile(p) ||
      Node.isCaseClause(p) ||
      Node.isDefaultClause(p)
    ) {
      for (const st of p.getStatements()) {
        if (Node.isVariableStatement(st)) place(st.getDeclarations());
        if (unplaced.size === 0) break;
      }
    } else if (isFunctionLikeNode(p)) {
      place((p as FunctionLike).getParameters());
      const from = testedFrom.get(p);
      if (from === undefined) break;
      outside++;
      p = from;
    } else if (Node.isForStatement(p) || Node.isForOfStatement(p) || Node.isForInStatement(p)) {
      const init = p.getInitializer();
      if (init !== undefined && Node.isVariableDeclarationList(init)) place(init.getDeclarations());
    }
  }
  for (const name of unplaced) position.set(name, Number.POSITIVE_INFINITY);
  return [...names].sort(
    (a, b) =>
      (position.get(a) as number) - (position.get(b) as number) ||
      names.indexOf(a) - names.indexOf(b),
  );
}

/** A constructor's parameter properties: parameters with an accessibility or `readonly`. */
function parameterProperties(
  ctor: import("ts-morph").ConstructorDeclaration,
): import("ts-morph").ParameterDeclaration[] {
  return ctor
    .getParameters()
    .filter((p) => p.getScope() !== undefined || p.isReadonly() || p.hasOverrideKeyword());
}

/**
 * Whether a class extends another: its constructor is a derived one, whose receiver its `super(..)`
 * makes. An `implements` clause is a type, and makes nothing derived (#1292).
 */
function extendsSomething(
  cls: import("ts-morph").ClassDeclaration | import("ts-morph").ClassExpression,
): boolean {
  return cls.getHeritageClauses().some((h) => h.getToken() === SyntaxKind.ExtendsKeyword);
}

/** The innermost loop around a node, inside its own function. */
function ownLoop(n: Node): Node | undefined {
  for (let p: Node | undefined = n.getParent(); p !== undefined; p = p.getParent()) {
    if (isFunctionLikeNode(p)) return undefined;
    if (isLoopStatement(p)) return p;
  }
  return undefined;
}

/** The statement a jump labelled `name` leaves or continues, inside its own function. */
function labelTarget(j: Node, name: string): import("ts-morph").LabeledStatement | undefined {
  for (let p: Node | undefined = j.getParent(); p !== undefined; p = p.getParent()) {
    if (isFunctionLikeNode(p)) return undefined;
    if (Node.isLabeledStatement(p) && p.getLabel().getText() === name) return p;
  }
  return undefined;
}

/** The statement a label names, through any further labels on it. */
function labelled(l: import("ts-morph").LabeledStatement): Node {
  let st: Node = l.getStatement();
  while (Node.isLabeledStatement(st)) st = st.getStatement();
  return st;
}

/**
 * The atom's source with the statements that never run dropped, as the lifter reads it
 * (dropUnreachable): what a check of the source against the graph compares with (#1292).
 */
export function reachableSource(file: SourceFile): SourceFile {
  let sf = file;
  for (let round = 0; round < 64; round++) {
    const text = dropUnreachable(sf);
    if (text === undefined) break;
    sf = parsedAlone(text);
  }
  return sf;
}

/**
 * A rewrite of the atom's source, parsed as the only file of a project of its own. Overwritten in
 * the project of the source it rewrites, it made ts-morph forget each node of that source one by
 * one, and that was nearly all of the time a shave of a large module spent (#1368).
 */
/**
 * An `enum` or an instantiated `namespace` as TypeScript emits it (#1883): `var E; (function (E)
 * { E["A"] = "a"; E[E["B"] = 0] = "B"; })(E || (E = {}));`, the code that runs, a numeric
 * member's reverse mapping included. They were summarized as text, which a receiver refuses, and
 * the enum's name was then a name no atom declared. TypeScript's own emit of the one declaration
 * is exactly what runs, so nothing is guessed. A `const enum` is left as it was (TypeScript
 * inlines its uses, which this cannot see), and so is an ambient one (`declare`), which has no
 * code. The outermost declaration is lowered first, with what it holds. The text with one
 * declaration lowered, or undefined when there is none.
 */
function enumsAsEmitted(sf: SourceFile): string | undefined {
  const text = sf.getFullText();
  for (const node of descendantsOfKinds(sf, ENUM_OR_MODULE_KINDS)) {
    const isEnum = Node.isEnumDeclaration(node) && !node.isConstEnum();
    const isNamespace =
      Node.isModuleDeclaration(node) &&
      Node.isIdentifier(node.getNameNode()) &&
      node.getBody() !== undefined;
    if (!isEnum && !isNamespace) continue;
    if ((node as import("ts-morph").EnumDeclaration).hasDeclareKeyword()) continue;
    if (node.getAncestors().some((a) => Node.isModuleDeclaration(a) && a.hasDeclareKeyword()))
      continue;
    const declaration = text.slice(node.getStart(), node.getEnd());
    const emitted = ts
      .transpileModule(declaration, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        reportDiagnostics: false,
      })
      .outputText.replace(/^export \{\};\s*$/m, "")
      .trim();
    return `${text.slice(0, node.getStart())}${emitted}${text.slice(node.getEnd())}`;
  }
  return undefined;
}

function parsedAlone(text: string): SourceFile {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { allowJs: false, noEmit: true, noLib: true, skipLibCheck: true },
  });
  return project.createSourceFile("atom.ts", text, { scriptKind: ScriptKind.TS });
}

/**
 * The statements after a `return`, `throw`, `break` or `continue` in the same list (or a block or an
 * `if` every path through which ends in one, or a `switch` every path through which returns or
 * throws), which never run,
 * dropped (#1292): what the graph holds, and so what the emitter writes back. Left in, a write there
 * (`throw e; n--;`) makes `n` a binding the atom writes, which the emitted source does not. A function
 * declaration there is hoisted and stays; a `var` keeps its binding without its initializer. A list
 * whose dead statements declare a `let`, `const` or `class` (a binding of the block's, though never
 * initialized) is left as it is. The right side of a short-circuit its left literal decides (`0 && e`,
 * `true || e`, `1 ?? e`) never runs either, and the expression is that literal (#1368): a bundler
 * writes `0 && (module.exports = { .. })`, a list of names for a tool to read, none of them bound.
 * Undefined when nothing is dropped.
 */
function dropUnreachable(sf: SourceFile): string | undefined {
  const file = sf.compilerNode;
  // A block that holds a jump, and an if both of whose sides jump, end every path through them as
  // the jump does: the lifter drops what follows them too (a raised C function's trap after a block
  // that returns).
  // A statement every path through which returns or throws: it leaves the function.
  const leaves = (st: ts.Node): boolean =>
    ts.isReturnStatement(st) ||
    ts.isThrowStatement(st) ||
    (ts.isBlock(st) && st.statements.some(leaves)) ||
    (ts.isIfStatement(st) &&
      st.elseStatement !== undefined &&
      leaves(st.thenStatement) &&
      leaves(st.elseStatement)) ||
    (ts.isSwitchStatement(st) && switchLeaves(st));
  // A switch with a default, no break or continue of its own, whose last clause leaves the
  // function: each clause leaves it or falls into the next, so nothing after the switch runs (a
  // raised C function's trap after `switch (kind) { case 0: return a; .. default: return z; }`).
  const switchLeaves = (sw: ts.SwitchStatement): boolean => {
    const clauses = sw.caseBlock.clauses;
    const last = clauses[clauses.length - 1];
    if (last === undefined || !clauses.some((c) => ts.isDefaultClause(c))) return false;
    // (A break, plain or labelled, or a continue anywhere inside, but for those of a loop, a
    // switch or a function nested in it: one may leave the switch for what follows it.)
    let escapes = false;
    const scan = (n: ts.Node, nested: boolean): void => {
      if (escapes) return;
      if (ts.isFunctionLike(n)) return;
      if (ts.isBreakStatement(n) || ts.isContinueStatement(n)) {
        if (!nested || n.label !== undefined) escapes = true;
        return;
      }
      const inner =
        nested ||
        ts.isSwitchStatement(n) ||
        ts.isForStatement(n) ||
        ts.isForOfStatement(n) ||
        ts.isForInStatement(n) ||
        ts.isWhileStatement(n) ||
        ts.isDoStatement(n);
      ts.forEachChild(n, (c) => scan(c, inner));
    };
    for (const c of clauses) for (const st of c.statements) scan(st, false);
    return !escapes && last.statements.some(leaves);
  };
  const jump = (st: ts.Node): boolean =>
    ts.isReturnStatement(st) ||
    ts.isThrowStatement(st) ||
    ts.isBreakStatement(st) ||
    ts.isContinueStatement(st) ||
    (ts.isBlock(st) && st.statements.some(jump)) ||
    (ts.isIfStatement(st) &&
      st.elseStatement !== undefined &&
      jump(st.thenStatement) &&
      jump(st.elseStatement)) ||
    (ts.isSwitchStatement(st) && switchLeaves(st));
  const edits: { start: number; end: number; text: string }[] = [];
  // The lists are found on the compiler's nodes, and only a list with dead statements is read as
  // ts-morph's: wrapping every node of each source the slicer lifts cost more than lifting it (#1368).
  const lists: (readonly ts.Statement[])[] = [file.statements];
  forEachCompilerDescendant(file, (n) => {
    if (ts.isBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n)) lists.push(n.statements);
    if (ts.isBinaryExpression(n) && decidedByLeft(n))
      edits.push({ start: n.getStart(file), end: n.getEnd(), text: n.left.getText(file) });
  });
  for (const list of lists) {
    const at = list.findIndex(jump);
    if (at === -1 || at === list.length - 1) continue;
    const dead = list.slice(at + 1).map((st) => wrappedNode(sf, st));
    const binds = dead.some(
      (st) =>
        Node.isClassDeclaration(st) ||
        (Node.isVariableStatement(st) && st.getDeclarationKind() !== VariableDeclarationKind.Var),
    );
    if (binds) continue;
    const kept = dead.flatMap((st) => {
      if (Node.isFunctionDeclaration(st)) return [st.getText()];
      if (Node.isVariableStatement(st))
        return [
          `var ${st
            .getDeclarations()
            .flatMap((d) => patternNames(d.getNameNode()))
            .join(", ")};`,
        ];
      return [];
    });
    edits.push({
      start: dead[0]?.getStart() ?? 0,
      end: dead[dead.length - 1]?.getEnd() ?? 0,
      text: kept.join(" "),
    });
  }
  if (edits.length === 0) return undefined;
  // Outermost first: a nested list's edit inside a dropped range goes with it.
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  const outer: typeof edits = [];
  for (const e of edits) {
    const last = outer[outer.length - 1];
    if (last !== undefined && e.start < last.end) continue;
    outer.push(e);
  }
  let text = sf.getFullText();
  for (const e of outer.reverse()) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  return text;
}

/**
 * Every loop body that is one statement, written as a block (`for (..) return x;` is
 * `for (..) { return x; }`): the same loop, whose body the jump rewrites and the lifter take as a
 * block (#1368). Undefined when every body is one already.
 */
function braceLoopBodies(sf: SourceFile): string | undefined {
  const file = sf.compilerNode;
  const bodies: ts.Statement[] = [];
  forEachCompilerDescendant(file, (n) => {
    if (
      (ts.isForStatement(n) ||
        ts.isForOfStatement(n) ||
        ts.isForInStatement(n) ||
        ts.isWhileStatement(n) ||
        ts.isDoStatement(n)) &&
      !ts.isBlock(n.statement)
    )
      bodies.push(n.statement);
  });
  if (bodies.length === 0) return undefined;
  const edits = bodies.flatMap((b) => [
    { at: b.getStart(file), text: "{ " },
    { at: b.getEnd(), text: " }" },
  ]);
  // From the end, so earlier positions hold; at one position, a close before an open.
  edits.sort((a, b) => b.at - a.at || (a.text === "{ " ? 1 : -1));
  let text = sf.getFullText();
  for (const e of edits) text = text.slice(0, e.at) + e.text + text.slice(e.at);
  return text;
}

/**
 * A for-in or for-of header's name that a try statement in the body assigns (#2128: glob's
 * `for (var p in matchset) { try { p = self._makeAbs(p); … } catch (er) { … } }`): the try's block,
 * lowered as a closure, would rebind the loop's own binding, which the graph does not hold in a
 * cell. The header binds a name of its own, and the body starts by assigning it to the name, which
 * is then an ordinary binding the try writes: `for (var p in o) S` is `var p; for (var $fhN in o)
 * { p = $fhN; S }`, and a `let` header's is the body's own `let p = $fhN;`, each pass's, as the
 * header's was. One loop per call, outermost first. Undefined when no loop needs it.
 */
function forHeadReboundInTry(sf: SourceFile, round: number): string | undefined {
  const text = sf.getFullText();
  const opaque = (n: Node) =>
    isFunctionLikeNode(n) || Node.isClassDeclaration(n) || Node.isClassExpression(n);
  const loops = [
    ...descendantsOfKind(sf, SyntaxKind.ForInStatement),
    ...descendantsOfKind(sf, SyntaxKind.ForOfStatement),
  ].sort((a, b) => a.getStart() - b.getStart());
  for (const loop of loops) {
    const init = loop.getInitializer();
    if (!Node.isVariableDeclarationList(init)) continue;
    const [decl, ...more] = init.getDeclarations();
    if (decl === undefined || more.length > 0 || !Node.isIdentifier(decl.getNameNode())) continue;
    const kind = init.getDeclarationKind();
    if (kind === VariableDeclarationKind.Const) continue;
    const name = decl.getName();
    const body = loop.getStatement();
    // An assignment of the name (`=`, a compound `+=`, `++`, `--`) inside a try's block or handler in
    // the body, not inside a function nested in it or a declaration of its own.
    const assigned = body.getDescendantsOfKind(SyntaxKind.Identifier).some((id) => {
      if (id.getText() !== name) return false;
      const parent = id.getParent();
      const written =
        (Node.isBinaryExpression(parent) &&
          parent.getLeft() === id &&
          parent.getOperatorToken().getKind() >= SyntaxKind.FirstAssignment &&
          parent.getOperatorToken().getKind() <= SyntaxKind.LastAssignment) ||
        ((Node.isPrefixUnaryExpression(parent) || Node.isPostfixUnaryExpression(parent)) &&
          [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(
            parent.getOperatorToken(),
          ));
      if (!written) return false;
      const t = id.getFirstAncestor((a) => Node.isTryStatement(a) || opaque(a) || a === body);
      return (
        t !== undefined &&
        Node.isTryStatement(t) &&
        t.getFinallyBlock()?.containsRange(id.getPos(), id.getEnd()) !== true
      );
    });
    if (!assigned) continue;
    const fresh = `$fh${round}`;
    const edits: { from: number; to: number; text: string }[] = [
      { from: decl.getNameNode().getStart(), to: decl.getNameNode().getEnd(), text: fresh },
    ];
    const enter =
      kind === VariableDeclarationKind.Let ? `let ${name} = ${fresh};` : `${name} = ${fresh};`;
    if (Node.isBlock(body))
      edits.push({ from: body.getStart() + 1, to: body.getStart() + 1, text: ` ${enter}` });
    else {
      edits.push({ from: body.getStart(), to: body.getStart(), text: `{ ${enter} ` });
      edits.push({ from: body.getEnd(), to: body.getEnd(), text: " }" });
    }
    if (kind === VariableDeclarationKind.Var) {
      let statement: Node = loop;
      while (Node.isLabeledStatement(statement.getParent()))
        statement = statement.getParentOrThrow();
      const parent = statement.getParent();
      const inList =
        parent !== undefined &&
        (Node.isBlock(parent) ||
          Node.isSourceFile(parent) ||
          Node.isCaseClause(parent) ||
          Node.isDefaultClause(parent) ||
          Node.isModuleBlock(parent));
      edits.push({
        from: statement.getStart(),
        to: statement.getStart(),
        text: inList ? `var ${name}; ` : `{ var ${name}; `,
      });
      if (!inList) edits.push({ from: statement.getEnd(), to: statement.getEnd(), text: " }" });
    }
    let out = text;
    for (const e of edits.sort((a, b) => b.from - a.from || b.to - a.to))
      out = out.slice(0, e.from) + e.text + out.slice(e.to);
    return out;
  }
  return undefined;
}

/**
 * A `continue` that leaves a try statement's block or handler and crosses a switch to reach its
 * loop (#2128: minimatch's `case ']': … try { RegExp(…) } catch (er) { …; continue }`), which the
 * try's lowering does not carry, is taken after the try: in the try, it records which jump and
 * breaks out of a labelled block around the block or the handler, and after the try statement
 * `if ($tcN === k) continue L;` makes it. The same program: nothing between the jump and the end of
 * the try runs either way, and a finally runs before the jump, as it does when the jump leaves it.
 * One try statement per call, outermost first. Undefined when no try needs it.
 */
function tryContinuesThroughSwitch(sf: SourceFile, round: number): string | undefined {
  const text = sf.getFullText();
  const isLoop = (n: Node) =>
    Node.isForStatement(n) ||
    Node.isForInStatement(n) ||
    Node.isForOfStatement(n) ||
    Node.isWhileStatement(n) ||
    Node.isDoStatement(n);
  const opaque = (n: Node) =>
    isFunctionLikeNode(n) || Node.isClassDeclaration(n) || Node.isClassExpression(n);
  // The loop a continue continues: its label's, or the nearest loop around it.
  const targetOf = (c: Node): Node | undefined => {
    const label = (c as Node & { getLabel(): Node | undefined }).getLabel()?.getText();
    for (let a = c.getParent(); a !== undefined && !opaque(a); a = a.getParent()) {
      if (
        label === undefined
          ? isLoop(a)
          : Node.isLabeledStatement(a) && a.getLabel().getText() === label
      )
        return label === undefined ? a : (a as LabeledStatement).getStatement();
    }
    return undefined;
  };
  for (const t of descendantsOfKind(sf, SyntaxKind.TryStatement)) {
    const parts = [t.getTryBlock(), t.getCatchClause()?.getBlock()].filter(
      (b): b is NonNullable<typeof b> => b !== undefined,
    );
    // The continues leaving it whose loop is past a switch around the try.
    const leaving = parts.map((part) =>
      descendantsOfKind(part, SyntaxKind.ContinueStatement).filter((c) => {
        if (c.getFirstAncestor((a) => opaque(a) && a.getStart() >= part.getStart()) !== undefined)
          return false;
        const loop = targetOf(c);
        if (loop === undefined || loop.getStart() >= t.getStart()) return false;
        return (
          t.getFirstAncestor(
            (a) =>
              Node.isSwitchStatement(a) &&
              a.getStart() > loop.getStart() &&
              a.getEnd() <= loop.getEnd(),
          ) !== undefined
        );
      }),
    );
    if (leaving.every((l) => l.length === 0)) continue;
    const flag = `$tc${round}`;
    const jumps: string[] = [];
    const codeOf = (c: Node): number => {
      const jump = c.getText().replace(/;$/, "");
      if (!jumps.includes(jump)) jumps.push(jump);
      return jumps.indexOf(jump) + 1;
    };
    const edits: { from: number; to: number; text: string }[] = [];
    parts.forEach((part, k) => {
      const label = `$tl${round}_${k}`;
      for (const c of leaving[k] ?? [])
        edits.push({
          from: c.getStart(),
          to: c.getEnd(),
          text: `{ ${flag} = ${codeOf(c)}; break ${label}; }`,
        });
      edits.push({ from: part.getStart() + 1, to: part.getStart() + 1, text: ` ${label}: {` });
      edits.push({ from: part.getEnd() - 1, to: part.getEnd() - 1, text: "} " });
    });
    const after = jumps.map((j, i) => `if (${flag} === ${i + 1}) ${j};`).join(" ");
    edits.push({ from: t.getStart(), to: t.getStart(), text: `{ let ${flag} = 0; ` });
    edits.push({ from: t.getEnd(), to: t.getEnd(), text: ` ${after} }` });
    let out = text;
    for (const e of edits.sort((a, b) => b.from - a.from || b.to - a.to))
      out = out.slice(0, e.from) + e.text + out.slice(e.to);
    return out;
  }
  return undefined;
}

/**
 * A `finally` that jumps out of itself (#2128: rimraf's `do { try { … return ret } finally { if
 * (threw) continue } } while (true)`) overrides whatever completion its try and catch had. A
 * `continue` there cancels a pending throw or return. The try primitive keeps no completion of a
 * `finally`, so the statement is written as the program it is, with the `finally` inline after a
 * try that keeps the completion:
 * `{ let $c = 0, $v; try { try { $a: { A' } } catch (e) { $b: { C' } } } catch ($e) { $c = 4; $v = $e; }
 * F if ($c === 4) throw $v; if ($c === 1) return $v; if ($c === 2) break; if ($c === 3) continue; }`,
 * where in A' and C' a return is `{ $c = 1; $v = (x); break $a; }` and a break or continue that
 * leaves the statement is `{ $c = 2; break $a; }` or `{ $c = 3; break $a; }`. F then runs after any
 * completion, a jump of its own overrides it, and otherwise the kept one resumes, as JavaScript's
 * rule is. A try whose `finally` does not jump out of itself, or whose try or catch block has a
 * labelled jump leaving it, is left as it is. One statement a round.
 */
function finallyJumpsInline(sf: SourceFile, round: number): string | undefined {
  const text = sf.getFullText();
  const ownJumps = (block: Node): Node[] =>
    [
      ...descendantsOfKind(block, SyntaxKind.BreakStatement),
      ...descendantsOfKind(block, SyntaxKind.ContinueStatement),
      ...descendantsOfKind(block, SyntaxKind.ReturnStatement),
    ].filter((j) => !isInsideNestedFunction(j, block));
  const inside = (target: Node | undefined, block: Node): boolean =>
    target?.getAncestors().some((a) => a.compilerNode === block.compilerNode) === true;
  // A jump that leaves `block`: a return, or a break or continue whose target is outside it.
  const leaving = (j: Node, block: Node): boolean => {
    if (Node.isReturnStatement(j)) return true;
    const label = (j as import("ts-morph").BreakStatement).getLabel()?.getText();
    const target =
      label !== undefined
        ? labelTarget(j, label)
        : Node.isBreakStatement(j)
          ? breakTarget(j)
          : j.getAncestors().find((a) => isLoopStatement(a));
    return !inside(target, block);
  };
  for (const t of descendantsOfKind(sf, SyntaxKind.TryStatement)) {
    const finalizer = t.getFinallyBlock();
    if (finalizer === undefined) continue;
    if (!ownJumps(finalizer).some((j) => leaving(j, finalizer))) continue;
    const handler = t.getCatchClause();
    const blocks = [t.getTryBlock(), ...(handler !== undefined ? [handler.getBlock()] : [])];
    const out = blocks.flatMap((b) => ownJumps(b).filter((j) => leaving(j, b)));
    if (out.some((j) => (j as import("ts-morph").BreakStatement).getLabel?.() !== undefined))
      continue;
    const n = `${round}`;
    const [c, v, e] = [`$fc${n}`, `$fv${n}`, `$fe${n}`];
    const rewritten = (block: import("ts-morph").Block, label: string): string => {
      const start = block.getStart() + 1;
      const end = block.getEnd() - 1;
      const edits = out
        .filter((j) => j.getStart() >= start && j.getEnd() <= end)
        .map((j) => {
          const expr = Node.isReturnStatement(j) ? j.getExpression() : undefined;
          const set = Node.isReturnStatement(j)
            ? `${c} = 1; ${v} = (${expr?.getText() ?? "undefined"});`
            : `${c} = ${Node.isBreakStatement(j) ? 2 : 3};`;
          return { from: j.getStart(), to: j.getEnd(), text: `{ ${set} break ${label}; }` };
        })
        .sort((a, b) => b.from - a.from);
      let body = text.slice(start, end);
      for (const x of edits)
        body = `${body.slice(0, x.from - start)}${x.text}${body.slice(x.to - start)}`;
      return `${label}: {${body}}`;
    };
    const tried = rewritten(t.getTryBlock(), `$fa${n}`);
    const inner =
      handler !== undefined
        ? `try { ${tried} } catch${handler.getVariableDeclaration() !== undefined ? ` (${handler.getVariableDeclaration()?.getText()})` : ""} { ${rewritten(handler.getBlock(), `$fb${n}`)} }`
        : tried;
    const resume = [
      `if (${c} === 4) throw ${v};`,
      ...(out.some((j) => Node.isReturnStatement(j)) ? [`if (${c} === 1) return ${v};`] : []),
      ...(out.some((j) => Node.isBreakStatement(j)) ? [`if (${c} === 2) break;`] : []),
      ...(out.some((j) => Node.isContinueStatement(j)) ? [`if (${c} === 3) continue;`] : []),
    ].join(" ");
    const replacement = `{ let ${c} = 0, ${v}; try { ${inner} } catch (${e}) { ${c} = 4; ${v} = ${e}; } ${finalizer.getText()} ${resume} }`;
    return text.slice(0, t.getStart()) + replacement + text.slice(t.getEnd());
  }
  return undefined;
}

/**
 * A `var` a `for` header declares, which a function in its scope reads (#2128: babel-traverse's
 * `for (var _iterator = …, _isArray = …, _i = 0; ;)` read by `var _loop2 = function () { … }`), is
 * declared before the loop: `for (var a = e; c; u) S` is `var a = e; for (; c; u) S`, the same
 * program, since a `var` is the function's, not the loop's. The loop's carries then do not hold the
 * name, and the function reads the scope's binding, as it reads any `var` it captures. A loop at
 * a file's top level is declared before too, whatever reads it: its names are the module's, which
 * the statement declares and a later statement reads (`for (var i = 0, len = …; …)`, then `i`).
 * Any other loop no function reads the names of is left as it is.
 */
function forVarDeclaredBefore(sf: SourceFile): string | undefined {
  const text = sf.getFullText();
  const edits: { from: number; to: number; text: string }[] = [];
  for (const loop of descendantsOfKind(sf, SyntaxKind.ForStatement)) {
    const init = loop.getInitializer();
    if (init === undefined || !Node.isVariableDeclarationList(init)) continue;
    if (init.getDeclarationKind() !== "var") continue;
    const names = new Set(init.getDeclarations().flatMap((d) => patternNames(d.getNameNode())));
    // The scope `var` binds in: the nearest function around the loop, or the file.
    const scope: Node = loop.getFirstAncestor((a) => isFunctionLikeNode(a)) ?? sf;
    const captured = descendantsOfKinds(scope, FUNCTION_OR_STATIC_BLOCK_KINDS).some((fn) =>
      fn.getDescendantsOfKind(SyntaxKind.Identifier).some((id) => names.has(id.getText())),
    );
    // The statement it is, past its labels, and whether a statement can stand before it there.
    let statement: Node = loop;
    while (Node.isLabeledStatement(statement.getParent())) statement = statement.getParentOrThrow();
    const parent = statement.getParent();
    if (!captured && !(parent !== undefined && Node.isSourceFile(parent))) continue;
    const inList =
      parent !== undefined &&
      (Node.isBlock(parent) ||
        Node.isSourceFile(parent) ||
        Node.isCaseClause(parent) ||
        Node.isDefaultClause(parent) ||
        Node.isModuleBlock(parent));
    const declaration = `${init.getText()};`;
    edits.push({ from: init.getStart(), to: init.getEnd(), text: "" });
    if (inList)
      edits.push({ from: statement.getStart(), to: statement.getStart(), text: `${declaration} ` });
    else {
      edits.push({
        from: statement.getStart(),
        to: statement.getStart(),
        text: `{ ${declaration} `,
      });
      edits.push({ from: statement.getEnd(), to: statement.getEnd(), text: " }" });
    }
  }
  if (edits.length === 0) return undefined;
  let out = text;
  for (const e of edits.sort((a, b) => b.from - a.from || b.to - a.to))
    out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

/**
 * A `var` a loop's body declares is the function's, not the pass's (#2128: the `private` package's
 * `do var uniqueKey = …; while (hasOwn.call(uniqueKeys, uniqueKey)); return uniqueKeys[uniqueKey]
 * = uniqueKey;`). Where something reads it outside the body (after the loop, or in the loop's own
 * condition, update or header), from a function, or in the body before it is declared, it is
 * declared before the loop and its declarations in the body are assignments: `while (c) var a = e;`
 * is `var a; while (c) a = e;`, the same program. The lifted loop then carries it, as it carries
 * any binding declared before it. One loop per call, outermost first; a loop whose body binds such a
 * name by a destructuring pattern is left as it is. Undefined when no loop needs it.
 */
function loopVarsDeclaredBefore(sf: SourceFile): string | undefined {
  const text = sf.getFullText();
  const isLoop = (n: Node) =>
    Node.isForStatement(n) ||
    Node.isForInStatement(n) ||
    Node.isForOfStatement(n) ||
    Node.isWhileStatement(n) ||
    Node.isDoStatement(n);
  const opaque = (n: Node) =>
    isFunctionLikeNode(n) || Node.isClassDeclaration(n) || Node.isClassExpression(n);
  // The `var` statements of a body, not inside a function or class nested in it.
  const varStatements = (body: Node): VariableStatement[] => {
    const out: VariableStatement[] = [];
    const visit = (n: Node): void => {
      if (opaque(n)) return;
      if (Node.isVariableStatement(n) && n.getDeclarationKind() === VariableDeclarationKind.Var)
        out.push(n);
      n.forEachChild(visit);
    };
    visit(body);
    return out;
  };
  // Whether an identifier reads or writes a binding (not a property's or a declaration's name).
  const isReference = (id: Node): boolean => {
    const parent = id.getParent();
    if (parent === undefined) return false;
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return false;
    if (
      (Node.isPropertyAssignment(parent) ||
        Node.isMethodDeclaration(parent) ||
        Node.isPropertyDeclaration(parent) ||
        Node.isGetAccessorDeclaration(parent) ||
        Node.isSetAccessorDeclaration(parent)) &&
      parent.getNameNode() === id
    )
      return false;
    if (
      (Node.isVariableDeclaration(parent) || Node.isBindingElement(parent)) &&
      parent.getNameNode() === id
    )
      return false;
    if (
      Node.isLabeledStatement(parent) ||
      Node.isBreakStatement(parent) ||
      Node.isContinueStatement(parent)
    )
      return false;
    return true;
  };
  for (const loop of descendantsOfKinds(sf, LOOP_KINDS)) {
    const body = (loop as Node & { getStatement(): Node }).getStatement();
    const statements = varStatements(body);
    if (statements.length === 0) continue;
    const declarations = statements.flatMap((st) => st.getDeclarations());
    if (declarations.some((d) => !Node.isIdentifier(d.getNameNode()))) continue;
    const names = new Set(declarations.map((d) => d.getName()));
    const firstAt = new Map<string, number>();
    for (const d of declarations)
      if (!firstAt.has(d.getName())) firstAt.set(d.getName(), d.getStart());
    const scope: Node = loop.getFirstAncestor((a) => isFunctionLikeNode(a)) ?? sf;
    const bodyFrom = body.getStart();
    const bodyTo = body.getEnd();
    const needed = descendantsOfKind(scope, SyntaxKind.Identifier).some((id) => {
      const name = id.getText();
      if (!names.has(name) || !isReference(id)) return false;
      const at = id.getStart();
      if (at < bodyFrom || at >= bodyTo) return true;
      if (at < (firstAt.get(name) ?? at)) return true;
      const fn = id.getFirstAncestor((a) => opaque(a));
      return fn !== undefined && fn.getStart() >= bodyFrom && fn.getEnd() <= bodyTo;
    });
    if (!needed) continue;
    const edits: { from: number; to: number; text: string }[] = [];
    for (const st of statements) {
      const assigned = st.getDeclarations().flatMap((d) => {
        const init = d.getInitializer();
        return init !== undefined ? [`${d.getName()} = ${init.getText()}`] : [];
      });
      edits.push({
        from: st.getStart(),
        to: st.getEnd(),
        text: assigned.length > 0 ? `${assigned.join(", ")};` : ";",
      });
    }
    let statement: Node = loop;
    while (Node.isLabeledStatement(statement.getParent())) statement = statement.getParentOrThrow();
    const parent = statement.getParent();
    const inList =
      parent !== undefined &&
      (Node.isBlock(parent) ||
        Node.isSourceFile(parent) ||
        Node.isCaseClause(parent) ||
        Node.isDefaultClause(parent) ||
        Node.isModuleBlock(parent));
    const declaration = `var ${[...names].join(", ")};`;
    edits.push({
      from: statement.getStart(),
      to: statement.getStart(),
      text: inList ? `${declaration} ` : `{ ${declaration} `,
    });
    if (!inList) edits.push({ from: statement.getEnd(), to: statement.getEnd(), text: " }" });
    let out = text;
    for (const e of edits.sort((a, b) => b.from - a.from || b.to - a.to))
      out = out.slice(0, e.from) + e.text + out.slice(e.to);
    return out;
  }
  return undefined;
}

/**
 * A `for` header's `let` that something nested in the body rebinds (a closure, or a try statement's
 * block, which is one once lowered), written as a binding of the body's own, copied from the header's
 * at the start of each pass and back at its end and at each `continue` (#1292):
 * `for (let a = 0; c(a); a++) { B }` is `for (let a$1 = 0; c(a$1); a$1++) { let a = a$1; B a$1 = a; }`.
 * That is JavaScript's own rule (each pass has its binding, copied into the next before the update),
 * and the body's `let` is a cell made each pass, as any other block's is. A header whose initializer,
 * condition or update holds a function, or a body that declares the name itself, is left as it is.
 * Undefined when no header needs it.
 */
function perPassForBinding(sf: SourceFile): string | undefined {
  const text = sf.getFullText();
  for (const loop of descendantsOfKind(sf, SyntaxKind.ForStatement)) {
    const init = loop.getInitializer();
    const body = loop.getStatement();
    if (
      init === undefined ||
      !Node.isVariableDeclarationList(init) ||
      init.getDeclarationKind() !== "let" ||
      !Node.isBlock(body)
    )
      continue;
    const header: Node[] = [init];
    for (const part of [loop.getCondition(), loop.getIncrementor()])
      if (part !== undefined) header.push(part);
    if (header.some((n) => descendantsOfKinds(n, FUNCTION_OR_CLASS_EXPRESSION_KINDS).length > 0))
      continue;
    const nested = descendantsOfKinds(body, NESTED_SCOPE_KINDS).filter(
      (d) => !Node.isBlock(d) || Node.isTryStatement(d.getParent()),
    );
    if (nested.length === 0) continue;
    const ownDeclared = new Set(
      body
        .getStatements()
        .flatMap((st) =>
          Node.isVariableStatement(st)
            ? st.getDeclarations().flatMap((d) => patternNames(d.getNameNode()))
            : (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) &&
                st.getName() !== undefined
              ? [st.getName() as string]
              : [],
        ),
    );
    const names = init
      .getDeclarations()
      .map((d) => d.getNameNode())
      .filter((n) => Node.isIdentifier(n))
      .map((n) => n.getText())
      .filter(
        (name) =>
          !ownDeclared.has(name) &&
          (nested.some((fn) =>
            assignmentTargetsOf(fn).some((t) =>
              targetNames(t).some(
                (id) => id.getText() === name && !declaredBetween(id, name, loop),
              ),
            ),
          ) ||
            // Or a closure reads it and the body itself reassigns it (#1370, onnxruntime-web's
            // `e--` after a closure captured `e`): the closure sees the pass's binding, not a copy.
            (nested.some((fn) =>
              descendantsOfKind(fn, SyntaxKind.Identifier).some(
                (id) =>
                  id.getText() === name && isValueRead(id) && !declaredBetween(id, name, loop),
              ),
            ) &&
              assignmentTargetsOf(body).some((t) =>
                targetNames(t).some(
                  (id) =>
                    id.getText() === name &&
                    !declaredBetween(id, name, loop) &&
                    !nested.some((fn) =>
                      id.getAncestors().some((a) => a.compilerNode === fn.compilerNode),
                    ),
                ),
              ))),
      );
    if (names.length === 0) continue;
    const fresh = new Map<string, string>();
    for (const name of names) {
      let n = 1;
      while (text.includes(`${name}$${n}`)) n++;
      fresh.set(name, `${name}$${n}`);
    }
    // The header's references, renamed: its declarations, and the names its expressions use.
    const edits: { from: number; to: number; text: string }[] = [];
    let shorthand = false;
    for (const part of header) {
      for (const id of [
        ...(Node.isIdentifier(part) ? [part] : []),
        ...descendantsOfKind(part, SyntaxKind.Identifier),
      ]) {
        const to = fresh.get(id.getText());
        if (to === undefined) continue;
        const parent = id.getParent();
        if (Node.isShorthandPropertyAssignment(parent)) shorthand = true;
        if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
        if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) continue;
        edits.push({ from: id.getStart(), to: id.getEnd(), text: to });
      }
    }
    if (shorthand) continue;
    const copyBack = names.map((name) => `${fresh.get(name)} = ${name};`).join(" ");
    for (const j of descendantsOfKind(body, SyntaxKind.ContinueStatement)) {
      const label = j.getLabel()?.getText();
      const target =
        label === undefined
          ? ownLoop(j)
          : (() => {
              const l = labelTarget(j, label);
              return l === undefined ? undefined : labelled(l);
            })();
      if (target?.compilerNode !== loop.compilerNode) continue;
      edits.push({ from: j.getStart(), to: j.getEnd(), text: `{ ${copyBack} ${j.getText()} }` });
    }
    const open = body.getStart() + 1;
    const close = body.getEnd() - 1;
    edits.push({
      from: open,
      to: open,
      text: ` ${names.map((name) => `let ${name} = ${fresh.get(name)};`).join(" ")}`,
    });
    edits.push({ from: close, to: close, text: ` ${copyBack} ` });
    edits.sort((a, b) => b.from - a.from);
    let out = text;
    for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
    return out;
  }
  return undefined;
}

/**
 * A `for` loop with a `continue` of its own, written with its update as the body's last statement
 * and before each such `continue` (#1292): `for (i = 0; c; i++) { if (a) continue; B }` is
 * `for (i = 0; c; ) { if (a) { i++; continue; } B i++; }`. That is when JavaScript runs it, and it
 * is how a loop with no `continue` is lifted already (the update is its body's tail): a loop
 * emitted from either is a `while` whose body ends with the update, which lifts the same. A loop
 * whose body or update holds a function or class is left as it is. Undefined when no loop needs it.
 */
function forUpdateAsTail(sf: SourceFile): string | undefined {
  const text = sf.getFullText();
  // Every loop at once (#1361): no loop's rewrite changes whether another needs one, and their edits
  // are apart, so one round gives what a round per loop gave. A round per loop reparsed the whole
  // source for each, and stopped at 64 (the TypeScript compiler's bundle has more).
  const loops: Node[] = [];
  const continues: Node[] = [];
  forEachCompilerDescendant(sf.compilerNode, (n) => {
    if (n.kind === SyntaxKind.ForStatement) loops.push(wrappedNode(sf, n));
    else if (n.kind === SyntaxKind.ContinueStatement) continues.push(wrappedNode(sf, n));
  });
  // Each continue under the loop it continues, found once.
  const ownContinues = new Map<ts.Node, Node[]>();
  for (const j of continues) {
    const label = (j as import("ts-morph").ContinueStatement).getLabel()?.getText();
    const target =
      label === undefined
        ? ownLoop(j)
        : (() => {
            const l = labelTarget(j, label);
            return l === undefined ? undefined : labelled(l);
          })();
    if (target === undefined) continue;
    const list = ownContinues.get(target.compilerNode);
    if (list === undefined) ownContinues.set(target.compilerNode, [j]);
    else list.push(j);
  }
  const edits: { from: number; to: number; text: string }[] = [];
  for (const node of loops) {
    const loop = node as import("ts-morph").ForStatement;
    const update = loop.getIncrementor();
    const body = loop.getStatement();
    if (update === undefined || !Node.isBlock(body)) continue;
    // A closure in the body holds its pass's bindings: the update writes the next pass's copy, so it
    // stays in the header (the closure would see it otherwise). So does one in the update.
    if (holdsClosure(update) || holdsClosure(body)) continue;
    const own = ownContinues.get(loop.compilerNode) ?? [];
    if (own.length === 0) continue;
    // A continue inside a try is a completion of the closures the try lowers to, which then
    // continues the loop itself (#1330): the update written there would be a closure's write of the
    // loop's binding. It stays in the header.
    const inTry = (j: Node): boolean => {
      for (let p = j.getParent(); p !== undefined && p !== loop; p = p.getParent())
        if (Node.isTryStatement(p)) return true;
      return false;
    };
    if (own.some(inTry)) continue;
    const step = `${update.getText()};`;
    edits.push(
      // The header's update goes, with the space before it: `for (a; b; c)` is `for (a; b; )`.
      { from: update.getStart(), to: update.getEnd(), text: "" },
      ...own.map((j) => ({
        from: j.getStart(),
        to: j.getEnd(),
        text: `{ ${step} ${j.getText()} }`,
      })),
      { from: body.getEnd() - 1, to: body.getEnd() - 1, text: ` ${step} ` },
    );
  }
  if (edits.length === 0) return undefined;
  // Last first; at one place, an insertion after the replacement that ends there.
  edits.sort((a, b) => b.from - a.from || b.to - a.to);
  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

/** Whether a function or class is written under a node, read from the compiler's nodes. */
function holdsClosure(node: Node): boolean {
  let found = false;
  forEachCompilerDescendant(node.compilerNode, (d) => {
    if (
      !found &&
      (ts.isFunctionDeclaration(d) ||
        ts.isFunctionExpression(d) ||
        ts.isArrowFunction(d) ||
        ts.isMethodDeclaration(d) ||
        ts.isConstructorDeclaration(d) ||
        ts.isGetAccessorDeclaration(d) ||
        ts.isSetAccessorDeclaration(d) ||
        ts.isClassExpression(d) ||
        ts.isClassDeclaration(d))
    )
      found = true;
  });
  return found;
}

/**
 * A labelled statement that is not a loop, left by `break label` (#1370: Emscripten's
 * `A: { for (..) { if (..) break A; } throw .. }`), as the loop that runs once: `A: do { S } while
 * (false);`, whose labelled breaks nextJumpRewrite lowers. A plain break or continue in S that leaves
 * S would stop at that loop instead: first it is given the label of what it leaves. Every statement
 * apart from the others is rewritten in one round. Undefined when there is none.
 */
/**
 * A parenthesized assignment target is the target itself (`(y)++`, `((y)) = v`, `(o.p) += 1`): the
 * parentheses go, so every reading of targets sees a name or a member (#1370; test262's
 * target-cover-id). Undefined when there are none.
 */
function unparenthesizedTargets(sf: SourceFile): string | undefined {
  const edits: { start: number; end: number; text: string }[] = [];
  forEachCompilerDescendant(sf.compilerNode, (n) => {
    if (n.kind !== SyntaxKind.ParenthesizedExpression) return;
    if (n.parent.kind === SyntaxKind.ParenthesizedExpression) return; // the outermost edits
    const node = wrappedNode(sf, n);
    const up = node.getParent();
    const isTarget =
      up !== undefined &&
      ((Node.isBinaryExpression(up) &&
        up.getLeft() === node &&
        (up.getOperatorToken().getKind() === SyntaxKind.EqualsToken ||
          COMPOUND_ASSIGN.has(up.getOperatorToken().getKind()))) ||
        ((Node.isPrefixUnaryExpression(up) || Node.isPostfixUnaryExpression(up)) &&
          (up.getOperatorToken() === SyntaxKind.PlusPlusToken ||
            up.getOperatorToken() === SyntaxKind.MinusMinusToken)));
    if (!isTarget) return;
    let inner: Node = node;
    while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
    if (
      !Node.isIdentifier(inner) &&
      !Node.isPropertyAccessExpression(inner) &&
      !Node.isElementAccessExpression(inner)
    )
      return;
    edits.push({ start: node.getStart(), end: node.getEnd(), text: inner.getText() });
    // A name in parentheses does not name the function or class it is assigned (`(fn) = function
    // () {}` leaves its name ""): one written as `(0, ..)` is not named by the name either.
    if (Node.isIdentifier(inner) && Node.isBinaryExpression(up)) {
      const right = up.getRight();
      let value: Node = right;
      while (Node.isParenthesizedExpression(value)) value = value.getExpression();
      if (
        (Node.isArrowFunction(value) ||
          (Node.isFunctionExpression(value) && value.getName() === undefined) ||
          (Node.isClassExpression(value) && value.getName() === undefined)) &&
        up.getOperatorToken().getKind() === SyntaxKind.EqualsToken
      )
        edits.push({
          start: right.getStart(),
          end: right.getEnd(),
          text: `(0, ${right.getText()})`,
        });
    }
  });
  if (edits.length === 0) return undefined;
  // A target within another's edits in a later round.
  let text = sf.getFullText();
  let before = Number.POSITIVE_INFINITY;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    if (e.end > before) continue;
    text = text.slice(0, e.start) + e.text + text.slice(e.end);
    before = e.start;
  }
  return text;
}

/**
 * A for-of or for-in whose head is a target, not a declaration (`for (o.p of xs)`, `for ((x) of
 * xs)`, `for ([a, b] of xs)`), is a const of each value, assigned to the target at the start of
 * each pass: `for (const $yk_for0 of xs) { (o.p = $yk_for0); .. }`, as ECMAScript evaluates the
 * target and puts the value on each pass, an abrupt one closing the iterator (#1370). Undefined
 * when there are none.
 */
function forHeadTargetsAsAssignments(sf: SourceFile): string | undefined {
  const text = sf.getFullText();
  let fresh = 0;
  while (text.includes(`$yk_for${fresh}`)) fresh++;
  const edits: { start: number; end: number; text: string }[] = [];
  forEachCompilerDescendant(sf.compilerNode, (n) => {
    if (n.kind !== SyntaxKind.ForOfStatement && n.kind !== SyntaxKind.ForInStatement) return;
    const loop = wrappedNode(sf, n) as import("ts-morph").ForOfStatement;
    const head = loop.getInitializer();
    if (Node.isVariableDeclarationList(head)) return;
    // A name is a target the loop already assigns; one in parentheses is that name.
    let inner: Node = head;
    while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
    if (Node.isIdentifier(inner)) {
      if (inner !== head)
        edits.push({ start: head.getStart(), end: head.getEnd(), text: inner.getText() });
      return;
    }
    let name = `$yk_for${fresh}`;
    while (text.includes(name)) name = `$yk_for${++fresh}`;
    fresh++;
    const keyword = n.kind === SyntaxKind.ForOfStatement ? "of" : "in";
    const awaited = Node.isForOfStatement(loop) && loop.isAwaited() ? " await" : "";
    const body = loop.getStatement();
    edits.push({
      start: loop.getStart(),
      end: loop.getEnd(),
      text: `for${awaited} (const ${name} ${keyword} ${loop.getExpression().getText()}) { (${head.getText()} = ${name}); ${body.getText()} }`,
    });
  });
  if (edits.length === 0) return undefined;
  // One within another's edits in a later round.
  let out = text;
  let before = Number.POSITIVE_INFINITY;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    if (e.end > before) continue;
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    before = e.start;
  }
  return out;
}

function labeledBlockAsLoop(sf: SourceFile): string | undefined {
  const labels: LabeledStatement[] = [];
  const jumps: Node[] = [];
  forEachCompilerDescendant(sf.compilerNode, (n) => {
    if (n.kind === SyntaxKind.LabeledStatement) labels.push(wrappedNode(sf, n) as LabeledStatement);
    else if (n.kind === SyntaxKind.BreakStatement || n.kind === SyntaxKind.ContinueStatement)
      jumps.push(wrappedNode(sf, n));
  });
  const within = (n: Node | undefined, st: Node): boolean =>
    n !== undefined && n.getStart() >= st.getStart() && n.getEnd() <= st.getEnd();
  const regions: { start: number; end: number }[] = [];
  const edits: { at: number; text: string }[] = [];
  const full = sf.getFullText();
  for (const l of labels) {
    const st = l.getStatement();
    if (Node.isLabeledStatement(st) || isLoopStatement(st)) continue;
    const leaving = jumps.filter(
      (j) =>
        within(j, st) &&
        (j as import("ts-morph").BreakStatement).getLabel() === undefined &&
        !within(Node.isBreakStatement(j) ? breakTarget(j) : ownLoop(j), st),
    );
    if (leaving.length > 0) {
      // A plain break or continue that leaves the statement names what it leaves first: that loop or
      // switch gets a label of its own, and the jumps of it in S name it. Alone in its round.
      const used = [...full.matchAll(/\$lb(\d+)\b/g)].map((m) => Number(m[1]));
      const byTarget = new Map<Node, Node[]>();
      for (const j of leaving) {
        const target = Node.isBreakStatement(j) ? breakTarget(j) : ownLoop(j);
        if (target === undefined) return undefined;
        byTarget.set(target, [...(byTarget.get(target) ?? []), j]);
      }
      let next = used.length === 0 ? 0 : Math.max(...used) + 1;
      const fix: { from: number; to: number; text: string }[] = [];
      for (const [target, js] of byTarget) {
        const name = `$lb${next++}`;
        fix.push({ from: target.getStart(), to: target.getStart(), text: `${name}: ` });
        for (const j of js)
          fix.push({
            from: j.getStart(),
            to: j.getEnd(),
            text: `${Node.isBreakStatement(j) ? "break" : "continue"} ${name};`,
          });
      }
      let out = full;
      for (const e of fix.sort((a, b) => b.from - a.from))
        out = out.slice(0, e.from) + e.text + out.slice(e.to);
      return out;
    }
    const start = st.getStart();
    const end = st.getEnd();
    if (regions.some((r) => !(end <= r.start || start >= r.end))) continue;
    regions.push({ start, end });
    edits.push({ at: end, text: " } while (false);" }, { at: start, text: "do { " });
  }
  if (edits.length === 0) return undefined;
  let out = full;
  for (const e of edits.sort((a, b) => b.at - a.at))
    out = out.slice(0, e.at) + e.text + out.slice(e.at);
  return out;
}

/**
 * Labelled breaks out of several loops (#1517: raise-c's gotos of a Rust `match`, a ladder of
 * labelled `do { .. } while (false)` blocks, 200 deep for oxc's token kinds), written with one name
 * per function: `break L` sets it to the depth of the loop L labels and breaks its own loop, and
 * after each loop it leaves, `if (go !== 0) { if (go === depth) go = 0; else break; }` ends the jump
 * there or leaves the next loop. One test per loop, where a flag per jump was one per jump and loop.
 * Only a break whose way out is loops, blocks, ifs and labels (no switch, try or function), and whose
 * loops each stand in a block, is written so. Undefined when there is none.
 */
function ladderJumps(sf: SourceFile, round: number): string | undefined {
  const full = sf.getFullText();
  const breaks: Node[] = [];
  forEachCompilerDescendant(sf.compilerNode, (n) => {
    if (n.kind === SyntaxKind.BreakStatement && (n as ts.BreakStatement).label !== undefined)
      breaks.push(wrappedNode(sf, n));
  });
  // A loop with the labels on it: the statement that stands in a block.
  const statementOf = (loop: Node): Node => {
    let st = loop;
    for (let p = st.getParent(); p !== undefined && Node.isLabeledStatement(p); p = p.getParent())
      st = p;
    return st;
  };
  const depthOf = (loop: Node, body: Node): number => {
    let d = 1;
    for (let p = loop.getParent(); p !== undefined && p !== body; p = p.getParent())
      if (isLoopStatement(p)) d++;
    return d;
  };
  interface Plan {
    readonly body: Node;
    readonly jumps: { readonly j: Node; readonly depth: number }[];
    // Each loop a jump leaves, with the outermost loop a jump through it goes to.
    readonly checks: Map<ts.Node, { readonly st: Node; readonly depth: number; outermost: number }>;
  }
  const plans = new Map<ts.Node, Plan>();
  for (const j of breaks) {
    const name = (j as import("ts-morph").BreakStatement).getLabel()?.getText();
    if (name === undefined) continue;
    const l = labelTarget(j, name);
    if (l === undefined) continue;
    const target = labelled(l);
    if (!isLoopStatement(target)) continue;
    const inner = ownLoop(j);
    if (inner === undefined || inner.compilerNode === target.compilerNode) continue;
    const crossed: Node[] = [];
    let plain = true;
    for (
      let p: Node | undefined = j.getParent();
      p !== undefined && p.compilerNode !== target.compilerNode;
      p = p.getParent()
    ) {
      if (isLoopStatement(p)) crossed.push(p);
      else if (!(Node.isBlock(p) || Node.isIfStatement(p) || Node.isLabeledStatement(p))) {
        plain = false;
        break;
      }
    }
    if (!plain) continue;
    crossed.push(target);
    if (!crossed.every((c) => Node.isBlock(statementOf(c).getParent()))) continue;
    let fn: Node | undefined;
    for (let p = target.getParent(); p !== undefined; p = p.getParent())
      if (isFunctionLikeNode(p)) {
        fn = p;
        break;
      }
    const body = fn !== undefined ? (fn as FunctionLike).getBody() : undefined;
    if (body === undefined || !Node.isBlock(body)) continue;
    let plan = plans.get(body.compilerNode);
    if (plan === undefined) {
      plan = { body, jumps: [], checks: new Map() };
      plans.set(body.compilerNode, plan);
    }
    const to = depthOf(target, body);
    plan.jumps.push({ j, depth: to });
    for (const c of crossed) {
      const st = statementOf(c);
      const known = plan.checks.get(st.compilerNode);
      if (known !== undefined) known.outermost = Math.min(known.outermost, to);
      else plan.checks.set(st.compilerNode, { st, depth: depthOf(c, body), outermost: to });
    }
  }
  if (plans.size === 0) return undefined;
  const edits: { from: number; to: number; text: string }[] = [];
  [...plans.values()].forEach((plan, k) => {
    const go = `$go${round}_${k}`;
    const open = plan.body.getStart() + 1;
    edits.push({ from: open, to: open, text: `\nlet ${go} = 0;` });
    for (const { j, depth } of plan.jumps)
      edits.push({ from: j.getStart(), to: j.getEnd(), text: `{ ${go} = ${depth}; break; }` });
    // A loop every jump through which ends there only ends them: there may be no loop around it.
    for (const { st, depth, outermost } of plan.checks.values())
      edits.push({
        from: st.getEnd(),
        to: st.getEnd(),
        text:
          outermost === depth
            ? `\nif (${go} === ${depth}) ${go} = 0;`
            : `\nif (${go} !== 0) { if (${go} === ${depth}) ${go} = 0; else break; }`,
      });
  });
  edits.sort((a, b) => b.from - a.from || b.to - a.to);
  let out = full;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

function nextJumpRewrite(sf: SourceFile, round: number, together = false): string | undefined {
  const full = sf.getFullText();
  // Read from the compiler's nodes, in getDescendantsOfKind's order (#1361).
  const byKind = new Map<SyntaxKind, Node[]>([
    [SyntaxKind.ReturnStatement, []],
    [SyntaxKind.BreakStatement, []],
    [SyntaxKind.ContinueStatement, []],
    [SyntaxKind.LabeledStatement, []],
  ]);
  forEachCompilerDescendant(sf.compilerNode, (n) => byKind.get(n.kind)?.push(wrappedNode(sf, n)));
  const jumps = [
    ...(byKind.get(SyntaxKind.ReturnStatement) ?? []),
    ...(byKind.get(SyntaxKind.BreakStatement) ?? []),
    ...(byKind.get(SyntaxKind.ContinueStatement) ?? []),
  ];
  // A label whose jumps are all of the loop it labels is dropped, and the labels from its jumps.
  const labels = (byKind.get(SyntaxKind.LabeledStatement) ?? []) as LabeledStatement[];
  for (const l of labels) {
    const name = l.getLabel().getText();
    const target = labelled(l);
    if (!isLoopStatement(target)) continue;
    const mine = jumps.filter(
      (j) =>
        !Node.isReturnStatement(j) &&
        (j as import("ts-morph").BreakStatement).getLabel()?.getText() === name &&
        labelTarget(j, name) === l,
    );
    const own = mine.every((j) =>
      Node.isBreakStatement(j) ? breakTarget(j) === target : ownLoop(j) === target,
    );
    if (!own) continue;
    const edits = [
      { from: l.getStart(), to: target.getStart(), text: "" },
      ...mine.map((j) => ({
        from: j.getStart(),
        to: j.getEnd(),
        text: Node.isBreakStatement(j) ? "break;" : "continue;",
      })),
    ].sort((a, b) => b.from - a.from);
    let text = full;
    for (const e of edits) text = text.slice(0, e.from) + e.text + text.slice(e.to);
    return text;
  }
  // A jump that leaves its own loop for one further out: lifted one loop out. Every such jump whose
  // region (the loop or switch it leaves, with its labels) is apart from each earlier one's is
  // lifted in this round (#1361): those edits commute, and a jump whose region holds or is held by
  // an earlier one's waits for a later round, as one round per jump ordered them.
  const regions: { start: number; end: number }[] = [];
  // `tie` orders edits at one place: the blocks of jumps taken together open in one order and close
  // in the other, so each flag is tested in its own block.
  const edits: { from: number; to: number; text: string; tie: number }[] = [];
  for (const j of jumps) {
    const inner = ownLoop(j);
    if (inner === undefined) continue;
    // A plain break must leave the inner loop: with a switch between them, the jump first leaves
    // the switch nearest it, by a flag and a break of the switch, and is written again after it
    // (#1368); the next round takes it on from there.
    let sw: Node | undefined;
    for (let p: Node | undefined = j.getParent(); p !== undefined && p !== inner; p = p.getParent())
      if (Node.isSwitchStatement(p)) {
        sw = p;
        break;
      }
    let needs: boolean;
    if (Node.isReturnStatement(j)) needs = ownLoop(inner) !== undefined;
    else {
      const label = (j as import("ts-morph").BreakStatement).getLabel()?.getText();
      if (label === undefined) continue;
      const l = labelTarget(j, label);
      if (l === undefined || !isLoopStatement(labelled(l))) continue;
      // A labelled break of its own loop, from a switch in it, leaves the switch first: then it is
      // the loop's plain break, and its label is dropped (#1368).
      needs = labelled(l) !== inner || (Node.isBreakStatement(j) && sw !== undefined);
    }
    if (!needs) continue;
    let outer: Node = sw ?? inner;
    while (Node.isLabeledStatement(outer.getParent())) outer = outer.getParent() as Node;
    const start = outer.getStart();
    const end = outer.getEnd();
    // Together: a jump whose region is one already taken this round goes with it. Each opens its own
    // block at the region's start and tests its own flag at its end; only one of them can jump.
    const apart = regions.every(
      (r) => end < r.start || start > r.end || (together && start === r.start && end === r.end),
    );
    regions.push({ start, end });
    if (!apart) continue;
    const k = edits.length / 3;
    const flag = `$jump${round}_${k}`;
    const value = `$jumpv${round}_${k}`;
    const ret = Node.isReturnStatement(j) ? j : undefined;
    const expr = ret?.getExpression();
    const replaced = `{ ${flag} = true;${expr !== undefined ? ` ${value} = (${expr.getText()});` : ""} break; }`;
    const again =
      ret !== undefined ? (expr !== undefined ? `return ${value};` : "return;") : j.getText();
    edits.push(
      { from: end, to: end, text: `\nif (${flag}) ${again} }`, tie: -k },
      { from: j.getStart(), to: j.getEnd(), text: replaced, tie: 0 },
      {
        from: start,
        to: start,
        text: `{ let ${flag} = false;${expr !== undefined ? ` let ${value};` : ""}\n`,
        tie: k,
      },
    );
  }
  if (edits.length === 0) return undefined;
  // Last first: the regions are apart, and each region's edits are in order within it.
  edits.sort((a, b) => b.from - a.from || b.to - a.to || a.tie - b.tie);
  let out = full;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

/**
 * Analysis forms for a fragment that is not a standalone statement, tried in order.
 * An anonymous `function (…) {…}` becomes a named declaration, so its parameters bind
 * as parameter-sources. A bare body becomes the body of a function, so its `return`s
 * are observations and its free reads are unknowns. An expression is wrapped in
 * parentheses as a last resort.
 */
function wrapForms(source: string): string[] {
  const forms: string[] = [];
  const anonymousFunction = /^\s*(async\s+)?function\s*(\*?)\s*\(/;
  const match = anonymousFunction.exec(source);
  if (match !== null) {
    const async = match[1] !== undefined ? "async " : "";
    const star = match[2] !== "" ? "*" : "";
    forms.push(source.replace(anonymousFunction, `${async}function${star} __atom__(`));
  }
  forms.push(`function __atom__() {\n${source}\n}`);
  forms.push(`(${source}\n)`);
  // A class member sliced out of its class (a method, an accessor, a constructor), #1297.
  forms.push(`class __atom__ {\n${source}\n}`);
  return forms;
}

// ---------------------------------------------------------------------------
// The lifter
// ---------------------------------------------------------------------------

/** The order names enter environments in, across every environment of a lift. */
let envOrder = 0;
/** How many forks deep an environment reads through before a fork copies it instead. */
const ENV_FORK_DEPTH = 16;

/**
 * The lifter's environment: a name's current value. It is a Map, iterated in insertion order as a
 * Map is (a name deleted and set again comes last). A fork of one reads through to it and keeps
 * only what it changes, so a side of an `if` costs what it writes, not the whole environment: a
 * raised C function's body declares thousands of names and branches thousands of times (#1517).
 * An environment is not changed while a fork of it is in use.
 */
class Env extends Map<string, ValueId> {
  /** The environment this one reads through to, if it is a fork. */
  private base: Env | undefined;
  private depth = 0;
  /** Names of the base this one has deleted (and not set again). */
  private readonly gone = new Set<string>();
  /** Names set here that the base does not iterate where they are: new here, or deleted and set again. */
  private readonly fresh = new Set<string>();
  /** The order a fresh name entered in. */
  private readonly ord = new Map<string, number>();

  static from(entries: Iterable<readonly [string, ValueId]>): Env {
    const env = new Env();
    for (const [name, value] of entries) env.set(name, value);
    return env;
  }

  /** An environment that starts as this one, and changes only itself. */
  fork(): Env {
    if (this.depth >= ENV_FORK_DEPTH) return Env.from(this).fork();
    const env = new Env();
    env.base = this;
    env.depth = this.depth + 1;
    return env;
  }

  override get(name: string): ValueId | undefined {
    if (super.has(name)) return super.get(name);
    if (this.base === undefined || this.gone.has(name)) return undefined;
    return this.base.get(name);
  }

  override has(name: string): boolean {
    if (super.has(name)) return true;
    if (this.base === undefined || this.gone.has(name)) return false;
    return this.base.has(name);
  }

  override set(name: string, value: ValueId): this {
    if (!this.has(name)) {
      this.gone.delete(name);
      this.fresh.delete(name);
      this.fresh.add(name);
      this.ord.set(name, ++envOrder);
    }
    super.set(name, value);
    return this;
  }

  override delete(name: string): boolean {
    if (!this.has(name)) return false;
    super.delete(name);
    this.fresh.delete(name);
    this.ord.delete(name);
    if (this.base?.has(name) === true) this.gone.add(name);
    return true;
  }

  override clear(): void {
    for (const name of [...this.keys()]) this.delete(name);
  }

  override get size(): number {
    let n = 0;
    for (const _ of this) n++;
    return n;
  }

  /** Where a name is in the iteration order: a smaller number comes first. Undefined when unset. */
  orderOf(name: string): number | undefined {
    if (this.fresh.has(name)) return this.ord.get(name);
    if (this.base === undefined || this.gone.has(name)) return undefined;
    return this.base.orderOf(name);
  }

  /** The names a fork has set or deleted. */
  changed(): string[] {
    return [...super.keys(), ...this.gone];
  }

  override *entries(): MapIterator<[string, ValueId]> {
    if (this.base !== undefined)
      for (const [name, value] of this.base) {
        if (this.gone.has(name) || this.fresh.has(name)) continue;
        yield [name, super.has(name) ? (super.get(name) as ValueId) : value];
      }
    for (const name of this.fresh) yield [name, super.get(name) as ValueId];
  }

  override [Symbol.iterator](): MapIterator<[string, ValueId]> {
    return this.entries();
  }

  override *keys(): MapIterator<string> {
    for (const [name] of this.entries()) yield name;
  }

  override *values(): MapIterator<ValueId> {
    for (const [, value] of this.entries()) yield value;
  }

  override forEach(
    fn: (value: ValueId, name: string, map: Map<string, ValueId>) => void,
    thisArg?: unknown,
  ): void {
    for (const [name, value] of this.entries()) fn.call(thisArg, value, name, this);
  }
}

class Lifter {
  private readonly nodes: MutableNode[] = [];
  /** The node each value is an output of (a graph of many nodes asks it of each call and write). */
  private readonly producers = new Map<ValueId, MutableNode>();
  private producer(v: ValueId): MutableNode | undefined {
    return this.producers.get(v);
  }
  private valueCounter = 0;
  private nodeCounter = 0;
  /** Flat current-value environment: name -> its current SSA value. */
  private env: Env = new Env();
  /** Function declarations already bound by hoisting (compiler nodes). */
  private readonly hoisted = new Set<unknown>();
  /**
   * Names made cells ahead of their declaration, for a function hoisted above it (#1173): the
   * declaration writes the cell, which the function captured.
   */
  private readonly hoistedCells = new Set<string>();
  /** The `if` branches recorded so far, in lifting order (ids are assigned here). */
  private readonly branches: DucBranch[] = [];
  private branchCount = 0;
  /** The branch path the statement being lifted lies in, outermost first. */
  private readonly regionStack: string[] = [];
  /** The loops being lifted, innermost last. */
  private readonly loopFrames: LoopFrame[] = [];
  private loopCount = 0;
  /** Values made outside every region (free and ambient sources): visible to every loop body. */
  private readonly topLevel = new Set<ValueId>();
  /** Return frames: a total side collects its returns; undefined is a flat frame (observations). */
  private readonly returnFrames: (ValueId[] | undefined)[] = [];
  /**
   * The lifted loop whose body is being lifted, when it has jumps: a break sets `brk`, a return sets
   * `ret` and `retv`, and each ends its path, as a continue does (#1276).
   */
  private bodyExits:
    | {
        readonly node: Node;
        readonly brk?: string;
        readonly ret?: string;
        readonly retv?: string;
        /** Set by a continue under a guarded tail (guardLoopTail), which has no other flag. */
        cont?: string | undefined;
      }
    | undefined;
  /** A function body exits by return or throw, and ends with `return undefined`; a file does not. */
  private exitMode: "function" | "file" = "file";
  /** Import bindings, name -> classification. */
  private readonly imports = new Map<string, ImportBinding>();
  /** Memoized diamond-sources, keyed by symbol so one unknown = one source. */
  private readonly diamonds = new Map<string, ValueId>();
  /** The platform's values of names the program binds (intrinsic). */
  private readonly intrinsics = new Map<string, ValueId>();
  /** The name of the class whose member this graph is: it reads as `class-self` (#1276). */
  private classSelf: string | undefined;
  private classSelfValue: ValueId | undefined;
  /** The name of the function this graph is, when it reads it: `function-self` (#1276). */
  private functionSelf: string | undefined;
  private functionSelfValue: ValueId | undefined;
  /**
   * Free names the atom assigns (#1276): each is a binding outside the atom, so a read is a
   * `binding` operation on it and a write a `binding=`, ordered among the heap operations. The
   * name's value is the binding itself (its source, or a closure's capture of it).
   */
  private bindings = new Set<string>();
  /** This graph is a derived class's constructor: `this` is what its `super(..)` call makes. */
  private derived = false;
  /** The atom is a fragment that can return (#1297): its declared names are joined over its exits. */
  private completing = false;

  private readonly obs: ValueId[] = [];
  /** The atom's function is async or a generator (#1276). */
  private mode: FunctionMode | undefined;

  /**
   * Names held in a cell (#1276): a closure rebinds them, so the closure and its scope share one
   * binding. The name's value is a cell `{ value }`; a read is `.value`, a write `.value =`.
   */
  private readonly cells = new Set<string>();

  /** The heap token at the start: an operation after it alone needs no ordering edge. */
  private readonly heapStart: ValueId;

  /** Optional links whose chain has been tested, read plainly (#1360). */
  private readonly plainLinks = new Set<ts.Node>();
  /** The bases of the chains being lifted, already evaluated (#1360). */
  private readonly chainBases = new Map<ts.Node, ValueId>();

  constructor(private readonly ambient: ReadonlySet<string>) {
    this.heapStart = this.undefinedValue();
    this.env.set(HEAP, this.heapStart);
  }

  // --- id minting ---
  private freshValue(): ValueId {
    return `v${this.valueCounter++}` as ValueId;
  }
  private freshNodeId(): NodeId {
    return `n${this.nodeCounter++}` as NodeId;
  }

  private emit(
    kind: DucNode["kind"],
    given: ValueId[],
    count: number,
    extra?: {
      diamond?: DucNode["diamond"];
      origin?: DucNode["origin"];
      label?: string;
      /** A heap operation whatever its label (an object literal with a spread entry). */
      heap?: boolean;
      /** A function's or class's name (#1825). */
      name?: string;
      /** A function the computed key of the object entry that defines it names (#1825). */
      namedByKey?: boolean;
    },
  ): ValueId[] {
    // A selection whose condition is a literal is the side it takes, one with the same value on
    // both sides is that value, and one of two equal literals is that literal (#2006): the return
    // state selects on its own flags, and where every path has returned they are constant. Folded,
    // the result is the joined returns, not a join with the state's start (`undefined`).
    if (kind === "sel" && count === 1 && extra?.origin?.text !== HEAP && given.length === 3) {
      const folded = this.foldSelect(given[0] as ValueId, given[1] as ValueId, given[2] as ValueId);
      if (folded !== undefined) return [folded];
    }
    // A heap operation is ordered after the one before it on the path (#1285), and is the token after.
    const label = extra?.label ?? (kind === "op" ? extra?.origin?.kind : undefined);
    const heap =
      extra?.heap === true ||
      ((kind === "op" || (kind === "loop" && label?.includes("#") === true)) &&
        label !== undefined &&
        (isHeapLabel(label) || label === "throw")) ||
      (kind === "op" && label !== undefined && this.mayCallUserCode(label, given));
    let inputs = given;
    let outCount = count;
    let ordered = false;
    if (heap) {
      const token = this.env.get(HEAP);
      if (token !== undefined && token !== this.heapStart) {
        inputs = [...given, this.loopFrames.length > 0 ? this.throughLoop(token) : token];
        ordered = true;
      }
      // Every heap operation is a token, a throw too: what follows a branch that may throw waits for it.
      if (outCount === 0) outCount = 1;
    }
    const outputs: ValueId[] = [];
    for (let i = 0; i < outCount; i++) outputs.push(this.freshValue());
    if (this.regionStack.length === 0) for (const v of outputs) this.topLevel.add(v);
    const node: MutableNode = {
      id: this.freshNodeId(),
      inputs,
      outputs,
      kind,
      ...(this.regionStack.length > 0 ? { region: this.regionStack.join("/") } : {}),
      ...(extra?.diamond !== undefined ? { diamond: extra.diamond } : {}),
      ...(extra?.origin !== undefined ? { origin: extra.origin } : {}),
      // Structural label (D6): explicit, else the syntactic kind of the origin. An ECMAScript
      // operator is named as an operation (`+` is `js.add`, #1310).
      ...(extra?.label !== undefined
        ? { label: kind === "op" ? jsOperation(extra.label, given.length) : extra.label }
        : extra?.origin !== undefined && (kind === "op" || kind === "literal-source")
          ? {
              label:
                kind === "op" ? jsOperation(extra.origin.kind, given.length) : extra.origin.kind,
            }
          : kind === "sel" && extra?.origin?.text === HEAP
            ? { label: "heap" }
            : {}),
      ...(ordered ? { order: 1 as const } : {}),
      ...(extra?.name !== undefined ? { name: extra.name } : {}),
      ...(extra?.namedByKey === true ? { namedByKey: 1 as const } : {}),
    };
    this.nodes.push(node);
    for (const v of outputs) this.producers.set(v, node);
    if (heap && outputs[0] !== undefined) this.env.set(HEAP, outputs[0]);
    return outputs;
  }

  /**
   * The source's name for a value it declares (DEC-CONTRACT-SOURCE-NAMES-001): written on its
   * producer's origin, a reader annotation outside identity, where that has none yet. The first
   * declaration of a value names it (`const b = a;` leaves `a`'s value named `a`), and a value
   * whose origin already names it (a parameter, a capture, a loop's carry or element, a join)
   * keeps that name: a copy (`c = b`, `let a = a0`) does not rename the value it copies (#2348
   * 12-25 03:45, md5's round). That name is still written, as the origin's own text: a parameter's
   * value comes back named in its origin (#2471).
   */
  private nameValue(v: ValueId, name: string): void {
    const p = this.producers.get(v);
    if (p === undefined || p.origin?.name !== undefined) return;
    const own = p.origin?.text ?? "";
    if (
      p.origin !== undefined &&
      NAMING_ORIGINS.has(p.origin.kind) &&
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(own) &&
      // A name the lift makes for itself (the iterator protocol's `__yk0_v`) is not the source's:
      // the pattern it fills names the value (`const [a] = p`).
      !own.startsWith(ITERATOR_PREFIX)
    ) {
      p.origin = { ...p.origin, name: own };
      return;
    }
    p.origin = { ...(p.origin ?? { kind: "Declaration" }), name };
  }

  /** A literal's label, when `v` is a literal. */
  private literalOf(v: ValueId): string | undefined {
    const p = this.producers.get(v);
    return p?.kind === "literal-source" ? p.label : undefined;
  }

  /** A literal equal to the literal `v`, made where the lifter is now. */
  private literalHere(v: ValueId): ValueId {
    const p = this.producers.get(v) as MutableNode;
    const [fresh] = this.emit("literal-source", [], 1, {
      ...(p.label !== undefined ? { label: p.label } : {}),
      ...(p.origin !== undefined ? { origin: p.origin } : {}),
    });
    return fresh as ValueId;
  }

  /** Whether `v` is a boolean, from how it is made: a boolean literal, or a selection of booleans. */
  private isBooleanValue(v: ValueId, depth: number): boolean {
    const p = this.producers.get(v);
    if (p === undefined || depth === 0) return false;
    if (p.kind === "literal-source") return p.label === "true" || p.label === "false";
    if (p.kind !== "sel" || p.label === "heap") return false;
    return (
      this.isBooleanValue(p.inputs[1] as ValueId, depth - 1) &&
      this.isBooleanValue(p.inputs[2] as ValueId, depth - 1)
    );
  }

  /** Whether `v` is defined where the lifter is now: outside every region, or in this one or around it. */
  private visibleHere(v: ValueId): boolean {
    const region = this.producers.get(v)?.region;
    if (region === undefined) return true;
    const here = this.regionStack.join("/");
    return here === region || here.startsWith(`${region}/`);
  }

  /** The value `c ? a : b` is without a selection, when that is known from how they are made (#2006). */
  private foldSelect(c: ValueId, a: ValueId, b: ValueId): ValueId | undefined {
    const lc = this.literalOf(c);
    const chosen = lc === "true" ? a : lc === "false" ? b : a === b ? a : undefined;
    if (chosen !== undefined && this.visibleHere(chosen)) return chosen;
    // `c ? c : true` of a boolean `c` (a return flag) is `true`.
    if (a === c && this.literalOf(b) === "true" && this.isBooleanValue(c, 8))
      return this.visibleHere(b) ? b : this.literalHere(b);
    const la = this.literalOf(a);
    if (
      la !== undefined &&
      la === this.literalOf(b) &&
      (la === "true" || la === "false" || la === "undefined")
    ) {
      return this.visibleHere(a) ? a : this.literalHere(a);
    }
    return undefined;
  }

  /**
   * Whether an operator may run user code or throw where it is: one that converts its operands
   * (ToPrimitive, ToNumeric, ToString) on an operand that may be an object, whose `valueOf`,
   * `toString` or `Symbol.toPrimitive` then runs (#1370). It is ordered with the heap operations, as
   * a call is, so a read of shared state is neither moved before nor after it. An operand known to
   * be a primitive (a literal, or another operator's result) is not converted by a call.
   */
  private mayCallUserCode(label: string, inputs: readonly ValueId[]): boolean {
    return mayCallUserCode(
      label,
      inputs,
      (v) => this.isPrimitive(v, 4),
      (v) => this.isNullish(v),
    );
  }

  /**
   * The carried names that are certainly primitives on every pass (#1370), by a greatest fixpoint
   * over the bindings the loop writes: the carried names, and each pass's own `let` and `const`.
   * Every one is assumed a primitive; one is dropped when a value written to it (its value before
   * the loop or its initializer, then every assignment) is not one under what is still assumed;
   * until none is dropped. What is left holds only such primitives, on every pass, by induction.
   * It reads the syntax, so the source and its lowering, which names every value, agree.
   */
  private primitiveCarries(
    carried: readonly string[],
    inits: readonly ValueId[],
    parts: readonly (Node | undefined)[],
  ): Set<string> {
    const within = parts.filter((p): p is Node => p !== undefined);
    const inside = (n: Node): boolean =>
      within.some(
        (p) =>
          n.getSourceFile() === p.getSourceFile() &&
          n.getPos() >= p.getPos() &&
          n.getEnd() <= p.getEnd(),
      );
    // A binding is a carried name (by its name) or a pass's own declaration (by its node).
    type Key = string | Node;
    const keyOf = (id: Node): Key | undefined => {
      const decl = firstDeclaration(id);
      if (decl !== undefined && inside(decl)) return decl;
      return carried.includes(id.getText()) ? id.getText() : undefined;
    };
    // The values written to each binding: an expression, or undefined for one no expression says
    // (a pattern, the target of a for-in or for-of), which drops it.
    const writes = new Map<Key, (Node | undefined)[]>();
    const write = (k: Key | undefined, value: Node | undefined): void => {
      if (k === undefined) return;
      writes.set(k, [...(writes.get(k) ?? []), value]);
    };
    // A name a closure in the loop assigns is a cell, made when the closure is (the carry holds the
    // cell, an object), whether or not it is one yet.
    const closureWrites = new Set(
      within.flatMap((p) =>
        nodesOfKinds(p, FUNCTION_LIKE_KINDS).flatMap((fn) =>
          assignmentTargets(fn).flatMap((t) => assignedNames(t)),
        ),
      ),
    );
    const assumed = new Set<Key>();
    carried.forEach((name, i) => {
      const init = inits[i];
      if (
        !name.startsWith("%") &&
        name !== HEAP &&
        !this.cells.has(name) &&
        // A carried name is the source's, renamed per binding (`i$1`).
        !closureWrites.has(name.replace(/\$\d+$/, "")) &&
        init !== undefined &&
        this.isPrimitive(init, 4)
      )
        assumed.add(name);
    });
    const undefinedValue: Node | undefined = undefined;
    for (const part of within)
      for (const n of nodesOfKinds(part, WRITE_KINDS)) {
        if (Node.isVariableDeclaration(n)) {
          const name = n.getNameNode();
          if (!Node.isIdentifier(name)) {
            for (const id of descendantsOfKind(name, SyntaxKind.Identifier))
              write(keyOf(id), undefinedValue);
            continue;
          }
          const list = n.getParent();
          const iterated =
            Node.isForOfStatement(list?.getParent()) || Node.isForInStatement(list?.getParent());
          assumed.add(n);
          // `let x;` holds undefined, a primitive: no write is needed for it.
          const init = n.getInitializer();
          if (iterated) write(n, undefinedValue);
          else if (init !== undefined) write(n, init);
        } else if (Node.isBinaryExpression(n)) {
          const k = n.getOperatorToken().getKind();
          if (k !== SyntaxKind.EqualsToken && !COMPOUND_ASSIGN.has(k)) continue;
          const left = n.getLeft();
          // `x = e` writes e; `x += e` writes `x + e`, and `x ||= e` x or e: both sides, as `safe`
          // reads them.
          if (Node.isIdentifier(left))
            write(keyOf(left), k === SyntaxKind.EqualsToken ? n.getRight() : n);
          else if (Node.isArrayLiteralExpression(left) || Node.isObjectLiteralExpression(left))
            for (const id of descendantsOfKind(left, SyntaxKind.Identifier))
              write(keyOf(id), undefinedValue);
        } else if (
          (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) &&
          [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(n.getOperatorToken()) &&
          Node.isIdentifier(n.getOperand())
        )
          write(keyOf(n.getOperand()), n);
        else if (
          (Node.isForOfStatement(n) || Node.isForInStatement(n)) &&
          Node.isIdentifier(n.getInitializer())
        )
          write(keyOf(n.getInitializer()), undefinedValue);
      }
    const COMPARISON = new Set([
      SyntaxKind.LessThanToken,
      SyntaxKind.GreaterThanToken,
      SyntaxKind.LessThanEqualsToken,
      SyntaxKind.GreaterThanEqualsToken,
      SyntaxKind.EqualsEqualsToken,
      SyntaxKind.ExclamationEqualsToken,
      SyntaxKind.EqualsEqualsEqualsToken,
      SyntaxKind.ExclamationEqualsEqualsToken,
      SyntaxKind.InKeyword,
      SyntaxKind.InstanceOfKeyword,
    ]);
    // Whether an expression's value is such a primitive, given the bindings still assumed.
    const safe = (e: Node): boolean => {
      if (Node.isParenthesizedExpression(e)) return safe(e.getExpression());
      if (
        Node.isNumericLiteral(e) ||
        Node.isStringLiteral(e) ||
        Node.isNoSubstitutionTemplateLiteral(e) ||
        Node.isTrueLiteral(e) ||
        Node.isFalseLiteral(e) ||
        Node.isNullLiteral(e) ||
        Node.isTemplateExpression(e) ||
        Node.isTypeOfExpression(e) ||
        Node.isVoidExpression(e)
      )
        return true;
      if (Node.isConditionalExpression(e)) return safe(e.getWhenTrue()) && safe(e.getWhenFalse());
      if (Node.isPrefixUnaryExpression(e) || Node.isPostfixUnaryExpression(e)) {
        const t = e.getOperatorToken();
        if (t === SyntaxKind.ExclamationToken || t === SyntaxKind.PlusToken) return true;
        return safe(e.getOperand());
      }
      if (Node.isBinaryExpression(e)) {
        const k = e.getOperatorToken().getKind();
        if (COMPARISON.has(k)) return true;
        if (k === SyntaxKind.CommaToken || k === SyntaxKind.EqualsToken) return safe(e.getRight());
        if (TO_PRIMITIVE_TOKENS.has(k) || COMPOUND_ASSIGN.has(k))
          return safe(e.getLeft()) && safe(e.getRight());
        return false;
      }
      if (Node.isIdentifier(e)) {
        const k = keyOf(e);
        if (k !== undefined) return assumed.has(k);
        const name = e.getText();
        if (primitiveParameter(e)) return true;
        const outer = this.env.get(name);
        if (outer === undefined)
          return name === "undefined" || name === "NaN" || name === "Infinity";
        return !this.cells.has(name) && this.isPrimitive(outer, 4);
      }
      return false;
    };
    for (let changed = true; changed; ) {
      changed = false;
      for (const k of [...assumed])
        if (!(writes.get(k) ?? []).every((w) => w !== undefined && safe(w))) {
          assumed.delete(k);
          changed = true;
        }
    }
    return new Set(carried.filter((name) => assumed.has(name)));
  }

  /** Whether a value is the literal null or undefined. */
  private isNullish(v: ValueId): boolean {
    const p = this.producers.get(v);
    return (
      (p?.kind === "literal-source" && (p.label === "null" || p.label === "undefined")) ||
      (p?.kind === "diamond-source" && p.diamond?.symbol === "undefined")
    );
  }

  /** Whether a value is certainly a primitive: a literal, or a result no operation can make an object. */
  private isPrimitive(v: ValueId, depth: number): boolean {
    const p = this.producers.get(v);
    if (p === undefined) return false;
    if (this.knownPrimitive.has(v)) return true;
    if (p.kind === "literal-source") return primitiveLiteral(p.label);
    // A loop invariant is the value outside the loop: a literal there is one inside.
    const outer = this.invariantOuter.get(v);
    if (outer !== undefined) return this.isPrimitive(outer, depth);
    if (p.kind === "diamond-source")
      return (
        p.diamond?.reason === "platform-primitive" &&
        ["NaN", "Infinity", "undefined"].includes(p.diamond.symbol)
      );
    if (p.kind === "op") {
      const operands = p.inputs.slice(0, p.inputs.length - (p.order === 1 ? 1 : 0));
      return primitiveResult(
        p.label ?? "",
        () => depth > 0 && operands.every((x) => this.isPrimitive(x, depth - 1)),
      );
    }
    if (p.kind === "sel" && depth > 0 && p.label === undefined)
      return p.inputs.slice(1).every((x) => this.isPrimitive(x, depth - 1));
    return false;
  }

  // --- imports ---
  collectImports(file: Node): void {
    for (const child of file.getChildrenOfKind(SyntaxKind.ImportDeclaration)) {
      const decl = child.asKindOrThrow(SyntaxKind.ImportDeclaration);
      const moduleSpec = decl.getModuleSpecifierValue();
      if (decl.isTypeOnly()) continue; // type-only imports carry no runtime value
      // The DUC runtime's names are platform primitives, as the lifter writes them (#1276).
      if (moduleSpec === RUNTIME_MODULE) continue;
      const record = (name: string): void => {
        this.imports.set(name, { reason: "unlinked-reference", module: moduleSpec });
      };
      const clause = decl.getImportClause();
      if (clause === undefined) continue;
      const defaultImport = clause.getDefaultImport();
      if (defaultImport !== undefined) record(defaultImport.getText());
      const namespaceImport = clause.getNamespaceImport();
      if (namespaceImport !== undefined) record(namespaceImport.getText());
      for (const named of clause.getNamedImports()) {
        if (named.isTypeOnly()) continue;
        record((named.getAliasNode() ?? named.getNameNode()).getText());
      }
    }
  }

  /** The mutable outer bindings the atom reads, where no scope of the atom declares the name. */
  outerBindings(file: Node, names: readonly string[]): void {
    if (names.length === 0) return;
    const wanted = new Set(names);
    const free = new Map<string, boolean>();
    for (const id of descendantsOfKind(file, SyntaxKind.Identifier)) {
      const name = id.getText();
      if (!wanted.has(name) || isPropertyKey(id)) continue;
      const parent = id.getParent();
      if (
        (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) ||
        (Node.isQualifiedName(parent) && parent.getRight() === id)
      )
        continue;
      free.set(name, (free.get(name) ?? true) && !declaredWithin(id, file));
    }
    for (const [name, isFree] of free) if (isFree) this.bindings.add(name);
  }

  // --- driver ---
  run(file: Node): void {
    for (const name of writtenFreeNames(file)) if (!this.imports.has(name)) this.bindings.add(name);
    for (const name of bareReadFreeNames(file))
      if (!this.imports.has(name)) this.bindings.add(name);
    const primary = findPrimaryFunction(file);
    // The atom is the function: a name the file declares outside it, and the function writes, is a
    // binding outside the atom too (#1330): `let d = function () { .. d = g; .. }`.
    if (primary !== undefined)
      for (const name of writtenFreeNames(primary))
        if (!this.imports.has(name)) this.bindings.add(name);
    if (primary !== undefined) {
      this.mode = functionModeOf(primary);
      this.liftFunction(primary);
    } else {
      // No single exported function: lift the top-level statements in one scope,
      // and treat every exported binding's final value as an observation.
      for (const name of cellNames(file)) this.cells.add(name);
      // A fragment that returns at its top level was sliced from a function body (#1297): it runs in
      // the function's exit mode, under the return state, and its result is its completion record.
      const returns = descendantsOfKind(file, SyntaxKind.ReturnStatement).some(
        (r) => !r.getAncestors().some(isFunctionLikeNode),
      );
      if (returns) {
        this.exitMode = "function";
        this.completing = true;
        this.ensureReturnState();
      }
      // Import declarations are the file's imports (recorded above), not statements it runs.
      this.hoistVars(file);
      // Statements, not syntax-list children: those can include comment trivia.
      this.liftStatements(
        (file as SourceFile).getStatements().filter((stmt) => !Node.isImportDeclaration(stmt)),
      );
      // An exported name is observed: one the file binds, an import exported again, or a name the
      // fragment exports without binding it (free). So is a name a module statement declares
      // (#1290): it is the module's, and the atoms that read it read this value.
      const observed = exportedBindingNames(file);
      for (const name of moduleDeclaredNames(file))
        if (!observed.includes(name)) observed.push(name);
      // One result, naming each declared value (#1292): two names with one value stay two, and a
      // name that is undefined stays one, as a list of results would not keep them.
      // A completion's TypeScript form names the returned flag and value (emit-ts): read back, they
      // are the record's first two inputs, as lifting the fragment itself gives them.
      const emittedCompletion = observed[0] === RETURNED_NAME && observed[1] === RETURN_VALUE_NAME;
      const named = emittedCompletion ? observed.slice(2) : observed;
      const values = named.map((name) => this.resolveIdentifier(name));
      if (returns || emittedCompletion) {
        const record = returns
          ? [this.env.get(RETURN_DONE) as ValueId, this.env.get(RETURN_VALUE) as ValueId]
          : [this.resolveIdentifier(RETURNED_NAME), this.resolveIdentifier(RETURN_VALUE_NAME)];
        const [completion] = this.emit("op", [...record, ...values], 1, {
          origin: { kind: "Completes" },
          label: `${COMPLETES}${JSON.stringify(named)}`,
        });
        this.obs.push(completion as ValueId);
        return;
      }
      const [declared] = this.emit("op", values, 1, {
        origin: { kind: "Declares" },
        label: `${DECLARES}${JSON.stringify(observed)}`,
      });
      this.obs.push(declared as ValueId);
    }
  }

  private liftFunction(fn: FunctionLike, paramOffset = 0): void {
    for (const name of cellNames(fn)) this.cells.add(name);
    // A derived constructor with an arrow made before its `super(..)` that reads `this` when it
    // runs (#1330): the receiver is a cell from the start, which the call writes.
    if (
      this.derived &&
      Node.isConstructorDeclaration(fn) &&
      (arrowReadsThisBeforeSuper(fn) || superInTry(fn))
    ) {
      this.cells.add(THIS);
      const [cell] = this.emit("op", [this.undefinedValue()], 1, {
        origin: { kind: "ObjectLiteral", text: "this" },
        label: 'object:["value"]',
      });
      this.env.set(THIS, cell as ValueId);
    }
    // A TypeScript `this:` parameter types the receiver and is erased: it is no argument (#1370).
    for (const [index, param] of fn
      .getParameters()
      .filter((p) => p.getName() !== "this")
      .entries()) {
      const nameNode = param.getNameNode();
      // A default applies when the argument is undefined; a pattern reads each member (#1276). A
      // parameter with one is marked (`1=`), as a rest one is (`1...`): together they are the
      // function's `length` (#1370). A default of `undefined` changes no value, only the length.
      const init = param.getInitializer();
      // A parameter declared a primitive (`x: number`, `s: string | undefined`) is one: the contract
      // says so, and an operator on it converts no object (#1370). It is marked in the label (`0:prim`),
      // so the graph says it of itself and a lowering declares it again.
      const primitive = declaredPrimitive(param);
      const [value] = this.emit("param-source", [], 1, {
        origin: { kind: "Parameter", text: truncate(nameNode.getText()) },
        label: `${paramOffset + index}${primitive ? PRIMITIVE_PARAM : ""}${param.isRestParameter() ? "..." : init !== undefined ? "=" : ""}`,
      });
      if (primitive) this.knownPrimitive.add(value as ValueId);
      const noOp =
        init !== undefined &&
        Node.isIdentifier(init) &&
        init.getText() === "undefined" &&
        !this.env.has("undefined");
      this.bindPattern(
        nameNode,
        init !== undefined && !noOp ? this.withDefault(value as ValueId, init) : (value as ValueId),
      );
    }
    // A constructor's parameter property (`constructor(private readonly x: T)`) is the write
    // `this.x = x` before its body runs (#1297).
    if (Node.isConstructorDeclaration(fn))
      for (const param of fn.getParameters()) {
        if (param.getScope() === undefined && !param.isReadonly()) continue;
        const name = param.getName();
        this.emit("op", [this.thisValue(), this.resolveIdentifier(name)], 1, {
          origin: { kind: "Write" },
          label: `.${name}=`,
        });
      }
    const body = fn.getBody();
    if (body === undefined) return;
    if (Node.isBlock(body)) {
      this.exitMode = "function";
      this.hoistVars(body);
      const exited = this.liftStatements(body.getStatements(), []);
      // Returns on some paths: the observation is the value of the return state at the end. With
      // no return state, a body that falls off its end returns undefined.
      if (this.env.has(RETURN_DONE)) this.obs.push(this.env.get(RETURN_VALUE) as ValueId);
      else if (!exited) this.obs.push(this.undefinedValue());
    } else {
      // Arrow with expression body: the expression is the observation.
      this.obs.push(this.liftExpr(body));
    }
  }

  /**
   * `var` is function-scoped and hoisted (#1173): a name it declares inside a nested block
   * (`if (c) var r = 1;`) is the function's from its start, `undefined` until assigned, so a read
   * after the block reads it, not a free name. A parameter of that name keeps its value.
   */
  private hoistVars(body: Node): void {
    const inLoops = new Set(nestedVarNames(body, true));
    for (const name of nestedVarNames(body)) {
      if (this.env.has(name)) continue;
      // A var in a loop that a closure shares (#1370): one cell for every pass, made here, which
      // its declaration writes.
      if (this.cells.has(name) && inLoops.has(name)) {
        const [cell] = this.emit("op", [this.undefinedValue()], 1, {
          origin: { kind: "ObjectLiteral", text: truncate(name) },
          label: 'object:["value"]',
        });
        this.hoistedCells.add(name);
        this.env.set(name, cell as ValueId);
        continue;
      }
      this.env.set(name, this.undefinedValue());
    }
    // A var of a try's blocks under a loop or a branch (#1370): its cell is the function's, made
    // here, so it keeps its value from pass to pass and a read after the loop or branch sees it.
    // lowerTry makes the cell of one in a try that is a statement of the body, or of its blocks.
    for (const name of nestedTryVarNames(body)) {
      if (this.env.has(name)) continue;
      this.cells.add(name);
      const [cell] = this.emit("op", [this.undefinedValue()], 1, {
        origin: { kind: "ObjectLiteral", text: truncate(name) },
        label: 'object:["value"]',
      });
      this.env.set(name, cell as ValueId);
    }
  }

  // --- statements ---

  /**
   * Lifts a statement list. Function declarations are bound before the statements run
   * (hoisting), so a call that precedes the declaration resolves to it. A function is
   * hoisted only when every name it reads that is declared in this list is already
   * bound; otherwise it is bound at its own position. The deferred case is sound: a
   * call before that position resolves to an unknown, never to a missing edge.
   */
  /**
   * `cont` is what runs after the list, up to the end of the function, when that is known. An `if`
   * that exits on some paths takes the rest of the list and `cont` onto both of its sides, so every
   * path ends in an exit and the exits join in one total `if` (#1276). Returns true when every path
   * through the list exits, so the continuation has been lifted.
   */
  private liftStatements(stmts: readonly Node[], cont?: readonly Node[]): boolean {
    const declared = new Set<string>();
    for (const stmt of stmts) {
      if (Node.isVariableStatement(stmt)) {
        for (const decl of stmt.getDeclarations()) {
          for (const name of patternNames(decl.getNameNode())) declared.add(name);
        }
      } else if (Node.isFunctionDeclaration(stmt) || Node.isClassDeclaration(stmt)) {
        // A class too (#1330): a function hoisted over it reads it through a cell.
        const name = stmt.getName();
        if (name !== undefined) declared.add(name);
      }
    }
    const hoistedNames = new Set<string>();
    // The names made cells ahead of their declarations in this scope.
    const cellsHere = new Set<string>();
    // Names declared in the list by `var`: hoisted as undefined, as JavaScript hoists them. A `let`,
    // `const` or class read before its declaration throws, so a function reading one is not hoisted
    // over it: it is bound where it stands, and the name stays reported.
    // A `let`, `const` or class too (#1330): a function declaration is hoisted over it, as
    // JavaScript hoists it, and reads it through a cell when it runs. (Run before the declaration,
    // JavaScript throws; the cell gives undefined.)
    const declaredValues = new Set<string>();
    for (const stmt of stmts) {
      if (Node.isVariableStatement(stmt))
        for (const decl of stmt.getDeclarations())
          for (const name of patternNames(decl.getNameNode())) declaredValues.add(name);
      else if (Node.isClassDeclaration(stmt) && stmt.getName() !== undefined)
        declaredValues.add(stmt.getName() as string);
    }
    // A function declaration is hoisted, as JavaScript hoists it (#1173). A later-declared value it
    // reads is a cell from here, holding undefined until its declaration writes it, so the function
    // sees the value it has when it runs. One that reads a later function waits for it: passes repeat
    // until no more can be hoisted, and the rest are bound where they stand.
    let progress = true;
    while (progress) {
      progress = false;
      for (const stmt of stmts) {
        if (!Node.isFunctionDeclaration(stmt)) continue;
        const name = stmt.getName();
        if (name === undefined || hoistedNames.has(name)) continue;
        // Already bound by the list it was hoisted in (a tail lifted again on a side), when this
        // side still has the binding; a side that does not is bound again (#1330).
        if (this.hoisted.has(stmt.compilerNode) && this.env.has(name)) {
          hoistedNames.add(name);
          progress = true;
          continue;
        }
        const reads = this.readNamesOf(stmt).filter(
          (read) => read !== name && declared.has(read) && !hoistedNames.has(read),
        );
        if (reads.some((read) => !declaredValues.has(read))) continue;
        for (const read of reads) this.hoistCell(read, cellsHere);
        this.bindFunctionDeclaration(stmt, name);
        this.hoisted.add(stmt.compilerNode);
        hoistedNames.add(name);
        progress = true;
      }
    }
    // A closure a statement makes (a class's method, a function expression) runs later, and reads a
    // name the list declares after the statement when it runs (#1368: a class's method returning a
    // class declared below it). As for a hoisted function, the name is a cell from here, which its
    // declaration writes; a read outside any closure, before the declaration, is JavaScript's error.
    const declaredAt = new Map<string, number>();
    stmts.forEach((stmt, i) => {
      if (Node.isVariableStatement(stmt))
        for (const decl of stmt.getDeclarations())
          for (const name of patternNames(decl.getNameNode()))
            if (!declaredAt.has(name)) declaredAt.set(name, i);
      if (Node.isClassDeclaration(stmt) && stmt.getName() !== undefined)
        if (!declaredAt.has(stmt.getName() as string)) declaredAt.set(stmt.getName() as string, i);
    });
    if (declaredAt.size > 0)
      stmts.forEach((stmt, i) => {
        if (Node.isFunctionDeclaration(stmt)) return;
        for (const fn of outermostClosures(stmt))
          for (const read of this.readNamesOf(fn)) {
            const at = declaredAt.get(read);
            if (at === undefined || at <= i || hoistedNames.has(read)) continue;
            // The list's own declaration only where no scope inside the statement declares the
            // name again (a block's own `const r` that the closure reads).
            const outer = descendantsOfKind(fn, SyntaxKind.Identifier).some(
              (id) => id.getText() === read && isValueRead(id) && !declaredWithin(id, stmt),
            );
            if (outer) this.hoistCell(read, cellsHere);
          }
      });
    // Function declarations that call one another (#1349): each is a cell from here, and each
    // declaration writes its cell, before any statement runs, as JavaScript hoists them. A function
    // that reads a later `let`, `const` or class is still bound where it stands.
    const waiting = new Map<string, import("ts-morph").FunctionDeclaration>();
    for (const stmt of stmts) {
      const name = Node.isFunctionDeclaration(stmt) ? stmt.getName() : undefined;
      if (name !== undefined && !hoistedNames.has(name) && !this.hoisted.has(stmt.compilerNode))
        waiting.set(name, stmt as import("ts-morph").FunctionDeclaration);
    }
    const blockers = new Map(
      [...waiting].map(([name, stmt]) => [
        name,
        this.readNamesOf(stmt).filter(
          (read) => read !== name && declared.has(read) && !hoistedNames.has(read),
        ),
      ]),
    );
    let pruned = true;
    while (pruned) {
      pruned = false;
      for (const [name, reads] of blockers)
        if (reads.some((read) => !declaredValues.has(read) && !blockers.has(read))) {
          blockers.delete(name);
          pruned = true;
        }
    }
    if (blockers.size > 0) {
      for (const [name, reads] of blockers) {
        this.hoistCell(name, cellsHere);
        for (const read of reads) if (!blockers.has(read)) this.hoistCell(read, cellsHere);
      }
      for (const [name] of blockers) {
        const stmt = waiting.get(name) as import("ts-morph").FunctionDeclaration;
        this.bindFunctionDeclaration(stmt, name);
        this.hoisted.add(stmt.compilerNode);
        hoistedNames.add(name);
      }
    }
    // A closure made before a later `var` it reads (`o.f = function () { return K }; … var K = 10`),
    // or in the `var`'s own initializer (`var m = function () { return m.cache }`), reads the binding
    // when it runs, not the value when it is made: the name is a cell from here.
    // (Each statement's closures, found once: a scope of many declarations asks of each earlier one.)
    const fnsOf: (Node[] | undefined)[] = [];
    const closures = (k: number): Node[] => {
      let f = fnsOf[k];
      if (f === undefined) fnsOf[k] = f = functionsWithin(stmts[k] as Node);
      return f;
    };
    let lastWithClosure = -1;
    for (const [j, stmt] of stmts.entries()) {
      if (!Node.isVariableStatement(stmt)) continue;
      const isVar = stmt.getDeclarationKind() === VariableDeclarationKind.Var;
      for (let k = lastWithClosure + 1; k <= j; k++)
        if (closures(k).length > 0) lastWithClosure = k;
      for (const decl of stmt.getDeclarations())
        for (const name of patternNames(decl.getNameNode())) {
          // A closure reads this binding only where no scope between it and this one declares
          // the name again (#1292): an inner block's own `const r` is the `r` its closure reads.
          const readsThis = (fn: Node): boolean =>
            this.readNamesOf(fn).includes(name) && !declaredBetween(fn, name, stmt.getParent());
          const readEarlier =
            stmts
              .slice(0, Math.min(isVar ? j + 1 : j, lastWithClosure + 1))
              .some((_, k) => closures(k).some(readsThis)) ||
            // A closure in a let's or const's own initializer that reads it when it runs, after
            // the initializer (#1330): `const c = eos(s, () => c())`. One that is the initializer
            // itself is `function-self`.
            (!isVar && closures(j).some((fn) => readsThis(fn) && constInitializedBy(fn) !== name));
          // A `let` or `const` too, read by a closure made before it, which runs after it is
          // initialized (#1297); or assigned by a closure in its own initializer (`let id =
          // setTimeout(() => { id = null })`). A const arrow calling itself is `function-self`.
          const writtenByOwn =
            !isVar &&
            closures(j).some((fn) =>
              assignmentTargets(fn).some((t) => Node.isIdentifier(t) && t.getText() === name),
            );
          if (readEarlier || writtenByOwn) this.hoistCell(name, cellsHere);
        }
    }
    for (const [i, written] of stmts.entries()) {
      // The rest of a scope a block took: the block's names are the scope's again (#1330).
      const scope = this.tailScopes.get(written.compilerNode);
      if (scope !== undefined) this.restoreScope(scope);
      // A switch whose clauses each end in an exit is the if chain it means (#1276).
      const stmt = Node.isSwitchStatement(written)
        ? (this.lowerSwitch(written) ?? this.lowerSwitchAsPass(written) ?? written)
        : Node.isTryStatement(written)
          ? (this.lowerTry(written) ?? written)
          : written;
      // The rest of the list, and with it the rest of the function (`cont`, when it is known), are
      // made only for a statement that takes or guards them: a raised C function's body is a list of
      // thousands of statements, and copying the rest at each was quadratic (#1517).
      let restMemo: Node[] | undefined;
      const rest = (): Node[] => {
        restMemo ??= stmts.slice(i + 1);
        return restMemo;
      };
      let fullMemo: Node[] | undefined;
      const full = (): Node[] => {
        fullMemo ??= [...rest(), ...(cont ?? [])];
        return fullMemo;
      };
      const known = cont !== undefined;
      const more = i + 1 < stmts.length;
      if (this.bodyExits !== undefined) {
        // Not an if whose only exits are throws (#1292): a throw ends its path, so the rest of the
        // body is the rest of every path that goes on, as in a function. A for loop's update is not
        // part of its body, but a while loop's is: taking the rest made them two graphs.
        if (
          Node.isIfStatement(stmt) &&
          known &&
          this.holdsLoopExit(stmt, this.bodyExits.node) &&
          !this.throwsOnlyIn(stmt, this.bodyExits.node)
        ) {
          // Past a few such ifs on one path, the rest of the body is lifted once, guarded by the
          // exits: taking it on both sides doubled it at each (inflate: 3.1M nodes, #1444).
          if (this.tailCopies >= MAX_TAIL_COPIES) {
            this.guardLoopTail(stmt, full());
            return true;
          }
          const elseNode = stmt.getElseStatement();
          this.tailCopies++;
          try {
            this.liftIf(
              stmt,
              {
                whenTrue: [stmt.getThenStatement(), ...full()],
                whenFalse: [...(elseNode !== undefined ? [elseNode] : []), ...full()],
              },
              "join",
            );
          } finally {
            this.tailCopies--;
          }
          return true;
        }
        // The rest of the body is not known here (a guarded tail's statement, see guardLoopTail): an
        // if that exits on some paths guards the rest of this list by its flags, as past the bound.
        // Lifted unguarded, the rest ran on the paths that continued (#1370).
        if (
          Node.isIfStatement(stmt) &&
          !known &&
          more &&
          this.holdsLoopExit(stmt, this.bodyExits.node) &&
          !this.throwsOnlyIn(stmt, this.bodyExits.node)
        ) {
          this.guardLoopTail(stmt, rest());
          return false;
        }
        const blockCont = Node.isBlock(stmt) && known ? full() : undefined;
        if (this.liftStatement(stmt, blockCont)) return true;
        continue;
      }
      // A loop that returns: after it, the function returns its value when it returned, and runs the
      // rest otherwise, as the two sides of a total if.
      if (known && this.exitMode === "function" && isLoopStatement(stmt) && loopReturns(stmt)) {
        // A condition that assigns is tested in the body, as liftLoop does.
        const tested =
          Node.isWhileStatement(stmt) || Node.isForStatement(stmt) || Node.isDoStatement(stmt)
            ? this.testedInBody(stmt)
            : undefined;
        const flags = this.liftLoopWithExits(tested ?? stmt);
        if (flags !== undefined) {
          this.exitAfterLoop(flags.ret, flags.retv, full());
          return true;
        }
      }
      // A loop that returns where the rest of the function is not known (under the return state):
      // its return is a partial return on the paths where it returned, and the rest is guarded.
      if (
        !known &&
        this.exitMode === "function" &&
        this.env.has(RETURN_DONE) &&
        this.returnFrames[this.returnFrames.length - 1] === undefined &&
        isLoopStatement(stmt) &&
        loopReturns(stmt)
      ) {
        const tested =
          Node.isWhileStatement(stmt) || Node.isForStatement(stmt) || Node.isDoStatement(stmt)
            ? this.testedInBody(stmt)
            : undefined;
        const flags = this.liftLoopWithExits(tested ?? stmt);
        if (flags !== undefined) {
          const done = this.env.get(RETURN_DONE) as ValueId;
          const current = this.env.get(RETURN_VALUE) as ValueId;
          const [first] = this.emit("sel", [done, current, flags.retv], 1, {
            origin: { kind: "ReturnSelect" },
          });
          const [value] = this.emit("sel", [flags.ret, first as ValueId, current], 1, {
            origin: { kind: "ReturnSelect" },
          });
          const [flag] = this.emit("literal-source", [], 1, {
            origin: { kind: "TrueKeyword", text: "true" },
            label: "true",
          });
          const [nowDone] = this.emit("sel", [flags.ret, flag as ValueId, done], 1, {
            origin: { kind: "ReturnSelect" },
          });
          this.env.set(RETURN_VALUE, value as ValueId);
          this.env.set(RETURN_DONE, nowDone as ValueId);
          if (more) this.guardTail(rest());
          return false;
        }
      }
      // Past the bound (#1444): the if is lifted once, its returns (a loop's in it too) going to the
      // return state, and the rest once, where none has returned. Inside a total side too, whose own
      // returns each end their path: the side's value is then that state's (fallOffValue).
      // So is an if holding a loop that returns whose rest is too long to take on both sides
      // (canTakeTail's bound): lifted without it, the loop could not return, and was opaque, its
      // return a second observation (#1370: SQLite's multiSelectByMerge).
      if (
        Node.isIfStatement(stmt) &&
        known &&
        this.exitMode === "function" &&
        twiceTakers(stmt, true) > 0 &&
        (this.tailCopies >= MAX_TAIL_COPIES ||
          (this.returnFrames.length === 0 &&
            holdsReturningLoop(stmt) &&
            full().reduce((n, t) => n + t.getText().length, 0) > TAIL_COPY_SIZE))
      ) {
        this.ensureReturnState();
        this.inReturnFrame(undefined, () => this.liftStatement(stmt));
        if (full().length > 0) this.guardTail(full());
        return false;
      }
      if (Node.isIfStatement(stmt) && known && this.canTakeTail(stmt, full())) {
        const elseNode = stmt.getElseStatement();
        // Counted when both sides take the rest (it is lifted twice): canTakeTail bounds them.
        const twice = twiceTakers(stmt, true) > 0;
        if (twice) this.tailCopies++;
        try {
          this.liftIf(stmt, {
            whenTrue: [stmt.getThenStatement(), ...full()],
            whenFalse: [...(elseNode !== undefined ? [elseNode] : []), ...full()],
          });
        } finally {
          if (twice) this.tailCopies--;
        }
        return true;
      }
      const blockCont =
        Node.isBlock(stmt) && known && this.blockMayTake(stmt, full()) ? full() : undefined;
      if (this.liftStatement(stmt, blockCont)) return true;
      // An exit on some paths that no if could take the rest for: the rest runs only on the paths
      // that have not exited, under the return state (the fallback). A loop's return in the
      // statement is one too (#1444): it returned under the return state.
      if (
        (containsDirectExit(stmt) || containsExitOrLoopReturn(stmt)) &&
        !(Node.isIfStatement(stmt) && throwsOnly(stmt)) &&
        more &&
        this.env.has(RETURN_DONE)
      ) {
        this.guardTail(rest());
        return false;
      }
    }
    return false;
  }

  private switchCount = 0;

  /**
   * A switch as a block that evaluates the discriminant once and tests the cases in order with
   * `===`: `{ const $s = d; if ($s === a || $s === b) { ... } else if (...) ... else { default } }`.
   * Undefined when the switch is not that: a clause that falls into the next, a break that is not
   * the clause's last statement, or a case expression that does more than produce a value.
   */
  private lowerSwitch(sw: import("ts-morph").SwitchStatement): Node | undefined {
    const tmp = `$switch${this.switchCount++}`;
    const arms = switchArms(sw);
    if (arms === undefined) return undefined;
    const test = (exprs: readonly string[]): string =>
      exprs.map((e) => `${tmp} === (${e})`).join(" || ");
    const fallback = arms.find((arm) => arm.isDefault);
    const chained = arms.filter((arm) => !arm.isDefault || arm.tests.length > 0);
    let text = fallback !== undefined ? `{\n${fallback.body}\n}` : "";
    for (const arm of [...chained].reverse()) {
      // An arm that is also the default runs when nothing else matches, so it is the else too.
      text = `if (${arm.tests.length > 0 ? test(arm.tests) : "false"}) {\n${arm.body}\n}${text !== "" ? ` else ${text}` : ""}`;
    }
    const source = `${syntheticFunction(sw)} __switch() {\n{\nconst ${tmp} = (${sw.getExpression().getText()});\n${text}\n}\n}`;
    const file = syntheticFile(sw, "__switch", source);
    return this.noteExits(
      file.getFunctions()[0]?.getBody()?.asKind(SyntaxKind.Block)?.getStatements()[0],
    );
  }

  private tryCount = 0;

  /**
   * A class as one operation over its members (#1276, #1330): the constructor, then each member in
   * order, its label naming each member's kind, name and whether it is static. A member reads the
   * class's own name as `class-self`.
   *
   * - A method, accessor or the constructor is its closure.
   * - A field (`x = e`, `static y = e`) is its initializer: a closure run with the instance (or the
   *   class) as its receiver, when the instance is made (or the class defined), in order. A field
   *   with no initializer is `undefined`'s; one whose initializer is `(() => { body })()` is `body`'s
   *   (the TypeScript lowering writes an initializer so).
   * - A static block (`static { .. }`) is a closure run with the class as its receiver, in order.
   * - A computed name (`[k]`), or a name that is not an identifier (`"a-b"`, `1`), is the key's
   *   value: an input before the member's closure, evaluated when the class is defined, in member
   *   order. Its entry's name is null.
   *
   * - A private name (`#x`) is the member's name: reads and writes of it (`o.#x`) are labelled with
   *   it, and resolve to the nearest enclosing class that declares it.
   *
   * Undefined when it is not that: a parameter property, a decorator, or a member that is not one
   * of these.
   */
  private liftClass(
    node: import("ts-morph").ClassDeclaration | import("ts-morph").ClassExpression,
  ): ValueId | undefined {
    if (node.getDecorators().length > 0) return undefined;
    // Its name is identity, as a function's is (#1825): its own, or the one it is given where it is
    // written; one a computed key gives is known only when the code runs.
    const className: GivenName =
      node.getName() ??
      (Node.isClassExpression(node)
        ? inferredName(node)
        : node.isDefaultExport()
          ? "default"
          : undefined);
    if (className === COMPUTED_NAME) return undefined;
    const members = node.getMembers().filter((m) => !isTypeOnlyMember(m));
    for (const m of members) {
      // A parameter property is rewritten as what it means (rewriteClass, #1292).
      if (Node.isConstructorDeclaration(m)) continue;
      if (Node.isClassStaticBlockDeclaration(m)) continue;
      if (
        !(
          Node.isMethodDeclaration(m) ||
          Node.isGetAccessorDeclaration(m) ||
          Node.isSetAccessorDeclaration(m) ||
          Node.isPropertyDeclaration(m)
        )
      )
        return undefined;
      if (!Node.isPropertyDeclaration(m) && m.getBody() === undefined) return undefined;
    }
    // Fields and static blocks are lifted as the methods they mean, and a computed name as an
    // identifier, from a copy of the file with the class rewritten so: the members' scopes are the
    // file's, so what they read and what is assigned around them are as written.
    const rewritten = this.rewriteClass(node, members);
    if (rewritten === undefined) return undefined;
    // `extends P` is evaluated first: the parent is the class's first input, `["extends"]` its
    // first entry (#1276). An `implements` clause is a type and computes nothing.
    const heritage = node.getExtends();
    const parent = heritage !== undefined ? this.liftExpr(heritage.getExpression()) : undefined;
    const self = node.getName();
    const entries: unknown[] = [];
    const values: ValueId[] = [];
    let ctor: { entry: unknown; value: ValueId } | undefined;
    for (const [i, m] of members.entries()) {
      const fn = rewritten[i] as FunctionLike;
      if (Node.isConstructorDeclaration(m)) {
        if (m.getBody() === undefined) continue;
        const value = this.liftClosure(fn, undefined, self);
        if (value === undefined) return undefined;
        ctor = { entry: ["constructor"], value };
        continue;
      }
      if (Node.isClassStaticBlockDeclaration(m)) {
        const value = this.liftClosure(fn, undefined, self);
        if (value === undefined) return undefined;
        entries.push(["block"]);
        values.push(value);
        continue;
      }
      const nameNode = m.getNameNode();
      // A computed or literal name: the key's value, now, in member order.
      let name: string | null = null;
      // A private name (`#x`) is a name, not a key: it is its class's own, resolved where it is
      // written to the nearest class that declares it.
      if (Node.isIdentifier(nameNode) || Node.isPrivateIdentifier(nameNode))
        name = nameNode.getText();
      else
        values.push(
          this.liftExpr(
            Node.isComputedPropertyName(nameNode) ? nameNode.getExpression() : (nameNode as Node),
          ),
        );
      const kind = Node.isPropertyDeclaration(m)
        ? "field"
        : Node.isMethodDeclaration(m)
          ? "method"
          : Node.isGetAccessorDeclaration(m)
            ? "get"
            : "set";
      const value = this.liftClosure(fn, undefined, self);
      if (value === undefined) return undefined;
      entries.push([kind, name, m.isStatic()]);
      values.push(value);
    }
    if (ctor !== undefined) {
      entries.unshift(ctor.entry);
      values.unshift(ctor.value);
    }
    if (parent !== undefined) {
      entries.unshift(["extends"]);
      values.unshift(parent);
    }
    // Defining a class with a static field or block runs code: it is ordered among the heap
    // operations, as a call is.
    const runsAtDefinition = entries.some(
      (e) => Array.isArray(e) && (e[0] === "block" || (e[0] === "field" && e[2] === true)),
    );
    return this.emit("op", values, 1, {
      // An anonymous class is named where it is written, as a function is (NamedEvaluation).
      origin: {
        kind: "Class",
        text: truncate(className ?? "class"),
      },
      label: `class:${labelJson(entries)}`,
      ...(className !== undefined && className !== "" ? { name: className } : {}),
      ...(runsAtDefinition ? { heap: true } : {}),
    })[0] as ValueId;
  }

  /**
   * Each member of a class as the function it lifts as, in the same order: a method, accessor or
   * constructor as itself (renamed when its name is not an identifier), a field as a method that
   * returns its initializer, a static block as a static method. Members that need no rewriting are
   * returned as they are; otherwise from a copy of the file with the class rewritten.
   */
  private rewriteClass(
    node: import("ts-morph").ClassDeclaration | import("ts-morph").ClassExpression,
    members: readonly Node[],
  ): (FunctionLike | undefined)[] | undefined {
    const plain = (m: Node): boolean =>
      (Node.isConstructorDeclaration(m) && parameterProperties(m).length === 0) ||
      ((Node.isMethodDeclaration(m) ||
        Node.isGetAccessorDeclaration(m) ||
        Node.isSetAccessorDeclaration(m)) &&
        (Node.isIdentifier(m.getNameNode()) || Node.isPrivateIdentifier(m.getNameNode())));
    if (members.every(plain)) return members.map((m) => m as FunctionLike);
    const file = node.getSourceFile();
    let text = file.getFullText();
    const edits: [number, number, string][] = [];
    for (const [i, m] of members.entries()) {
      if (plain(m)) continue;
      // A parameter property (`constructor(public readonly x: T)`) is a parameter and an assignment
      // to the receiver, at the start of the body, or after its `super(..)` in a derived class
      // (#1292): TypeScript's meaning, and its lowering.
      if (Node.isConstructorDeclaration(m)) {
        const body = m.getBody();
        if (body === undefined || !Node.isBlock(body)) return undefined;
        const props = parameterProperties(m);
        for (const param of props)
          for (const mod of param.getModifiers()) edits.push([mod.getStart(), mod.getEnd(), ""]);
        const assigns = props
          .map((param) => `this.${param.getName()} = ${param.getName()};`)
          .join(" ");
        if (node.getHeritageClauses().some((h) => h.getToken() === SyntaxKind.ExtendsKeyword)) {
          const call = body
            .getStatements()
            .find(
              (st) =>
                Node.isExpressionStatement(st) &&
                Node.isCallExpression(st.getExpression()) &&
                (st.getExpression() as import("ts-morph").CallExpression)
                  .getExpression()
                  .getKind() === SyntaxKind.SuperKeyword,
            );
          if (call === undefined) return undefined;
          edits.push([call.getEnd(), call.getEnd(), ` ${assigns}`]);
        } else edits.push([body.getStart() + 1, body.getStart() + 1, ` ${assigns}`]);
        continue;
      }
      if (Node.isClassStaticBlockDeclaration(m)) {
        edits.push([m.getStart(), m.getEnd(), `static __yk_member${i}() ${staticBody(m)}`]);
        continue;
      }
      if (Node.isPropertyDeclaration(m)) {
        const body = initializerBody(m.getInitializer());
        edits.push([
          m.getStart(),
          m.getEnd(),
          `${m.isStatic() ? "static " : ""}__yk_member${i}() ${body}`,
        ]);
        continue;
      }
      // A method or accessor whose name is not an identifier: the same member, renamed.
      const nameNode = (m as import("ts-morph").MethodDeclaration).getNameNode();
      edits.push([nameNode.getStart(), nameNode.getEnd(), `__yk_member${i}`]);
    }
    for (const [from, to, replacement] of edits.sort((a, b) => b[0] - a[0]))
      text = text.slice(0, from) + replacement + text.slice(to);
    const copy = syntheticFile(file, "__class", text);
    const at = node.getStart();
    const cls = [
      ...descendantsOfKind(copy, SyntaxKind.ClassDeclaration),
      ...descendantsOfKind(copy, SyntaxKind.ClassExpression),
    ].find((c) => c.getStart() === at);
    if (cls === undefined) return undefined;
    const out = cls.getMembers().filter((m) => !isTypeOnlyMember(m));
    if (out.length !== members.length) return undefined;
    // A field a function or class initializes names it (`f = () => ..` is named `f`, #1825); in the
    // copy the initializer is returned by a method, so its name is kept with that return.
    for (const [i, m] of members.entries()) {
      if (!Node.isPropertyDeclaration(m)) continue;
      let init = m.getInitializer();
      while (init !== undefined && Node.isParenthesizedExpression(init))
        init = init.getExpression();
      const anonymous =
        init !== undefined &&
        (Node.isArrowFunction(init) ||
          ((Node.isFunctionExpression(init) || Node.isClassExpression(init)) &&
            init.getName() === undefined));
      if (!anonymous) continue;
      const body = (out[i] as import("ts-morph").MethodDeclaration).getBody();
      const ret = body !== undefined && Node.isBlock(body) ? body.getStatements()[0] : undefined;
      if (ret === undefined || !Node.isReturnStatement(ret)) return undefined;
      fieldNames.set(ret.compilerNode, keyName(m.getNameNode()));
    }
    return out.map((m) => m as FunctionLike);
  }

  /**
   * A try statement as the call it means (#1276): `__yakccTry(() => { body }, (e) => { handler })`, a
   * platform primitive that runs the body and, when it throws, the handler on what it threw. A return
   * inside returns `[1, value]` from its closure, and the call is followed by
   * `if ($t[0] === 1) return $t[1]`; the closures end with `return [0]`. Outer names the blocks assign
   * are cells (see cellNames), so the closures share them. Undefined when it is not that: a finally,
   * a var (it belongs to the function, not the block), a yield or an await, or a break or continue that
   * leaves the statement.
   */
  private lowerTry(t: import("ts-morph").TryStatement): Node | undefined {
    const shape = tryShape(t);
    if (shape === undefined) return undefined;
    const { parts, vars, awaits, yields, leaves } = shape;
    const handler = t.getCatchClause();
    const finalizer = t.getFinallyBlock();
    const returns = parts.flatMap((part) =>
      descendantsOfKind(part, SyntaxKind.ReturnStatement).filter(
        (r) => !isInsideNestedFunction(r, part),
      ),
    );
    const completes = returns.length > 0 || leaves.length > 0;
    const full = t.getSourceFile().getFullText();
    const n = this.tryCount++;
    // A generator closure has its own receiver: the statement's is read through a name (#1330).
    const owner = t.getAncestors().find((x) => isFunctionLikeNode(x));
    const self = `$self${n}`;
    const receivers = yields
      ? parts.flatMap((part) =>
          descendantsOfKind(part, SyntaxKind.ThisKeyword).filter((k) => receiverOwner(k) === owner),
        )
      : [];
    const rewrite = (block: import("ts-morph").Block): string => {
      const start = block.getStart() + 1;
      const end = block.getEnd() - 1;
      const edits: { from: number; to: number; text: string }[] = [];
      for (const r of returns) {
        if (r.getStart() < start || r.getEnd() > end) continue;
        const expr = r.getExpression();
        const value = expr === undefined ? "undefined" : `(${expr.getText()})`;
        edits.push({ from: r.getStart(), to: r.getEnd(), text: `return [1, ${value}];` });
      }
      for (const k of receivers)
        if (k.getStart() >= start && k.getEnd() <= end)
          edits.push({ from: k.getStart(), to: k.getEnd(), text: self });
      // A break or continue of the loop around the statement is `[2]` or `[3]` (#1330).
      for (const j of leaves) {
        if (j.getStart() < start || j.getEnd() > end) continue;
        const code = Node.isBreakStatement(j) ? 2 : 3;
        edits.push({ from: j.getStart(), to: j.getEnd(), text: `return [${code}];` });
      }
      // `var x = v` inside is the assignment `x = v` of the function's x, declared before the call.
      for (const list of descendantsOfKind(block, SyntaxKind.VariableDeclarationList)) {
        if (isInsideNestedFunction(list, block) || list.getDeclarationKind() !== "var") continue;
        const statement = list.getParent();
        const inFor = Node.isForStatement(statement);
        const target = inFor ? list : (statement as Node);
        if (edits.some((e) => e.from <= target.getStart() && target.getEnd() <= e.to)) continue;
        const assigned = list
          .getDeclarations()
          .filter((d) => d.getInitializer() !== undefined)
          .map((d) => `${d.getName()} = (${d.getInitializer()?.getText()})`)
          .join(", ");
        edits.push({
          from: target.getStart(),
          to: target.getEnd(),
          text: inFor ? assigned : `${assigned};`,
        });
      }
      edits.sort((a, b) => b.from - a.from);
      let text = full.slice(start, end);
      for (const e of edits)
        text = `${text.slice(0, e.from - start)}${e.text}${text.slice(e.to - start)}`;
      return completes ? `${text}\nreturn [0];` : text;
    };
    const tmp = `$try${n}`;
    // A block that awaits is an async closure, and the call is of the async primitive, awaited. A
    // block that yields is a generator closure, and the call is of the generator primitive,
    // delegated to (#1330): next, throw and return reach the blocks as they reach the statement.
    const ownerAsync =
      (Node.isFunctionDeclaration(owner) ||
        Node.isFunctionExpression(owner) ||
        Node.isMethodDeclaration(owner)) &&
      owner.isAsync();
    const inAsync = awaits || (yields && ownerAsync);
    const a = inAsync ? "async " : "";
    const closure = (params: string, block: import("ts-morph").Block): string =>
      yields
        ? `${a}function* (${params}) {\n${rewrite(block)}\n}`
        : `${a}(${params}) => {\n${rewrite(block)}\n}`;
    const body = closure("", t.getTryBlock());
    const caught =
      handler !== undefined
        ? closure(handler.getVariableDeclaration()?.getText() ?? "", handler.getBlock())
        : "undefined";
    const last = finalizer !== undefined ? `, ${closure("", finalizer)}` : "";
    const call = yields
      ? `(yield* ${inAsync ? ASYNC_GEN_TRY_PRIMITIVE : GEN_TRY_PRIMITIVE}(${body}, ${caught}${last}))`
      : awaits
        ? `(await ${ASYNC_TRY_PRIMITIVE}(${body}, ${caught}${last}))`
        : `${TRY_PRIMITIVE}(${body}, ${caught}${last})`;
    const wrapper = `${a}function${yields ? "*" : ""} __try()`;
    const after = [
      ...(returns.length > 0 ? [`if (${tmp}[0] === 1) return ${tmp}[1];`] : []),
      ...(leaves.some((j) => Node.isBreakStatement(j)) ? [`if (${tmp}[0] === 2) break;`] : []),
      ...(leaves.some((j) => Node.isContinueStatement(j))
        ? [`if (${tmp}[0] === 3) continue;`]
        : []),
    ];
    const bindSelf = receivers.length > 0 ? `const ${self} = this;\n` : "";
    const source = completes
      ? `${wrapper} {\n{\n${bindSelf}const ${tmp} = ${call};\n${after.join("\n")}\n}\n}`
      : receivers.length > 0
        ? `${wrapper} {\n{\n${bindSelf}${call};\n}\n}`
        : `${wrapper} {\n${call};\n}`;
    // The function's own names declared in the blocks are bound before the call, as JavaScript
    // hoists them; the closures assign them, so they are cells.
    for (const name of vars) {
      if (this.env.has(name)) continue;
      const start = this.undefinedValue();
      // A block's closure assigns it, so it is a cell, a var in a loop inside the block included.
      this.cells.add(name);
      const [cell] = this.emit("op", [start], 1, {
        origin: { kind: "ObjectLiteral", text: truncate(name) },
        label: 'object:["value"]',
      });
      this.env.set(name, cell as ValueId);
    }
    const file = syntheticFile(t, "__try", source);
    // A `super.name` in a block is the method's around the try (#2128): the block's closure is an
    // arrow, which sees the method's `super` where it is written, inside that method.
    const wrapperFn = file.getFunctions()[0];
    if (wrapperFn !== undefined && owner !== undefined)
      loweredTryOwner.set(wrapperFn.compilerNode, owner);
    // The return after the call is the try's returns: in a loop's body, an exit of the loop (#1330).
    return this.noteExits(
      file.getFunctions()[0]?.getBody()?.asKind(SyntaxKind.Block)?.getStatements()[0],
    );
  }

  /**
   * A lowered statement's returns are the function's: in a loop's body, exits of the loop, as the
   * returns of the statement it was lowered from are (#1330).
   */
  private noteExits(lowered: Node | undefined): Node | undefined {
    for (const r of [
      ...(lowered === undefined ? [] : descendantsOfKind(lowered, SyntaxKind.ReturnStatement)),
      ...(lowered === undefined ? [] : descendantsOfKind(lowered, SyntaxKind.BreakStatement)),
      ...(lowered === undefined ? [] : descendantsOfKind(lowered, SyntaxKind.ContinueStatement)),
      // A throw too, as a loop's own throw is (loopJumpsOf), outside a try the lowering holds: a
      // switch's clause that throws is an exit of the loop around it, as the if it lowers to is when
      // written (#1292).
      ...(lowered === undefined
        ? []
        : descendantsOfKind(lowered, SyntaxKind.ThrowStatement)
      ).filter((t) => outermostTry(t, lowered as Node) === undefined),
    ])
      if (!isInsideNestedFunction(r, lowered as Node) && !insideLoop(r, lowered as Node))
        this.loweredExits.add(r.compilerNode);
    return lowered;
  }

  /**
   * Where the rest of a scope starts that a block took (see the Block case of liftStatementInner):
   * the block's own names, with the values they had outside it.
   */
  private readonly tailScopes = new Map<
    import("ts-morph").ts.Node,
    ReadonlyMap<string, ValueId | undefined>
  >();

  /** Puts names back to the values they had outside a block (absent: not bound outside it). */
  private restoreScope(outer: ReadonlyMap<string, ValueId | undefined>): void {
    for (const [name, value] of outer) {
      if (value === undefined) this.env.delete(name);
      else this.env.set(name, value);
    }
  }

  /** The returns of lowered statements (see noteExits). */
  private readonly loweredExits = new Set<import("ts-morph").ts.Node>();

  /**
   * Lifts a guarded loop's body (a condition written as `if (!(c)) break;`) whose only other exits
   * are throws as a body with exits, with no flags (#1292): a branch that throws takes the rest of
   * the body onto its other side, as in a loop with exits, not the rest of the function.
   */
  private withThrowExits<T>(loop: Node, guarded: boolean, body: () => T): T {
    if (!guarded || this.bodyExits !== undefined || !loopJumpsOf(loop).some(Node.isThrowStatement))
      return body();
    this.bodyExits = { node: loop };
    try {
      return body();
    } finally {
      this.bodyExits = undefined;
    }
  }

  /** Whether every exit of a loop a statement holds, written or lowered, is a throw. */
  private throwsOnlyIn(stmt: Node, loop: Node): boolean {
    const jumps = new Set(loopJumpsOf(loop).map((j) => j.compilerNode));
    const exits = stmt
      .getDescendants()
      .filter((d) => jumps.has(d.compilerNode) || this.loweredExits.has(d.compilerNode));
    return exits.length > 0 && exits.every((d) => Node.isThrowStatement(d));
  }

  /** Whether a statement holds an exit of the loop whose body is being lifted. */
  private holdsLoopExit(stmt: Node, loop: Node): boolean {
    return (
      containsLoopJump(stmt, loop) ||
      stmt.getDescendants().some((r) => this.loweredExits.has(r.compilerNode))
    );
  }

  /**
   * Any switch, as one pass of a loop (#1276): the index of the clause to start at (the first case
   * that matches, tested lazily in order, else the default's, else past the end), then each clause
   * in order under `if ($at <= i)`, so a clause falls into the next, and a break leaves the pass.
   * A continue of the loop around it, and a return, set a flag and leave the pass; after it, the
   * loop continues or the function returns (#1330, #1368). Undefined where `switchPassShape` is.
   */
  private lowerSwitchAsPass(sw: import("ts-morph").SwitchStatement): Node | undefined {
    const shape = switchPassShape(sw);
    if (shape === undefined) return undefined;
    const { continues, returns } = shape;
    const clauses = sw.getCaseBlock().getClauses();
    const n = this.switchCount++;
    const tmp = `$switch${n}`;
    const at = `$at${n}`;
    const cont = `$continue${n}`;
    const ret = `$return${n}`;
    const value = `$value${n}`;
    const leaving = new Set([...continues, ...returns].map((c) => c.compilerNode));
    /** A clause's statement as written, with each of the switch's continues and returns a flag's. */
    const textOf = (st: Node): string => {
      let text = st.getText();
      const inside = [
        ...(Node.isContinueStatement(st) || Node.isReturnStatement(st) ? [st] : []),
        ...descendantsOfKind(st, SyntaxKind.ContinueStatement),
        ...descendantsOfKind(st, SyntaxKind.ReturnStatement),
      ]
        .filter((c) => leaving.has(c.compilerNode))
        .sort((a, b) => b.getStart() - a.getStart());
      for (const c of inside) {
        const from = c.getStart() - st.getStart();
        const expr = Node.isReturnStatement(c) ? c.getExpression() : undefined;
        const set = Node.isReturnStatement(c)
          ? `${ret} = true;${expr !== undefined ? ` ${value} = (${expr.getText()});` : ""}`
          : `${cont} = true;`;
        text = `${text.slice(0, from)}{ ${set} break; }${text.slice(c.getEnd() - st.getStart())}`;
      }
      return text;
    };
    const end = clauses.length;
    const fallback = clauses.findIndex((c) => Node.isDefaultClause(c));
    let chain = String(fallback === -1 ? end : fallback);
    for (let i = clauses.length - 1; i >= 0; i--) {
      const c = clauses[i] as Node;
      if (Node.isCaseClause(c))
        chain = `${tmp} === (${c.getExpression().getText()}) ? ${i} : ${chain}`;
    }
    const bodies = clauses
      .map((c, i) => `if (${at} <= ${i}) {\n${c.getStatements().map(textOf).join("\n")}\n}`)
      .join("\n");
    const before =
      (continues.length > 0 ? `let ${cont} = false;\n` : "") +
      (returns.length > 0 ? `let ${ret} = false;\nlet ${value};\n` : "");
    const after =
      (returns.length > 0 ? `\nif (${ret}) return ${value};` : "") +
      (continues.length > 0 ? `\nif (${cont}) continue;` : "");
    const loop = continues.length > 0 ? "while (true) {\n" : "";
    const source = `${syntheticFunction(sw)} __switch() {\n${loop}{\n${before}const ${tmp} = (${sw.getExpression().getText()});\nconst ${at} = ${chain};\ndo {\n${bodies}\n} while (false);${after}\n}\n${continues.length > 0 ? "}\n" : ""}}`;
    // A return in a loop within a clause is now one inside a loop of the pass's: it leaves its own
    // loops as a jump does (#1368).
    const file = normalizeJumps(syntheticFile(sw, "__switchpass", source), (text) =>
      syntheticFile(sw, "__switchpass", text),
    );
    const synthetic = file.getFunctions()[0];
    // A flag a closure in a clause sets (a try's block, lowered, that returns) is a cell, as any
    // name a closure rebinds is (#1292): the function's cells were found before the pass existed.
    if (synthetic !== undefined)
      for (const name of cellNames(synthetic))
        if (name === cont || name === ret || name === value) this.cells.add(name);
    const first = synthetic?.getBody()?.asKind(SyntaxKind.Block)?.getStatements()[0];
    // With a continue, the block sits in a loop of the synthetic function only so it parses: the
    // block is what replaces the switch, inside the real loop, and its continue is that loop's.
    return this.noteExits(
      continues.length > 0 ? first?.asKind(SyntaxKind.WhileStatement)?.getStatement() : first,
    );
  }

  /** Whether an `if` that exits on some paths can take `tail` onto its sides. */
  private canTakeTail(stmt: import("ts-morph").IfStatement, tail: readonly Node[]): boolean {
    if (this.exitMode !== "function" || !containsExitOrLoopReturn(stmt)) return false;
    // A function declaration in the tail binds on each side: hoisted there when what it reads is
    // bound, at its place otherwise.
    // A tail that both sides continue into is lifted twice: bound its size outside a total side.
    const elseNode = stmt.getElseStatement();
    const both =
      !alwaysReturns(stmt.getThenStatement()) &&
      !(elseNode !== undefined && alwaysReturns(elseNode));
    // An if whose only exits are throws, both of whose sides go on, needs no tail: a throw ends its
    // path, so the rest after the if is the rest of every path that goes on (#1292). Taking the tail
    // (twice) or not, by its size, made the same program two graphs: a long one emitted and lifted
    // again crossed the size where a short one's source had not.
    if (both && throwsOnly(stmt)) return false;
    // Each tail taken by both sides doubles what follows it: a chain of such ifs (zlib's deflate:
    // 56 ifs, 18 returns) lifted the rest of the function 2^n times, 1.3M nodes from 503 lines
    // (#1444). Past a few on one path the rest runs under the return state, lifted once.
    // A tail that both sides go on into is not copied onto them (#2006): each such if doubled the
    // rest of the function, 708 nodes from six early returns. The rest runs once, under the return
    // state. Except where a side's exit is a loop's return, which the return state does not carry:
    // that tail is still copied, a bounded number of times as before.
    if (both && !containsLoopReturn(stmt)) return false;
    if (both && this.tailCopies >= MAX_TAIL_COPIES) return false;
    const size = tail.reduce((n, t) => n + t.getText().length, 0);
    return !(both && this.returnFrames.length === 0 && size > TAIL_COPY_SIZE);
  }

  /** How many ifs in a loop body on the current path have taken its rest on both sides. */
  private tailCopies = 0;

  /**
   * Whether a block's statements can run with `tail` after them. The tail reads the names outside
   * the block, as written: the block's own are put back where the tail starts (#1330), so a name
   * the block declares does not refuse it (before, it did: DEC-LIFT-BLOCK-TAIL-SHADOW-001).
   */
  private blockMayTake(block: import("ts-morph").Block, _tail: readonly Node[]): boolean {
    return containsExitOrLoopReturn(block);
  }

  /**
   * The rest of a statement list after an exit on some paths, as the else-side of a branch on the
   * exited flag: its effects happen, and its names change, only on the paths that have not exited.
   */
  /**
   * Whether lifting a node makes a heap operation: by its syntax, or by a name it reads or writes
   * that is a cell or a binding outside the atom, whose reads and writes are heap operations.
   */
  private touchesHeap(node: Node): boolean {
    if (touchesHeap(node)) return true;
    return [node, ...descendantsOfKind(node, SyntaxKind.Identifier)].some(
      (id) =>
        Node.isIdentifier(id) &&
        (this.bindings.has(id.getText()) ||
          (this.cells.has(id.getText()) && this.env.has(id.getText()))),
    );
  }

  /**
   * Whether an expression only produces a value: inert syntax (isInert) that reads no cell and no
   * binding outside the atom, whose reads are heap operations.
   */
  private inert(node: Node): boolean {
    if (!isInert(node)) return false;
    return ![node, ...descendantsOfKind(node, SyntaxKind.Identifier)].some(
      (id) =>
        Node.isIdentifier(id) &&
        isValueRead(id) &&
        (this.bindings.has(id.getText()) ||
          (this.cells.has(id.getText()) && this.env.has(id.getText()))),
    );
  }

  /** The return flags of the guards the statement being lifted is under. */
  private readonly guardFlags: ValueId[] = [];

  /**
   * An if in a loop body that holds an exit of the loop, and the rest of the body after it, when the
   * rest is not taken onto its sides (#1444): the if is lifted once, its break and return setting
   * their flags and a continue setting one of its own, then the rest once, on the paths where none
   * is set. Each name the rest changes joins its value from before the rest where one is.
   */
  private guardLoopTail(stmt: Node, rest: readonly Node[]): void {
    const exits = this.bodyExits as NonNullable<typeof this.bodyExits>;
    const cont = `%continue${this.loopTailGuards++}`;
    const [no] = this.emit("literal-source", [], 1, {
      origin: { kind: "FalseKeyword", text: "false" },
      label: "false",
    });
    this.env.set(cont, no as ValueId);
    const outerCont = exits.cont;
    exits.cont = cont;
    try {
      this.liftStatement(stmt);
    } finally {
      exits.cont = outerCont;
    }
    const flags = [exits.brk, exits.ret, cont]
      .filter((n): n is string => n !== undefined)
      .map((n) => this.env.get(n) as ValueId);
    const continued = this.env.get(cont) as ValueId;
    this.env.delete(cont);
    const [yes] = this.emit("literal-source", [], 1, {
      origin: { kind: "TrueKeyword", text: "true" },
      label: "true",
    });
    // Under an enclosing guard (this one is in the statement it lifts), a continue here skips that
    // guard's rest too: its flag is set where this one is (#1370).
    if (outerCont !== undefined && this.env.has(outerCont))
      this.env.set(
        outerCont,
        this.emit("sel", [continued, yes as ValueId, this.env.get(outerCont) as ValueId], 1, {
          origin: { kind: "ExitGuard", text: "continued" },
        })[0] as ValueId,
      );
    // Exited: any flag set.
    let exited = flags[0] as ValueId;
    for (const f of flags.slice(1))
      exited = this.emit("sel", [exited, yes as ValueId, f], 1, {
        origin: { kind: "ExitGuard", text: "exited" },
      })[0] as ValueId;
    const before = new Map(this.env);
    const id = `b${this.branchCount++}`;
    const within = this.regionStack.length > 0 ? this.regionStack.join("/") : undefined;
    this.branches.push({ id, cond: exited, ...(within !== undefined ? { within } : {}) });
    // The rest is the whole tail (an empty continuation): an exit in it guards what follows it too.
    const elseEnv = this.inRegion(`${id}.e`, () =>
      this.branch(before, () => this.liftStatements(rest, [])),
    );
    const deadElse = this.lastSideDead;
    for (const [name, beforeValue] of before) {
      const elseValue = elseEnv.get(name) ?? beforeValue;
      if (elseValue === beforeValue) continue;
      // The rest ended its path (it threw): its names are the exited paths' values.
      const [joined] = deadElse
        ? [beforeValue]
        : this.emit("sel", [exited, beforeValue, elseValue], 1, {
            origin: { kind: "ExitGuard", text: name },
          });
      this.env.set(name, joined as ValueId);
    }
  }

  private loopTailGuards = 0;

  private guardTail(rest: readonly Node[]): void {
    const flag = this.env.get(RETURN_DONE) as ValueId;
    // No path has returned yet (an exit so far was a throw), or an enclosing guard already tests
    // this flag (no return since): the rest runs unguarded.
    const made = this.producer(flag);
    if (
      this.guardFlags.includes(flag) ||
      (made?.kind === "literal-source" && made.label === "false")
    ) {
      this.liftStatements(rest);
      return;
    }
    const before = new Map(this.env);
    const id = `b${this.branchCount++}`;
    const within = this.regionStack.length > 0 ? this.regionStack.join("/") : undefined;
    this.branches.push({ id, cond: flag, ...(within !== undefined ? { within } : {}) });
    this.guardFlags.push(flag);
    const elseEnv = this.inRegion(`${id}.e`, () =>
      this.inReturnFrame(undefined, () => this.branch(before, () => this.liftStatements(rest))),
    );
    this.guardFlags.pop();
    for (const [name, beforeValue] of before) {
      const elseValue = elseEnv.get(name) ?? beforeValue;
      if (elseValue !== beforeValue) {
        const [joined] = this.emit("sel", [flag, beforeValue, elseValue], 1, {
          origin: { kind: "ExitGuard", text: name },
        });
        this.env.set(name, joined as ValueId);
      }
    }
    // A fragment's names are its results (#1297): one first declared under the guard is its value
    // where the fragment did not return, and undefined where it did.
    if (this.completing)
      for (const [name, elseValue] of elseEnv) {
        if (before.has(name) || name.startsWith("%")) continue;
        const [joined] = this.emit("sel", [flag, this.undefinedValue(), elseValue], 1, {
          origin: { kind: "ExitGuard", text: name },
        });
        this.env.set(name, joined as ValueId);
      }
  }

  /** Binds a function declaration to a closure value over the names it reads. */
  private bindFunctionDeclaration(
    stmt: import("ts-morph").FunctionDeclaration,
    name: string,
  ): void {
    // A binding a closure rebinds is a cell (cellNames), made here before the function captures it,
    // and written with the function below (#1832). Inside the body the name is then that binding,
    // which may hold another function by the time it is read, not the function itself.
    const rebound = this.cells.has(name);
    if (rebound && !(this.hoistedCells.has(name) && this.env.has(name)))
      this.hoistCell(name, new Set());
    // Otherwise a function's own name inside its body is recursion, not an external read: the
    // recursive result is a value of the closure itself, not a new input to it.
    const value =
      this.liftClosure(stmt, rebound ? undefined : name) ??
      (this.emit("op", this.collectReads(stmt, new Set([name])), 1, {
        origin: { kind: "Closure", text: truncate(name) },
        label: this.opaqueLabel("Closure", stmt, new Set([name])),
      })[0] as ValueId);
    // A declaration hoisted ahead of the functions it calls, which call it (#1349), writes its cell.
    if (this.hoistedCells.has(name) && this.cells.has(name) && this.env.has(name))
      this.writeCell(name, value);
    else this.env.set(name, value);
  }

  /**
   * Lifts a closure as its own graph (#1275, closures), by lambda lifting: the names it reads from
   * outside are its captures, and become its first parameters; the closure node takes their values
   * as inputs. Returns undefined for a closure this does not express, which stays opaque: one that
   * assigns to a name outside it, whose captured names are assigned elsewhere (a closure sees the
   * latest value), that uses this, super or arguments, that is recursive, async or a generator.
   */
  /**
   * The receiver: inside an arrow it is the enclosing function's, a capture; otherwise the function's
   * own, an operation of the graph with no inputs.
   */
  private receiver: ValueId | undefined;

  /**
   * The function's receiver. A captured one (an arrow's) is a name; otherwise it is one source of
   * the graph, at its top level wherever it is first read, as a free name's source is: a read in a
   * branch and one after it are the same value.
   */
  private thisValue(): ValueId {
    if (this.env.has(THIS)) return this.resolveIdentifier(THIS);
    // A derived constructor has no receiver before its `super(..)` call.
    if (this.derived) throw new Error("this before super() in a derived constructor");
    if (this.receiver === undefined) {
      const saved = this.regionStack.splice(0);
      try {
        [this.receiver] = this.emit("op", [], 1, {
          origin: { kind: "ThisKeyword", text: "this" },
          label: "this",
        }) as [ValueId];
        this.topLevel.add(this.receiver);
      } finally {
        this.regionStack.push(...saved);
      }
    }
    return this.throughLoop(this.receiver);
  }

  /** Whether the function being lifted has its own `arguments` (it is not an arrow). */
  ownsArguments = true;

  /**
   * The function's `arguments` (#1330): a captured one (an arrow's, the enclosing function's) is a
   * name; otherwise the platform's source for it in this graph, as it has always been read
   * (#1173), which is the function's own.
   */
  private argumentsValue(): ValueId {
    if (this.env.has(ARGUMENTS)) return this.resolveIdentifier(ARGUMENTS);
    return this.resolveIdentifier("arguments");
  }

  private liftClosure(
    fn: FunctionLike,
    givenSelf?: string,
    classSelf?: string,
  ): ValueId | undefined {
    let selfName = givenSelf;
    // Its name is identity (#1825); one a computed key gives is known only when the code runs.
    const name = functionName(fn, givenSelf);
    // An object entry's computed key names it where the object is made: the node says so, and its
    // one use is that entry. Elsewhere (a class field's computed key) it is not lifted.
    const byKey = name === COMPUTED_NAME && definedByComputedEntry(fn);
    if (name === COMPUTED_NAME && !byKey) return undefined;
    const mode = functionModeOf(fn);
    // `super(..)` is a derived constructor's own statement, and nothing else uses `super` (#1276).
    const derived =
      Node.isConstructorDeclaration(fn) &&
      extendsSomething(fn.getParent() as import("ts-morph").ClassDeclaration);
    // Its own: one in a function or class inside it is that function's (#1330).
    const supers = receiverKeywordsIn(fn).supers.filter(
      (k) =>
        receiverOwner(k) === fn ||
        (Node.isArrowFunction(fn) && receiverOwner(k) === receiverOwner(fn)),
    );
    // `super(..);`, or `const v = super(..);` as the TypeScript lowering writes it.
    const superStatement = (k: Node): boolean => {
      const call = k.getParent();
      if (!Node.isCallExpression(call) || call.getExpression() !== k) return false;
      // Or an operand of a comma, logical or conditional expression that is the statement (#1370:
      // `super(..), this.kind = 27` in assemblyscript's output; `k && super(i)`): the lifter joins
      // the receiver after such an expression as it does after an if.
      let up = call.getParent();
      let inner: Node = call;
      while (
        up !== undefined &&
        (Node.isParenthesizedExpression(up) ||
          (Node.isBinaryExpression(up) &&
            /^(,|&&|\|\||\?\?)$/.test(up.getOperatorToken().getText())) ||
          (Node.isConditionalExpression(up) && up.getCondition() !== inner))
      ) {
        inner = up;
        up = up.getParent();
      }
      if (inner !== call && !Node.isExpressionStatement(up)) return false;
      const statement = Node.isVariableDeclaration(up) ? up.getParent()?.getParent() : up;
      if (!(Node.isExpressionStatement(up) || Node.isVariableStatement(statement))) return false;
      // A statement of the constructor's body, or of a branch inside it (#1330): each path makes the
      // receiver once, and the receiver after an if is the join of its sides'. Not in a loop or a
      // nested function, where it could run other than once.
      for (let p = statement?.getParent(); p !== undefined; p = p.getParent()) {
        if (p === fn) return true;
        // In a try's block (#1330): the receiver is a cell, which the try's closure writes.
        if (
          Node.isTryStatement(p) &&
          derived &&
          k.getAncestors().some((a) => a.compilerNode === p.getTryBlock().compilerNode)
        )
          continue;
        // In an arrow of the constructor: the arrow makes the receiver when it runs (#1330).
        if (Node.isArrowFunction(p) && derived) continue;
        if (isFunctionLikeNode(p) || isLoopStatement(p) || Node.isTryStatement(p)) return false;
      }
      // An arrow that makes the receiver: one in a derived constructor, or a try's block lowered,
      // writing the receiver's cell (#1330).
      return Node.isArrowFunction(fn) && (receiverCell || inDerivedConstructor);
    };
    // The receiver of the constructor around, held in a cell this closure can write (#1330).
    const receiverCell = Node.isArrowFunction(fn) && this.cells.has(THIS) && this.env.has(THIS);
    const arrowOwner = Node.isArrowFunction(fn) ? receiverOwner(fn) : undefined;
    const inDerivedConstructor =
      arrowOwner !== undefined &&
      Node.isConstructorDeclaration(arrowOwner) &&
      extendsSomething(arrowOwner.getParent() as import("ts-morph").ClassDeclaration);
    // `super.name` (read or called) in a member of a derived class, or an arrow inside one: the
    // parent's member, with this function's receiver (#1294). A write through `super` is not.
    const superMember = (k: Node): boolean => {
      const access = k.getParent();
      // `super.name`, or `super[key]` (#1330).
      if (
        !(Node.isPropertyAccessExpression(access) || Node.isElementAccessExpression(access)) ||
        access.getExpression() !== k
      )
        return false;
      const up = access.getParent();
      if (
        Node.isBinaryExpression(up) &&
        up.getLeft() === access &&
        /^(=|[-+*/%&|^]=|\*\*=|<<=|>>>?=|&&=|\|\|=|\?\?=)$/.test(up.getOperatorToken().getText())
      )
        return false;
      if (Node.isPrefixUnaryExpression(up) || Node.isPostfixUnaryExpression(up)) {
        const op = up.getOperatorToken();
        if (op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken) return false;
      }
      const owner = ownerThroughTries(k);
      if (
        !(
          Node.isMethodDeclaration(owner) ||
          Node.isGetAccessorDeclaration(owner) ||
          Node.isSetAccessorDeclaration(owner) ||
          Node.isConstructorDeclaration(owner)
        )
      )
        return false;
      const cls = owner.getParent();
      // An object literal's method or accessor has the literal as its home object, so `super` is
      // the literal's prototype, as a derived class member's is its parent's (#1370).
      // A base class's member has one too: its `super` is Object.prototype, or Function.prototype
      // for a static member (#1370).
      return (
        Node.isObjectLiteralExpression(cls) ||
        Node.isClassDeclaration(cls) ||
        Node.isClassExpression(cls)
      );
    };
    if (
      supers.length > 0 &&
      !supers.every(
        (k) =>
          ((derived || receiverCell || inDerivedConstructor) && superStatement(k)) ||
          superMember(k),
      )
    )
      return undefined;
    // `this` in an arrow is the enclosing receiver, captured like a name; in a function it is the
    // caller's receiver, so the closure is a `function` (#1276).
    const thisUses = [
      ...receiverKeywordsIn(fn).thises,
      // `super.name` reads with the receiver: it uses `this` as much as `this.name` does.
      ...supers.filter(superMember),
      // An arrow's `super(..)` writes the receiver's cell (#1330).
      ...(receiverCell ? supers.filter((k) => !superMember(k)) : []),
    ].filter(
      (t) =>
        receiverOwner(t) === fn ||
        (Node.isArrowFunction(fn) && receiverOwner(t) === receiverOwner(fn)),
    );
    // `arguments` is a function's own (#1330): read in it, or in an arrow inside it, which captures
    // it as it captures `this`. An arrow with no function around it has none.
    const argumentsUses = closureLocals(fn).has("arguments")
      ? []
      : identifiersIn(fn).filter(
          (id) =>
            id.getText() === "arguments" &&
            isValueRead(id) &&
            (receiverOwner(id) === fn ||
              (Node.isArrowFunction(fn) && receiverOwner(id) === receiverOwner(fn))),
        );
    const lexicalArguments = Node.isArrowFunction(fn) && argumentsUses.length > 0;
    if (lexicalArguments && !this.env.has(ARGUMENTS) && !this.ownsArguments) return undefined;
    const lexicalThis = Node.isArrowFunction(fn) && thisUses.length > 0;
    // A derived constructor has its own receiver, made by its `super(..)`, used or not. A function
    // declaration or expression is a function whether or not it reads `this` (#1370): it has a
    // `prototype`, `new` constructs with it, and `new.target` is its own. Only an arrow is not.
    const dynamicThis =
      !Node.isArrowFunction(fn) &&
      (thisUses.length > 0 ||
        derived ||
        argumentsUses.length > 0 ||
        Node.isFunctionDeclaration(fn) ||
        Node.isFunctionExpression(fn));
    const locals = closureLocals(fn);
    // A member's own name (a method's, an accessor's) names it; it is not a read.
    const ownName =
      Node.isMethodDeclaration(fn) ||
      Node.isGetAccessorDeclaration(fn) ||
      Node.isSetAccessorDeclaration(fn)
        ? fn.getNameNode().compilerNode
        : undefined;
    const reads = identifiersIn(fn).filter((id) => id.compilerNode !== ownName);
    // A closure that rebinds a name outside itself needs a shared cell, which the graph does not
    // have. A write to a member of an outer object or of the receiver keeps the binding: it changes
    // the shared object, as a call that changes its argument does.
    // A name in a cell is shared: the closure writes the cell it captures.
    const rebindsOutside = (t: Node): boolean => {
      if (Node.isPropertyAccessExpression(t) || Node.isElementAccessExpression(t)) return false;
      const outer = (id: Node): boolean =>
        !declaredWithin(id, fn) &&
        !this.cells.has(id.getText()) &&
        !this.bindings.has(id.getText());
      if (Node.isIdentifier(t)) return outer(t);
      // A destructuring rebinds the names it assigns, not its property names (#1330).
      const names = assignedNames(t);
      return descendantsOfKind(t, SyntaxKind.Identifier)
        .filter((id) => names.includes(id.getText()) && !isPropertyKey(id))
        .some(outer);
    };
    if (assignmentTargets(fn).some(rebindsOutside)) return undefined;
    const outerReads: string[] = [];
    const seenReads = new Set<string>();
    for (const id of reads) {
      if (!isValueRead(id)) continue;
      const name = id.getText();
      if (seenReads.has(name) || declaredWithin(id, fn)) continue;
      seenReads.add(name);
      outerReads.push(name);
    }
    // A class's own name in its members is the class (`class-self`), not a capture.
    if (classSelf !== undefined) {
      const at = outerReads.indexOf(classSelf);
      if (at !== -1) outerReads.splice(at, 1);
    }
    // A function's own name inside it is the function (`function-self`), not a capture (#1276).
    // So is the name of the const it initializes directly: `const f = (n) => f(n - 1)` can only ever
    // read the function itself, as a named function expression does (#1173).
    if (selfName === undefined && !(Node.isFunctionExpression(fn) && fn.getName() !== undefined))
      selfName = constInitializedBy(fn);
    const selfOf: string | undefined =
      selfName ?? (Node.isFunctionExpression(fn) ? fn.getName() : undefined);
    if (selfName !== undefined) {
      const at = outerReads.indexOf(selfName);
      if (at !== -1) outerReads.splice(at, 1);
    }
    // A platform primitive the scope does not bind is a source of its own in the closure's graph, so
    // a lowering knows it there (`new RangeError`, `JSON.parse`). Every other name is captured: a free
    // name or an import stays one source of the atom, at its top level, where it is linked.
    // A class's or function's own name is bound by it, though a platform name too (`class URL`, #1292).
    const platform = (name: string): boolean =>
      !this.env.has(name) &&
      !this.imports.has(name) &&
      name !== this.classSelf &&
      name !== this.functionSelf &&
      (this.ambient.has(name) || RUNTIME_PRIMITIVES.has(name));
    const captures = outerReads.filter(
      (name) => !platform(name) && !(name === "arguments" && !locals.has("arguments")),
    );
    if (lexicalThis) captures.push(THIS);
    if (lexicalArguments) captures.push(ARGUMENTS);
    // A captured name reassigned outside the closure could change after it is made. A write to a
    // member keeps the same object, so the closure still holds it. A reassignment that is certainly
    // done before the closure is made (earlier, in the same function, not in another closure, with
    // the closure in no loop and not hoisted) is the value the closure captures.
    // Only a plain name the closure captures, or a destructuring, can change a capture
    // (changesCapture): those are the targets looked at, found by name in the file's targets (#1361).
    // Each closure filtered every target of the file, by walking its ancestors.
    const index = targetIndexOf(fn.getSourceFile());
    const outside = [
      ...index.patterns,
      ...captures.flatMap((name) => index.byName.get(name) ?? []),
    ].filter((t) => !holds(fn, t));
    const scopeOf = (n: Node): Node | undefined =>
      n.getAncestors().find((a) => isFunctionLikeNode(a));
    const inLoop = (n: Node, scope: Node | undefined): boolean => {
      for (const a of n.getAncestors()) {
        if (scope !== undefined && a.compilerNode === scope.compilerNode) return false;
        if (
          Node.isForStatement(a) ||
          Node.isForOfStatement(a) ||
          Node.isForInStatement(a) ||
          Node.isWhileStatement(a) ||
          Node.isDoStatement(a)
        )
          return true;
      }
      return false;
    };
    const fnScope = scopeOf(fn);
    // A write the closure sees as it was made: before it, in its own scope, and in no loop.
    const doneBefore = (t: Node): boolean =>
      !Node.isFunctionDeclaration(fn) &&
      t.getEnd() <= fn.getStart() &&
      scopeOf(t)?.compilerNode === fnScope?.compilerNode &&
      !inLoop(fn, fnScope);
    // The closure holds the cell (or the binding), which every write changes.
    const shared = (name: string): boolean => this.cells.has(name) || this.bindings.has(name);
    // A write to another binding of the same name (a parameter of another function, a block's own
    // `let`) does not change the one the closure captures.
    const sameBinding = (id: Node, name: string): boolean =>
      bindingScope(id, name) === bindingScope(fn, name);
    const changesCapture = (t: Node): boolean => {
      // A destructuring assignment rebinds every name in it, under the same rules as a single
      // name: a shared one, or one rebound before the closure is made, does not change it (#1173).
      // Only the names it assigns: a closure or a member target within it (`[{ get y() { return
      // Zz; } }.y] = v`) reads the others (#1370).
      if (Node.isArrayLiteralExpression(t) || Node.isObjectLiteralExpression(t)) {
        const names = assignedNames(t);
        return descendantsOfKind(t, SyntaxKind.Identifier).some(
          (id) =>
            names.includes(id.getText()) &&
            captures.includes(id.getText()) &&
            sameBinding(id, id.getText()) &&
            !shared(id.getText()) &&
            !doneBefore(t),
        );
      }
      const base = baseIdentifierOfTarget(t);
      if (base === undefined || !captures.includes(base)) return false;
      if (!Node.isIdentifier(t)) return false;
      if (!sameBinding(t, base)) return false;
      if (shared(base)) return false;
      if (perPass(t, base)) return false;
      return !doneBefore(t);
    };
    // A `for (let i ..; ..; i++)` header's write, to a name the closure in the loop's body captures
    // (#1330): each pass has its own binding, copied from the last before the incrementor writes the
    // copy, so the closure holds the value of the pass it was made in: a value, as a capture is. A
    // write in the body is another target, and is judged as any other.
    const perPass = (t: Node, name: string): boolean => {
      const loop = t.getAncestors().find((a) => Node.isForStatement(a));
      if (loop === undefined || !Node.isForStatement(loop)) return false;
      const inc = loop.getIncrementor();
      if (inc === undefined || !inc.getDescendants().some((d) => d.compilerNode === t.compilerNode))
        return false;
      const init = loop.getInitializer();
      if (init === undefined || !Node.isVariableDeclarationList(init)) return false;
      if (init.getDeclarationKind() === "var") return false;
      if (!init.getDeclarations().some((d) => patternNames(d.getNameNode()).includes(name)))
        return false;
      return fn.getAncestors().some((a) => a.compilerNode === loop.getStatement().compilerNode);
    };
    // Only the closure's own enclosing function can change a capture under it: an assignment in a
    // scope further out was settled there (a cell, or a value captured by the closure in between).
    const withinScope = (t: Node): boolean => fnScope === undefined || holds(fnScope, t);
    if (outside.filter(withinScope).some(changesCapture)) return undefined;

    let graph: DucGraph;
    // Two captures of one outer value are one capture (#1292): `const self = this` read in an arrow
    // that also uses `this` (or `super`) is the receiver twice. Found without making a node: a name's
    // current value, or the receiver.
    const pureValue = (name: string): ValueId | undefined =>
      name === THIS
        ? this.env.has(THIS)
          ? this.cells.has(THIS)
            ? undefined
            : this.env.get(THIS)
          : this.receiver
        : name === ARGUMENTS || this.bindings.has(name) || this.cells.has(name)
          ? undefined
          : this.env.get(name);
    const aliasOf = new Map<string, string>();
    const firstOf = new Map<ValueId, string>();
    for (const name of captures) {
      const v = pureValue(name);
      if (v === undefined) continue;
      const first = firstOf.get(v);
      if (first !== undefined) aliasOf.set(name, first);
      else firstOf.set(v, name);
    }
    const unique = captures.filter((name) => !aliasOf.has(name));
    try {
      const inner = new Lifter(this.ambient);
      for (const [name, binding] of this.imports) inner.imports.set(name, binding);
      // A member reads its class as `class-self`; a closure inside it captures that value.
      inner.classSelf = classSelf;
      inner.functionSelf = selfOf;
      inner.derived = derived;
      inner.ownsArguments = !Node.isArrowFunction(fn);
      // A capture of a value certainly a primitive is one inside too (#1370): a literal's capture is
      // the literal once lowered, so the order of an operator on it is the same either way.
      for (const name of unique) {
        const v = name === THIS ? undefined : pureValue(name);
        if (v !== undefined && this.isPrimitive(v, 4)) inner.primitiveCaptures.add(name);
      }
      for (const name of captures) if (this.bindings.has(name)) inner.bindings.add(name);
      // A binding outside the atom the closure only writes is still that binding inside it, for a
      // closure within it that writes it too (#1330): `let d = function () { try { .. } catch {
      // d = g; } }` at a module's top level.
      for (const t of assignmentTargets(fn))
        for (const name of assignedNames(t))
          if (this.bindings.has(name) && !closureLocals(fn).has(name)) inner.bindings.add(name);
      graph = inner.liftClosureBody(
        fn,
        unique,
        unique.filter((name) => this.cells.has(name)),
        aliasOf,
      );
    } catch {
      return undefined;
    }
    const inputs = unique.map((name) =>
      name === THIS
        ? this.cells.has(THIS) && this.env.has(THIS)
          ? (this.env.get(THIS) as ValueId)
          : this.thisValue()
        : name === ARGUMENTS
          ? this.argumentsValue()
          : this.bindings.has(name)
            ? this.throughLoop(this.resolveName(name))
            : this.cells.has(name) && this.env.has(name)
              ? this.throughLoop(this.env.get(name) as ValueId)
              : this.resolveIdentifier(name),
    );
    const [value] = this.emit("op", inputs, 1, {
      origin: {
        kind: "Closure",
        text: truncate(selfName ?? (typeof name === "string" ? name : undefined) ?? fn.getText()),
      },
      label: closureLabel(dynamicThis, mode),
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      ...(byKey ? { namedByKey: true } : {}),
    });
    (this.nodes[this.nodes.length - 1] as MutableNode).closure = graph;
    return value as ValueId;
  }

  /**
   * Makes a later-declared `var` a cell from here, holding undefined until its declaration writes
   * it (#1173), so a closure made before the declaration reads the value it has when it runs.
   * Once per name in a scope: another scope's declaration of the name is its own cell (#1331).
   */
  private hoistCell(name: string, scope: Set<string>): void {
    if (scope.has(name)) return;
    scope.add(name);
    if (this.env.has(name) && !this.cells.has(name)) return;
    this.cells.add(name);
    this.hoistedCells.add(name);
    const [cell] = this.emit("op", [this.undefinedValue()], 1, {
      origin: { kind: "ObjectLiteral", text: truncate(name) },
      label: 'object:["value"]',
    });
    this.env.set(name, cell as ValueId);
  }

  /** The graph of a closure's body: its captures are its first parameters, then its own. */
  liftClosureBody(
    fn: FunctionLike,
    captures: readonly string[],
    cellCaptures: readonly string[] = [],
    aliasOf: ReadonlyMap<string, string> = new Map(),
  ): DucGraph {
    // A captured cell is the same cell inside: reads and writes go through it.
    for (const name of cellCaptures) this.cells.add(name);
    captures.forEach((name, i) => {
      const [value] = this.emit("param-source", [], 1, {
        origin: { kind: "Capture", text: truncate(name) },
        label: String(i),
      });
      this.env.set(name, value as ValueId);
      if (this.primitiveCaptures.has(name)) this.knownPrimitive.add(value as ValueId);
    });
    // A name whose outer value another capture holds is that capture inside.
    for (const [name, target] of aliasOf) this.env.set(name, this.env.get(target) as ValueId);
    this.liftFunction(fn, captures.length);
    return this.finish();
  }

  /** Names a subtree reads from an enclosing scope (identifiers not bound inside it). */
  private readNamesOf(node: Node): string[] {
    // Syntactic, and asked again for each tail an exit takes: memoized per node.
    const cached = readNamesCache.get(node.compilerNode);
    if (cached !== undefined) return cached;
    const names = this.readNamesOfUncached(node);
    readNamesCache.set(node.compilerNode, names);
    return names;
  }

  private readNamesOfUncached(node: Node): string[] {
    const locals = collectRegionLocals(node);
    // In a function, a read is of an outer name when no scope inside it declares the name where it
    // is read: a nested loop's own `m` does not hide the function's read of the outer one (#1330).
    const fn = isFunctionLikeNode(node);
    const names = new Set<string>();
    for (const id of descendantsOfKind(node, SyntaxKind.Identifier)) {
      if (!isValueRead(id)) continue;
      const name = id.getText();
      if (fn ? !declaredWithin(id, node) : !locals.has(name)) names.add(name);
    }
    return [...names];
  }

  /** Lifts one statement; true when every path through it exits. */
  private liftStatement(node: Node, cont?: readonly Node[]): boolean {
    const exits = this.bodyExits;
    if (
      exits !== undefined &&
      (Node.isBreakStatement(node) ||
        Node.isContinueStatement(node) ||
        Node.isReturnStatement(node))
    ) {
      const yes = (): ValueId =>
        this.emit("literal-source", [], 1, {
          origin: { kind: "TrueKeyword", text: "true" },
          label: "true",
        })[0] as ValueId;
      if (Node.isBreakStatement(node) && exits.brk !== undefined) this.env.set(exits.brk, yes());
      if (Node.isContinueStatement(node) && exits.cont !== undefined)
        this.env.set(exits.cont, yes());
      if (Node.isReturnStatement(node) && exits.ret !== undefined && exits.retv !== undefined) {
        const expr = node.getExpression();
        this.env.set(exits.retv, expr !== undefined ? this.liftExpr(expr) : this.undefinedValue());
        this.env.set(exits.ret, yes());
      }
      return true;
    }
    if (exits !== undefined && Node.isThrowStatement(node)) {
      // A throw in a loop body ends its path; the function's return state is not touched.
      this.emit("op", [this.liftExpr(node.getExpression())], 0, {
        origin: { kind: "ThrowStatement" },
        label: "throw",
      });
      this.dead = true;
      return true;
    }
    this.liftStatementInner(node, cont);
    if (Node.isReturnStatement(node) || Node.isThrowStatement(node)) return true;
    return Node.isBlock(node) ? this.lastBlockExited : false;
  }

  private lastBlockExited = false;
  /**
   * Whether every path from here has thrown, so nothing after it runs. A branch side that is dead
   * never reaches the join after its if, and the join takes the other side's values.
   */
  private dead = false;
  private lastSideDead = false;

  private liftStatementInner(node: Node, cont?: readonly Node[]): void {
    if (Node.isClassDeclaration(node) && node.getName() !== undefined) {
      // A named class is bound at its own position. Its own name inside its body is
      // a self-reference, not an external read, as with a recursive function.
      const name = node.getName() as string;
      const value =
        this.liftClass(node) ??
        (this.emit("op", this.collectReads(node, new Set([name])), 1, {
          origin: { kind: "Class", text: truncate(name) },
          label: this.opaqueLabel("Class", node, new Set([name])),
        })[0] as ValueId);
      // A function hoisted over it reads it through a cell, which the declaration writes (#1330).
      if (this.hoistedCells.has(name) && this.cells.has(name) && this.env.has(name))
        this.writeCell(name, value);
      else this.env.set(name, value);
      return;
    }
    // A class with no name and no `export default` is a class expression cut out of where it stood
    // (`X = class extends A { .. }`, #1368): the same class, as an expression statement's is.
    if (
      Node.isClassDeclaration(node) &&
      node.getName() === undefined &&
      !node.isDefaultExport() &&
      !node.hasExportKeyword() &&
      this.liftClass(node) !== undefined
    )
      return;
    if (Node.isFunctionDeclaration(node)) {
      // Bound by liftStatements when hoisted; otherwise bind at this position.
      const name = node.getName();
      if (name !== undefined && !this.hoisted.has(node.compilerNode)) {
        this.bindFunctionDeclaration(node, name);
      }
      return;
    }
    if (Node.isVariableStatement(node)) {
      for (const decl of node.getDeclarations()) {
        const init = decl.getInitializer();
        const value =
          init !== undefined
            ? this.liftExpr(init)
            : this.emit("literal-source", [], 1, {
                origin: { kind: "Uninitialized" },
                label: "Uninitialized",
              })[0];
        this.bindPattern(decl.getNameNode(), value as ValueId);
      }
      return;
    }
    if (Node.isExpressionStatement(node)) {
      // `void name;` of a free name is its value, read on entry and unused: the form the TypeScript
      // emitter writes for a free name nothing uses, so it lifts back to the same graph. (`name;` is
      // a read in its place: bareReadFreeNames.)
      let inner: Node = node.getExpression();
      while (Node.isParenthesizedExpression(inner)) inner = inner.getExpression();
      if (Node.isVoidExpression(inner)) {
        let operand: Node = inner.getExpression();
        while (Node.isParenthesizedExpression(operand)) operand = operand.getExpression();
        const name = operand.getText();
        if (Node.isIdentifier(operand) && !this.env.has(name) && !this.isBinding(name)) {
          this.liftExpr(operand);
          return;
        }
      }
      this.liftExpr(node.getExpression());
      return;
    }
    if (Node.isReturnStatement(node)) {
      const expr = node.getExpression();
      this.reportReturn(expr !== undefined ? this.liftExpr(expr) : this.undefinedValue());
      return;
    }
    if (Node.isIfStatement(node)) {
      this.liftIf(node);
      return;
    }
    if (
      (Node.isForStatement(node) || Node.isWhileStatement(node) || Node.isDoStatement(node)) &&
      this.liftLoop(node)
    )
      return;
    if ((Node.isForOfStatement(node) || Node.isForInStatement(node)) && this.liftIterate(node))
      return;
    if (
      Node.isForStatement(node) ||
      Node.isForOfStatement(node) ||
      Node.isForInStatement(node) ||
      Node.isWhileStatement(node) ||
      Node.isDoStatement(node)
    ) {
      this.liftOpaqueRegion(node, "loop");
      return;
    }
    if (Node.isBlock(node)) {
      // A block's own names (let, const, class, function) are its scope's: after it, and in the
      // rest of the scope when the block takes that rest (`cont`), a name it declares is the
      // binding outside it again (#1330). Nothing inside the block can change that binding: the
      // block's own shadows it everywhere in the block.
      const own = blockLexicalNames(node);
      const outer = new Map(own.map((n) => [n, this.env.get(n)] as const));
      const first = cont?.[0];
      if (first !== undefined && own.length > 0) this.tailScopes.set(first.compilerNode, outer);
      this.lastBlockExited = this.liftStatements(node.getStatements(), cont);
      this.restoreScope(outer);
      return;
    }
    if (Node.isSwitchStatement(node) || Node.isTryStatement(node)) {
      this.liftOpaqueRegion(node, "op");
      return;
    }
    // An empty statement computes nothing.
    // `debugger` is an implementation's hook, and does nothing where no debugger is attached
    // (ECMA-262 14.16): no target of the graph has one, so it is the empty statement (#1368).
    if (Node.isEmptyStatement(node) || Node.isDebuggerStatement(node)) return;
    // `export default x` (and `export = x`) exports one value: the module's name `default`
    // (#1276, #1292), declared with the others.
    if (Node.isExportAssignment(node)) {
      this.env.set("default", this.liftExpr(node.getExpression()));
      return;
    }
    // A local export list computes nothing: the names it exports are observed (exportedBindingNames).
    // A re-export (`export { a } from "m"`) computes nothing here either: its values are m's.
    if (Node.isExportDeclaration(node)) return;
    // TypeScript's types compute nothing: a type alias, an interface, an ambient `declare`, an
    // overload signature (#1297). Their names are types, never values the graph reads.
    if (
      Node.isTypeAliasDeclaration(node) ||
      Node.isInterfaceDeclaration(node) ||
      (Node.isFunctionDeclaration(node) && !node.hasBody()) ||
      ((Node.isVariableStatement(node) ||
        Node.isClassDeclaration(node) ||
        Node.isModuleDeclaration(node) ||
        Node.isEnumDeclaration(node)) &&
        node.hasDeclareKeyword())
    )
      return;
    if (Node.isThrowStatement(node)) {
      // The thrown value is structure: it is lifted like any expression.
      this.emit("op", [this.liftExpr(node.getExpression())], 0, {
        origin: { kind: "ThrowStatement" },
        label: "throw",
      });
      this.reportThrow();
      this.dead = true;
      return;
    }
    // Any other statement (expression-less, declarations we don't bind):
    // still resolve its reads so nothing is dropped.
    this.liftOpaqueRegion(node, "op", { discardOutputs: true });
  }

  /**
   * Lifts an `if`. With `sides`, the rest of the function is on both sides (see liftStatements):
   * every path exits, so the result is the join of the sides' returns, one observation under the
   * condition. Otherwise the sides are the statements written, and their values join as names.
   */
  private liftIf(
    node: import("ts-morph").IfStatement,
    sides?: IfSides,
    mode: "total" | "join" = "total",
  ): void {
    const condValue = this.liftExpr(node.getExpression());
    // A return on some paths: the return state must exist before the branch, so the join carries it.
    // Not for an if whose only exits are throws (#1292): no path through it returns, and the rest of
    // the function is the rest of the paths that go on.
    if (
      sides === undefined &&
      containsDirectExit(node) &&
      !(this.exitMode === "function" && throwsOnly(node))
    )
      this.ensureReturnState();
    // The sides run in forks of the environment, which does not change until they are done; the join
    // reads what each side changed.
    const before = this.env;
    // Record the branch, and lift each side inside its own region, so the structure is kept.
    const id = `b${this.branchCount++}`;
    const within = this.regionStack.length > 0 ? this.regionStack.join("/") : undefined;
    this.branches.push({ id, cond: condValue, ...(within !== undefined ? { within } : {}) });

    const total = sides !== undefined && mode === "total";
    const elseNode = node.getElseStatement();
    const thenStmts: readonly Node[] = sides?.whenTrue ?? [node.getThenStatement()];
    const elseStmts: readonly Node[] =
      sides?.whenFalse ?? (elseNode !== undefined ? [elseNode] : []);
    // A total side runs to the end of the function: falling off its end returns undefined.
    const side = (stmts: readonly Node[], returns: ValueId[]) => () =>
      this.branch(
        before,
        () => {
          const cont = total || sides !== undefined ? [] : undefined;
          if (!this.liftStatements(stmts, cont) && total) returns.push(this.fallOffValue());
        },
        true,
      );
    const thenReturns: ValueId[] = [];
    const sidesStart = this.valueCounter;
    const thenEnv = this.inRegion(`${id}.t`, () =>
      this.inReturnFrame(total ? thenReturns : undefined, side(thenStmts, thenReturns)),
    );
    const thenDead = this.lastSideDead;
    const elseReturns: ValueId[] = [];
    let elseDead = false;
    const elseEnv =
      elseStmts.length > 0 || sides !== undefined
        ? this.inRegion(`${id}.e`, () =>
            this.inReturnFrame(total ? elseReturns : undefined, side(elseStmts, elseReturns)),
          )
        : before;
    if (elseStmts.length > 0 || sides !== undefined) elseDead = this.lastSideDead;
    if (thenDead && elseDead) this.dead = true;

    if (total) {
      // Every path through the if returns: one observation, the return of the path taken.
      const [thenValue] = thenReturns;
      const [elseValue] = elseReturns;
      if (thenValue === undefined || elseValue === undefined) {
        throw new Error("internal: a total if has a side without a return");
      }
      // A side that throws on every path returns nothing: the other side's return is the return,
      // when it is visible after the if (made before it, or a constant); otherwise a select keeps it.
      if (thenDead !== elseDead) {
        const live = thenDead ? elseValue : thenValue;
        const constant = this.producer(live)?.kind === "literal-source";
        if (valueIndex(live) < sidesStart || constant) {
          this.reportReturn(live);
          return;
        }
      }
      const [returned] = this.emit("sel", [condValue, thenValue, elseValue], 1, {
        origin: { kind: "IfReturn" },
      });
      this.reportReturn(returned as ValueId);
      return;
    }

    // A derived constructor's receiver made on the sides (#1330): it is live after the if when every
    // side that falls through made it. It joins as a name would; the join's before-value is never read.
    let madeThis: ValueId | undefined;
    if (!before.has(THIS)) {
      const made = [
        ...(thenDead ? [] : [thenEnv.get(THIS)]),
        ...(elseDead ? [] : [elseEnv.get(THIS)]),
      ];
      if (made.length > 0 && made.every((v) => v !== undefined)) {
        madeThis = made[0] as ValueId;
      }
    }

    // Join: for every name live before the if, if the two branches disagree emit
    // a sel gate with the condition as an ordinary input (control-as-data). A name neither side
    // changed has its value from before on both, so the join visits the names the sides changed (and
    // a receiver they made), in the environment's order.
    const hasElse = elseEnv !== before;
    const touched = new Set(thenEnv.changed());
    if (hasElse) for (const name of elseEnv.changed()) touched.add(name);
    if (madeThis !== undefined) touched.add(THIS);
    const order = (name: string): number =>
      name === THIS && madeThis !== undefined
        ? Number.POSITIVE_INFINITY
        : (before.orderOf(name) ?? Number.NaN);
    const names = [...touched].filter((name) => !Number.isNaN(order(name)));
    names.sort((a, b) => order(a) - order(b));
    for (const name of names) {
      const beforeValue =
        name === THIS && madeThis !== undefined ? madeThis : (before.get(name) as ValueId);
      // (Each side reads through to the environment from before, whose value of this name the join
      // has not set yet. With no else side, the value on it is the one from before.)
      const thenValue = thenEnv.get(name) ?? beforeValue;
      const elseValue = hasElse ? (elseEnv.get(name) ?? beforeValue) : beforeValue;
      // A side that has thrown on every path never reaches here. When the other side's value was made
      // before the if (or is a constant), it is the value; otherwise the join takes `undefined` on the
      // dead side, never read: the value the name had before the if depends on how the source named
      // its values, and the TypeScript lowering names them differently (#1316).
      // The heap token keeps the throwing side's: what follows waits for the branch (#1285).
      if (thenDead !== elseDead && name !== HEAP) {
        const live = thenDead ? elseValue : thenValue;
        const constant = this.producer(live)?.kind === "literal-source";
        if (valueIndex(live) < sidesStart || constant) {
          this.env.set(name, live);
          continue;
        }
        const dead = this.undefinedValue();
        const [joined] = this.emit(
          "sel",
          [condValue, thenDead ? dead : live, thenDead ? live : dead],
          1,
          { origin: { kind: "IfJoin", text: name } },
        );
        this.env.set(name, joined as ValueId);
        continue;
      }
      if (thenValue !== elseValue) {
        const [joined] = this.emit("sel", [condValue, thenValue, elseValue], 1, {
          origin: { kind: "IfJoin", text: name },
        });
        this.env.set(name, joined as ValueId);
      } else if (thenValue !== beforeValue) {
        // Both sides hold the same new value (made before the if): it is the value after it.
        this.env.set(name, thenValue);
      }
    }
  }

  /**
   * A return's value. Inside a total side it is collected by that side's frame; otherwise (no
   * frame, or a frame of a branch that does not always return) it is a flat observation, as before.
   */
  /**
   * What a total side returns when its statements fall off its end: undefined, or, when a tail in it
   * ran under the return state (guardTail, #1444), the value of the return that happened, if one did.
   */
  private fallOffValue(): ValueId {
    if (!this.env.has(RETURN_DONE)) return this.undefinedValue();
    const [value] = this.emit(
      "sel",
      [
        this.env.get(RETURN_DONE) as ValueId,
        this.env.get(RETURN_VALUE) as ValueId,
        this.undefinedValue(),
      ],
      1,
      { origin: { kind: "ReturnSelect" } },
    );
    return value as ValueId;
  }

  private reportReturn(value: ValueId): void {
    const frame = this.returnFrames[this.returnFrames.length - 1];
    if (frame !== undefined) frame.push(value);
    else if (this.env.has(RETURN_DONE)) this.recordPartialReturn(value);
    else this.obs.push(value);
  }

  /**
   * A throw is an exit with no value. In a total side its value is undefined (the path never
   * observes it); on some paths it marks the path as exited, keeping the return value.
   */
  private reportThrow(): void {
    const frame = this.returnFrames[this.returnFrames.length - 1];
    if (frame !== undefined) frame.push(this.undefinedValue());
    else if (this.env.has(RETURN_DONE)) {
      const [flag] = this.emit("literal-source", [], 1, {
        origin: { kind: "TrueKeyword", text: "true" },
        label: "true",
      });
      this.env.set(RETURN_DONE, flag as ValueId);
    }
  }

  /**
   * Return state: `RETURN_DONE` says whether a return has happened on the path, and `RETURN_VALUE` is
   * the value of the first one. A later return keeps the value when the function has already returned,
   * so the join of the branches carries the result, and the rest of the list needs no guard: the graph
   * is data flow, and nothing after a return can change the result.
   */
  private recordPartialReturn(value: ValueId): void {
    const done = this.env.get(RETURN_DONE) as ValueId;
    const current = this.env.get(RETURN_VALUE) as ValueId;
    const [kept] = this.emit("sel", [done, current, value], 1, {
      origin: { kind: "ReturnSelect" },
    });
    const [flag] = this.emit("literal-source", [], 1, {
      origin: { kind: "TrueKeyword", text: "true" },
      label: "true",
    });
    this.env.set(RETURN_VALUE, kept as ValueId);
    this.env.set(RETURN_DONE, flag as ValueId);
  }

  /** Starts the return state, as "not returned" with an undefined value, if it is not yet started. */
  private ensureReturnState(): void {
    if (this.env.has(RETURN_DONE)) return;
    const [flag] = this.emit("literal-source", [], 1, {
      origin: { kind: "FalseKeyword", text: "false" },
      label: "false",
    });
    this.env.set(RETURN_DONE, flag as ValueId);
    this.env.set(RETURN_VALUE, this.undefinedValue());
  }

  private undefinedValue(): ValueId {
    const [value] = this.emit("literal-source", [], 1, {
      origin: { kind: "Uninitialized" },
      label: "undefined",
    });
    return value as ValueId;
  }

  /** Run `body` with a return frame pushed: `frame` collects the side's returns, or undefined for flat. */
  private inReturnFrame<T>(frame: ValueId[] | undefined, body: () => T): T {
    this.returnFrames.push(frame);
    try {
      return body();
    } finally {
      this.returnFrames.pop();
    }
  }

  /**
   * Lifts a `while` or a classic `for` loop as a `loop` node with a body region (#1275). The carried
   * variables are the names the loop assigns; each starts from its value before the loop, and the
   * loop's results are their values when it stops. The outer values the body reads are its
   * invariants. Returns false for a loop it does not express (a jump, a return, or another kind of
   * loop), and the caller keeps the opaque summary.
   */
  private liftLoop(
    node:
      | import("ts-morph").WhileStatement
      | import("ts-morph").ForStatement
      | import("ts-morph").DoStatement,
  ): boolean {
    // A lowering writes a condition it cannot put in the header as `while (true) { ..; if (!(c))
    // break; .. }`: it is that loop's condition, computed at the top of its body (#1276).
    const guard = whileGuard(node);
    if (
      guard !== undefined &&
      [guard.cond, ...guard.prefix].every((n) => this.collectAssignedOuterNames(n).length === 0)
    )
      return this.liftLoopBody(node, [], guard);
    // A condition that assigns is tested in the body, so its last assignment outlives the loop.
    const tested = this.testedInBody(node);
    if (tested !== undefined) return this.liftLoop(tested);
    if (hasJump(node)) {
      // A loop that only breaks and continues lifts here; one that returns needs the rest of the
      // function, and lifts from liftStatements.
      if (loopReturns(node) || !jumpsSupported(node)) return false;
      return this.liftLoopWithExits(node) !== undefined;
    }
    return this.liftLoopBody(node);
  }

  /**
   * A loop whose condition assigns a name, as one that tests it in its body (#1276):
   * `while (C) B` is `while (true) { if (!(C)) break; B }`, `for (i; C; u) B` is
   * `for (i; ; u) { if (!(C)) break; B }`, and `do B while (C)` is `do { B; if (!(C)) break; }
   * while (true)`. The loop's results are its carried values when it stops, and a test in the body
   * carries what the condition assigned on its last run. Undefined for any other loop, and for a do
   * loop whose body continues (a continue there would skip the test).
   *
   * A do loop is so whatever its condition (graph format 9, #2896 R4): `do B while (C)` with no
   * jump of its own, no label and a condition that is not a literal is `for (;;) { B; if (!(C))
   * break; }`, so a loop with its exit at the end is one graph written either way. (A continue would
   * skip the test in the `for (;;)`; a do loop that breaks, is labelled, or is a block left by break
   * (`do { … } while (false)`) keeps the forms the lift gives it.)
   */
  private testedInBody(
    node:
      | import("ts-morph").WhileStatement
      | import("ts-morph").ForStatement
      | import("ts-morph").DoStatement,
  ):
    | import("ts-morph").WhileStatement
    | import("ts-morph").ForStatement
    | import("ts-morph").DoStatement
    | undefined {
    const cond = Node.isForStatement(node) ? node.getCondition() : node.getExpression();
    if (cond === undefined || cond.getKind() === SyntaxKind.TrueKeyword) return undefined;
    // R4: a do loop with no jump of its own and no label, whose condition is not a literal.
    const exitAtEnd =
      Node.isDoStatement(node) &&
      cond.getKind() !== SyntaxKind.FalseKeyword &&
      !Node.isLabeledStatement(node.getParent()) &&
      loopJumpsOf(node).length === 0 &&
      ![SyntaxKind.BreakStatement, SyntaxKind.ContinueStatement].some((k) =>
        descendantsOfKind(node, k).some(
          (j) => (j as import("ts-morph").BreakStatement).getLabel() !== undefined,
        ),
      );
    if (!exitAtEnd && this.collectAssignedOuterNames(cond).length === 0) return undefined;
    const body = node.getStatement();
    const inner = Node.isBlock(body)
      ? body
          .getStatements()
          .map((st) => st.getText())
          .join("\n")
      : body.getText();
    const test = `if (!(${cond.getText()})) break;`;
    let text: string;
    if (Node.isWhileStatement(node)) text = `while (true) {\n${test}\n${inner}\n}`;
    else if (Node.isForStatement(node)) {
      const init = node.getInitializer()?.getText() ?? "";
      const update = node.getIncrementor()?.getText() ?? "";
      text = `for (${init}; ; ${update}) {\n${test}\n${inner}\n}`;
    } else {
      if (loopJumpsOf(node).some((j) => Node.isContinueStatement(j))) return undefined;
      text = `for (;;) {\n${inner}\n${test}\n}`;
    }
    const file = syntheticFile(
      node,
      "__tested",
      `${syntheticFunction(node)} __tested() {\n${text}\n}`,
    );
    const fn = file.getFunctions()[0];
    if (fn !== undefined) testedFrom.set(fn, node);
    const loop = fn?.getBody()?.asKind(SyntaxKind.Block)?.getStatements()[0];
    return loop !== undefined &&
      (Node.isWhileStatement(loop) || Node.isForStatement(loop) || Node.isDoStatement(loop))
      ? loop
      : undefined;
  }

  /**
   * A while or for loop with breaks, continues and returns that belong to it. Its exits are carried
   * flags: the loop continues while none is set, a for's incrementor runs only when none is, and
   * the returned value is carried too. Returns the loop's results for the return flag and value.
   */
  private liftLoopWithExits(node: Node): { ret: ValueId; retv: ValueId } | undefined {
    const iterating =
      (Node.isForOfStatement(node) || Node.isForInStatement(node)) && iterateLiftable(node);
    if (
      !(
        iterating ||
        Node.isWhileStatement(node) ||
        Node.isForStatement(node) ||
        Node.isDoStatement(node)
      ) ||
      !jumpsSupported(node)
    )
      return undefined;
    const id = this.loopCount;
    const breaks = hasOwnBreak(node);
    const returns = loopReturns(node);
    const no = (): ValueId =>
      this.emit("literal-source", [], 1, {
        origin: { kind: "FalseKeyword", text: "false" },
        label: "false",
      })[0] as ValueId;
    const exits = {
      node,
      ...(breaks ? { brk: `%break${id}` } : {}),
      ...(returns ? { ret: `%return${id}`, retv: `%returnValue${id}` } : {}),
    };
    if (exits.brk !== undefined) this.env.set(exits.brk, no());
    if (exits.ret !== undefined && exits.retv !== undefined) {
      this.env.set(exits.ret, no());
      this.env.set(exits.retv, this.undefinedValue());
    }
    const outer = this.bodyExits;
    this.bodyExits = exits;
    try {
      const names = [exits.brk, exits.ret, exits.retv].filter((n): n is string => n !== undefined);
      if (iterating)
        this.liftIterateBody(
          node as import("ts-morph").ForOfStatement | import("ts-morph").ForInStatement,
          names,
        );
      else this.liftLoopBody(node, names);
    } finally {
      this.bodyExits = outer;
    }
    const ret = exits.ret !== undefined ? this.env.get(exits.ret) : undefined;
    const retv = exits.retv !== undefined ? this.env.get(exits.retv) : undefined;
    return ret !== undefined && retv !== undefined
      ? { ret, retv }
      : { ret: no(), retv: this.undefinedValue() };
  }

  /** After a loop that returns: a total if on its return flag, the rest of the function on the other side. */
  private exitAfterLoop(flag: ValueId, value: ValueId, tail: readonly Node[]): void {
    const before = new Map(this.env);
    const id = `b${this.branchCount++}`;
    const within = this.regionStack.length > 0 ? this.regionStack.join("/") : undefined;
    this.branches.push({ id, cond: flag, ...(within !== undefined ? { within } : {}) });
    const elseReturns: ValueId[] = [];
    this.inRegion(`${id}.e`, () =>
      this.inReturnFrame(elseReturns, () =>
        this.branch(before, () => {
          if (!this.liftStatements(tail, [])) elseReturns.push(this.fallOffValue());
        }),
      ),
    );
    const [returned] = this.emit("sel", [flag, value, elseReturns[0] as ValueId], 1, {
      origin: { kind: "IfReturn" },
    });
    this.reportReturn(returned as ValueId);
  }

  private liftLoopBody(
    node: import("ts-morph").WhileStatement | import("ts-morph").ForStatement | Node,
    exitNames: readonly string[] = [],
    guard?: WhileGuard,
  ): boolean {
    if (!(Node.isWhileStatement(node) || Node.isForStatement(node) || Node.isDoStatement(node)))
      return false;
    const isFor = Node.isForStatement(node);
    // A do loop is a while loop whose first test is skipped: a carried flag, true at the start.
    const isDo = Node.isDoStatement(node);
    const firstName = isDo ? `%first${this.loopCount}` : undefined;
    if (firstName !== undefined) {
      this.env.set(
        firstName,
        this.emit("literal-source", [], 1, {
          origin: { kind: "TrueKeyword", text: "true" },
          label: "true",
        })[0] as ValueId,
      );
    }
    const cond =
      guard !== undefined
        ? guard.cond
        : Node.isForStatement(node)
          ? node.getCondition()
          : node.getExpression();
    const incrementor = Node.isForStatement(node) ? node.getIncrementor() : undefined;
    const body = node.getStatement();

    // A `for` initializer runs once, before the loop.
    if (Node.isForStatement(node)) {
      const init = node.getInitializer();
      if (init !== undefined && Node.isVariableDeclarationList(init))
        this.liftDeclarations(init.getDeclarations());
      else if (init !== undefined) this.liftExpr(init);
    }

    const assigned: string[] = [];
    for (const part of [cond, body, incrementor]) {
      if (part === undefined) continue;
      for (const name of this.collectAssignedOuterNames(part)) {
        if (!assigned.includes(name)) assigned.push(name);
      }
    }
    // The heap token is the last carry: the exit flags and a do loop's first-pass flag are ordinary
    // names when the emitted loop is lifted again, and come before it there too.
    const carried = [
      ...byDeclaration(
        node,
        assigned.filter((name) => this.env.has(name)),
      ),
      ...exitNames,
      ...(firstName !== undefined ? [firstName] : []),
      ...([cond, body, incrementor].some((part) => part !== undefined && this.touchesHeap(part))
        ? [HEAP]
        : []),
    ];
    const inits = carried.map((name) => this.env.get(name) as ValueId);
    const primitive = this.primitiveCarries(carried, inits, [cond, body, incrementor]);

    // The body runs on a copy of the environment, and the original object is restored after it: an
    // enclosing branch holds that object, so it must see the loop's results.
    const saved = this.env;
    this.env = Env.from(saved);
    const frame: LoopFrame = {
      id: `L${this.loopCount++}`,
      start: this.valueCounter,
      depth: 0,
      invariants: [],
      invariantSources: [],
      byOuter: new Map(),
    };
    const carrySources: ValueId[] = [];
    const nexts: ValueId[] = [];
    let condition: ValueId | undefined;
    this.loopFrames.push(frame);
    try {
      this.inRegion(`${frame.id}.b`, () => {
        frame.depth = this.regionStack.length;
        carried.forEach((name, i) => {
          const [value] = this.emit("carry-source", [], 1, {
            label: name === HEAP ? `carry:${i}:heap` : `carry:${i}`,
            origin: { kind: "LoopCarry", text: truncate(name) },
          });
          carrySources.push(value as ValueId);
          this.env.set(name, value as ValueId);
          if (primitive.has(name)) this.knownPrimitive.add(value as ValueId);
        });
        // With exits: the loop continues while no exit is set, and then while its condition holds.
        const stopped = (): ValueId | undefined => {
          const flags = exitNames
            .filter((n) => !n.startsWith("%returnValue"))
            .map((n) => this.env.get(n) as ValueId);
          if (flags.length === 0) return undefined;
          return flags.slice(1).reduce(
            (acc, f) =>
              this.emit("op", [acc, f], 1, {
                origin: { kind: "Binary", text: "||" },
                label: "||",
              })[0] as ValueId,
            flags[0] as ValueId,
          );
        };
        const stop = stopped();
        const going =
          stop !== undefined
            ? (this.emit("op", [stop], 1, {
                origin: { kind: "PrefixUnaryExpression" },
                label: "!",
              })[0] as ValueId)
            : undefined;
        // A guarded loop's condition needs the statements before its test.
        if (guard !== undefined) this.liftStatements(guard.prefix);
        // The written condition: a do loop's first pass does not test it (`first || cond`, lazily).
        const condInert = cond === undefined || this.inert(cond);
        const liftCond = (): ValueId => {
          const c = cond as Node;
          if (firstName === undefined) return this.liftExpr(c);
          const first = this.env.get(firstName) as ValueId;
          if (this.inert(c)) {
            return this.emit("op", [first, this.liftExpr(c)], 1, {
              origin: { kind: "Binary", text: "||" },
              label: "||",
            })[0] as ValueId;
          }
          return this.liftLazy(
            first,
            () => first,
            () => this.liftExpr(c),
          );
        };
        const written =
          cond !== undefined && going !== undefined && !condInert
            ? this.liftLazy(going, liftCond, () => going)
            : cond !== undefined
              ? liftCond()
              : undefined;
        if (firstName !== undefined) {
          this.env.set(
            firstName,
            this.emit("literal-source", [], 1, {
              origin: { kind: "FalseKeyword", text: "false" },
              label: "false",
            })[0] as ValueId,
          );
        }
        condition =
          going !== undefined && written !== undefined && condInert
            ? (this.emit("op", [going, written], 1, {
                origin: { kind: "Binary", text: "&&" },
                label: "&&",
              })[0] as ValueId)
            : (written ??
              going ??
              (this.emit("literal-source", [], 1, {
                origin: { kind: "TrueKeyword", text: "true" },
                label: "true",
              })[0] as ValueId));
        // The body ends on every path, so a continue, a break or a return ends only its own path.
        // With no continue of its own, a `for` loop's update is the last statement of its body
        // (`for (..; c; u) B` is `while (c) { B; u }`): a statement that takes the rest of the body
        // onto its sides takes the update too, as it would the same update written in the body
        // (#1292, the round trip).
        const update =
          incrementor !== undefined && !loopJumpsOf(node).some((j) => Node.isContinueStatement(j))
            ? syntheticFile(node, "__update", `${incrementor.getText()};`).getStatements()[0]
            : undefined;
        const tail = update !== undefined ? [update] : [];
        const tookUpdate =
          guard !== undefined
            ? this.withThrowExits(node, true, () => this.liftStatements(guard.rest, tail))
            : Node.isBlock(body)
              ? this.liftStatements(body.getStatements(), tail)
              : this.liftStatement(body, tail);
        // A body that throws on every path still may run no iterations.
        this.dead = false;
        if (incrementor !== undefined && !(update !== undefined && tookUpdate)) {
          const after = stopped();
          if (after === undefined) this.liftExpr(incrementor);
          else
            this.liftLazy(
              after,
              () => after,
              () => this.liftExpr(incrementor),
            );
        }
        for (const name of carried) nexts.push(this.env.get(name) as ValueId);
      });
    } finally {
      this.loopFrames.pop();
      this.env = saved;
    }

    const results = this.emit("loop", [...inits, ...frame.invariants], carried.length, {
      origin: { kind: isFor ? "ForStatement" : "WhileStatement", text: truncate(node.getText()) },
    });
    const loopNode = this.nodes[this.nodes.length - 1] as MutableNode;
    loopNode.loop = {
      id: frame.id,
      carry: carrySources,
      invariant: frame.invariantSources,
      next: nexts,
      cond: condition as ValueId,
    };
    carried.forEach((name, i) => {
      const out = results[i];
      if (out !== undefined && primitive.has(name)) this.knownPrimitive.add(out);
      if (out !== undefined) this.env.set(name, out);
    });
    return true;
  }

  /**
   * Lifts a `for...of` (values) or `for...in` (keys) loop as a loop node that iterates (#1275, 3A).
   * The iterable is lifted before the loop and is the loop's input after the carries' initial values;
   * the declared loop variable is the body's element source. Iterating is a platform primitive, so
   * this holds for any iterable. Returns false for a form it does not express (`for await`, a jump,
   * a loop variable that is not a single declaration).
   */
  private liftIterate(
    node: import("ts-morph").ForOfStatement | import("ts-morph").ForInStatement,
  ): boolean {
    if (!iterateLiftable(node)) return false;
    // A lowering writes an iterating loop's condition as a leading `if (!(c)) break;`: it is that.
    const guard = iterateGuard(node);
    if (guard !== undefined) return this.liftIterateBody(node, [], guard);
    if (hasJump(node)) {
      // A loop that returns needs the rest of the function, and lifts from liftStatements.
      if (loopReturns(node) || !jumpsSupported(node)) return false;
      return this.liftLoopWithExits(node) !== undefined;
    }
    return this.liftIterateBody(node, []);
  }

  /**
   * The body of an iterating loop, with the exit flags `exitNames` carried (#1276): the loop goes on
   * while none is set, its condition, tested before the body. `guard` is a written condition.
   */
  private liftIterateBody(
    node: import("ts-morph").ForOfStatement | import("ts-morph").ForInStatement,
    exitNames: readonly string[],
    guard?: Node,
  ): boolean {
    const initializer = node.getInitializer();
    // `for (x in o)` with an existing x: each element is assigned to x, which the loop carries.
    const existing = Node.isIdentifier(initializer) ? initializer : undefined;
    const list = existing ? undefined : (initializer as import("ts-morph").VariableDeclarationList);
    const decl = list?.getDeclarations()[0];
    const declared = decl !== undefined ? patternNames(decl.getNameNode()) : [];
    const of: IterateKind = Node.isForOfStatement(node)
      ? node.isAwaited()
        ? "async values"
        : "values"
      : "keys";
    const body = node.getStatement();

    const iterable = this.liftExpr(node.getExpression());
    // Each step reads the iterable, so an iterating loop always carries the heap token, last.
    const assigned = this.collectAssignedOuterNames(body).filter(
      (name) => this.env.has(name) && !declared.includes(name),
    );
    if (
      existing !== undefined &&
      this.env.has(existing.getText()) &&
      !this.cells.has(existing.getText()) &&
      !assigned.includes(existing.getText())
    )
      assigned.unshift(existing.getText());
    const carried = [...byDeclaration(node, assigned), ...exitNames, HEAP];
    const inits = carried.map((name) => this.env.get(name) as ValueId);
    // A name the iteration writes holds the elements, which may be objects.
    const primitive = this.primitiveCarries(
      carried.filter((name) => name !== existing?.getText()),
      carried
        .filter((name) => name !== existing?.getText())
        .map((name) => this.env.get(name) as ValueId),
      [body],
    );

    const saved = this.env;
    this.env = Env.from(saved);
    const frame: LoopFrame = {
      id: `L${this.loopCount++}`,
      start: this.valueCounter,
      depth: 0,
      invariants: [],
      invariantSources: [],
      byOuter: new Map(),
    };
    const carrySources: ValueId[] = [];
    const nexts: ValueId[] = [];
    let element: ValueId | undefined;
    let condition: ValueId | undefined;
    this.loopFrames.push(frame);
    try {
      this.inRegion(`${frame.id}.b`, () => {
        frame.depth = this.regionStack.length;
        carried.forEach((name, i) => {
          const [value] = this.emit("carry-source", [], 1, {
            label: name === HEAP ? `carry:${i}:heap` : `carry:${i}`,
            origin: { kind: "LoopCarry", text: truncate(name) },
          });
          carrySources.push(value as ValueId);
          this.env.set(name, value as ValueId);
          if (primitive.has(name)) this.knownPrimitive.add(value as ValueId);
        });
        [element] = this.emit("carry-source", [], 1, {
          label: "element",
          origin: {
            kind: "LoopElement",
            text: truncate((decl?.getNameNode() ?? existing)?.getText() ?? ""),
          },
        }) as [ValueId];
        // The condition is tested first: none of the exits is set (or the written guard holds).
        const flags = exitNames
          .filter((n) => !n.startsWith("%returnValue"))
          .map((n) => this.env.get(n) as ValueId);
        if (guard !== undefined) condition = this.liftExpr(guard);
        else if (flags.length > 0) {
          const stop = flags.slice(1).reduce(
            (acc, f) =>
              this.emit("op", [acc, f], 1, {
                origin: { kind: "Binary", text: "||" },
                label: "||",
              })[0] as ValueId,
            flags[0] as ValueId,
          );
          condition = this.emit("op", [stop], 1, {
            origin: { kind: "PrefixUnaryExpression" },
            label: "!",
          })[0] as ValueId;
        }
        if (decl !== undefined) this.bindPattern(decl.getNameNode(), element);
        else if (existing !== undefined) this.assignTo(existing, element as ValueId);
        try {
          const statements = Node.isBlock(body) ? body.getStatements() : [body];
          // The written guard, first, and again last when a lowering tests it after each pass too.
          const trailing = guard !== undefined && trailingIterateGuard(node) !== undefined ? 1 : 0;
          this.withThrowExits(node, guard !== undefined, () =>
            this.liftStatements(
              guard !== undefined ? statements.slice(1, statements.length - trailing) : statements,
              [],
            ),
          );
        } finally {
          this.dead = false;
        }
        for (const name of carried) nexts.push(this.env.get(name) as ValueId);
      });
    } finally {
      this.loopFrames.pop();
      this.env = saved;
    }

    const results = this.emit("loop", [...inits, iterable, ...frame.invariants], carried.length, {
      origin: { kind: node.getKindName(), text: truncate(node.getText()) },
      label: ITERATE_LABEL[of],
    });
    const loopNode = this.nodes[this.nodes.length - 1] as MutableNode;
    loopNode.loop = {
      id: frame.id,
      carry: carrySources,
      invariant: frame.invariantSources,
      next: nexts,
      ...(condition !== undefined ? { cond: condition } : {}),
      iterate: { element: element as ValueId, of },
    };
    carried.forEach((name, i) => {
      const out = results[i];
      if (out !== undefined && primitive.has(name)) this.knownPrimitive.add(out);
      if (out !== undefined) this.env.set(name, out);
    });
    return true;
  }

  /**
   * The value a loop body sees for `value`. A value made before the loop, or at top level, is outside
   * the body: the body reads it as an invariant, a source inside the body, and the loop takes the
   * outer value as an input. Other values are the body's own, and are returned as they are.
   */
  private throughLoop(value: ValueId, level = this.loopFrames.length - 1): ValueId {
    const frame = this.loopFrames[level];
    if (frame === undefined) return value;
    if (valueIndex(value) >= frame.start && !this.topLevel.has(value)) return value;
    const known = frame.byOuter.get(value);
    if (known !== undefined) return known;
    // The loop takes the value as the enclosing loop's body sees it: an enclosing invariant, when the
    // value is outside that loop too, so every loop's inputs are what its body reads.
    const outerInput = this.throughLoop(value, level - 1);
    // The invariant sits at the body's own level, whatever nested region the read is in.
    const saved = this.regionStack.splice(frame.depth);
    let source: ValueId;
    try {
      [source] = this.emit("carry-source", [], 1, {
        label: `invariant:${frame.invariants.length}`,
        origin: { kind: "LoopInvariant", text: truncate(String(value)) },
      }) as [ValueId];
    } finally {
      this.regionStack.push(...saved);
    }
    frame.invariants.push(outerInput);
    frame.invariantSources.push(source);
    frame.byOuter.set(value, source);
    this.invariantOuter.set(source, outerInput);
    return source;
  }

  private liftDeclarations(decls: readonly import("ts-morph").VariableDeclaration[]): void {
    for (const decl of decls) {
      const init = decl.getInitializer();
      const value =
        init !== undefined
          ? this.liftExpr(init)
          : this.emit("literal-source", [], 1, {
              origin: { kind: "Uninitialized" },
              label: "Uninitialized",
            })[0];
      this.bindPattern(decl.getNameNode(), value as ValueId);
    }
  }

  /**
   * Bind a name or a destructuring pattern to a value: each element reads its member (`.key`, a
   * computed key, or an index) and takes its default when that is undefined. An array pattern reads
   * by index, which is what it means for arrays and strings; an object rest is an operation that
   * names the keys it leaves out.
   */
  private bindPattern(nameNode: Node, value: ValueId): void {
    if (Node.isIdentifier(nameNode)) {
      const name = nameNode.getText();
      // A cell made ahead of the declaration, for a hoisted function: the declaration writes it.
      if (this.hoistedCells.has(name) && this.env.has(name)) {
        this.writeCell(name, value);
        return;
      }
      if (this.cells.has(name)) {
        // A name a closure rebinds is declared as a new cell holding its first value.
        const [cell] = this.emit("op", [value], 1, {
          origin: { kind: "ObjectLiteral", text: truncate(name) },
          label: 'object:["value"]',
        });
        this.env.set(name, cell as ValueId);
        return;
      }
      this.nameValue(value, name);
      this.env.set(name, value);
      return;
    }
    const read = (label: string, inputs: ValueId[], text: string): ValueId =>
      this.emit("op", inputs, 1, {
        origin: { kind: "Destructure", text: truncate(text) },
        label,
      })[0] as ValueId;
    const literal = (text: string): ValueId =>
      this.emit("literal-source", [], 1, {
        origin: { kind: "Literal", text },
        label: normalizeLiteral(text),
      })[0] as ValueId;
    if (Node.isObjectBindingPattern(nameNode) && nameNode.getElements().length === 0) {
      // `{}` reads nothing, but its value must be one an object can be made of (RequireObject-
      // Coercible): null and undefined are a TypeError, raised as the iterator protocol raises one.
      const p = `${ITERATOR_PREFIX}${this.iteratorCount++}_`;
      this.env.set(`${p}src`, value);
      this.liftSynthetic(nameNode, `if (${p}src === null || ${p}src === undefined) (0)();`);
      this.env.delete(`${p}src`);
      return;
    }
    if (Node.isObjectBindingPattern(nameNode)) {
      const taken: string[] = [];
      // A computed key's value is taken too: an input of the rest after the object (#1370).
      const takenKeys: ValueId[] = [];
      for (const el of nameNode.getElements()) {
        if (el.getDotDotDotToken() !== undefined) {
          this.bindPattern(
            el.getNameNode(),
            read(`ObjectRest:${JSON.stringify(taken)}`, [value, ...takenKeys], el.getText()),
          );
          continue;
        }
        const key = el.getPropertyNameNode() ?? el.getNameNode();
        let member: ValueId;
        if (Node.isComputedPropertyName(key)) {
          const k = this.liftExpr(key.getExpression());
          takenKeys.push(k);
          member = read("ElementAccess", [value, k], el.getText());
        } else {
          const name = literalKeyName(key);
          taken.push(name);
          member = /^[A-Za-z_$][\w$]*$/.test(name)
            ? read(`.${name}`, [value], el.getText())
            : read("ElementAccess", [value, literal(JSON.stringify(name))], el.getText());
        }
        const init = el.getInitializer();
        this.bindPattern(
          el.getNameNode(),
          init !== undefined ? this.withDefault(member, init) : member,
        );
      }
      return;
    }
    if (Node.isArrayBindingPattern(nameNode)) {
      // ECMAScript's iterator protocol (#1370): each element is one step, its default and its own
      // pattern applied before the next step; a rest takes the remaining steps; an iterator left
      // unfinished is closed. Indexes are what an array's iterator gives, not what every iterable's
      // does (a Set, a Map, a generator, a string's code points).
      const it = this.openIterator(nameNode, value);
      for (const el of nameNode.getElements()) {
        if (Node.isOmittedExpression(el)) {
          it.step();
          continue;
        }
        if (el.getDotDotDotToken() !== undefined) {
          this.bindPattern(el.getNameNode(), it.rest());
          continue;
        }
        const member = it.step();
        const init = el.getInitializer();
        this.bindPattern(
          el.getNameNode(),
          init !== undefined ? this.withDefault(member, init) : member,
        );
      }
      it.close();
      return;
    }
    for (const name of patternNames(nameNode)) this.env.set(name, value);
  }

  /** `value`, or the default when value is undefined; the default runs only then. */
  private withDefault(value: ValueId, init: Node): ValueId {
    const missing = this.emit("op", [value, this.undefinedValue()], 1, {
      origin: { kind: "Binary", text: "===" },
      label: "===",
    })[0] as ValueId;
    if (this.inert(init)) {
      const d = this.liftExpr(init);
      return this.emit("sel", [missing, d, value], 1, {
        origin: { kind: "Conditional" },
      })[0] as ValueId;
    }
    return this.liftLazy(
      missing,
      () => this.liftExpr(init),
      () => value,
    );
  }

  /** Run `body` with `segment` pushed onto the region path, then restore it. */
  private inRegion<T>(segment: string, body: () => T): T {
    this.regionStack.push(segment);
    try {
      return body();
    } finally {
      this.regionStack.pop();
    }
  }

  /** Run `body` over a cloned env and return the resulting env, restoring `this.env`. */
  private branch(base: ReadonlyMap<string, ValueId>, body: () => void, fork = false): Env {
    const saved = this.env;
    // A fork reads through to `base`, which must not change while the body runs (liftIf's).
    const clone = fork && base instanceof Env ? base.fork() : Env.from(base);
    // Swap in the clone as the live env for the duration of the branch.
    this.env = clone;
    const deadBefore = this.dead;
    this.dead = false;
    try {
      body();
    } finally {
      this.lastSideDead = this.dead;
      this.dead = deadBefore;
      this.env = saved;
    }
    return clone;
  }

  /**
   * Summarize a whole region (loop, switch, try, unknown statement) as one opaque
   * node: inputs are every value the region reads; outputs re-define every outer
   * name the region may assign. Any `return` inside contributes its expression as
   * an observation. This is the coarsest sound summary (DEC-DUC-SCOPE-001).
   */
  private liftOpaqueRegion(
    node: Node,
    kind: "loop" | "op",
    opts: { discardOutputs?: boolean } = {},
  ): void {
    const reads = this.collectReads(node);
    const assigned = opts.discardOutputs ? [] : this.collectAssignedOuterNames(node);
    const outputs = this.emit(kind, reads, assigned.length, {
      origin: { kind: node.getKindName(), text: truncate(node.getText()) },
      label: this.opaqueLabel(node.getKindName(), node),
    });
    assigned.forEach((name, i) => {
      const out = outputs[i];
      if (out !== undefined) this.env.set(name, out);
    });
    // Observations from returns that belong to this region's own scope. A return
    // inside a nested function, method, or accessor returns from that closure, not
    // from the atom, so it is not an observation here; the closure's captured reads
    // are already in `reads`. A return's expression is lifted with the region's own
    // bindings (loop variables, body-local declarations, parameters of nested
    // closures) in scope, bound to the region's output, so they are not reported as
    // free identifiers of the atom.
    const returns = descendantsOfKind(node, SyntaxKind.ReturnStatement).filter(
      (ret) => ret.getExpression() !== undefined && !isInsideNestedFunction(ret, node),
    );
    if (returns.length > 0) {
      const locals = collectRegionLocals(node);
      const scope =
        locals.size > 0
          ? (this.emit("op", reads, 1, {
              origin: { kind: "RegionScope" },
              label: this.opaqueLabel("RegionScope", node),
            })[0] as ValueId)
          : undefined;
      for (const ret of returns) {
        const expr = ret.getExpression() as Node;
        this.obs.push(
          scope === undefined ? this.liftExpr(expr) : this.liftExprWithShadow(expr, locals, scope),
        );
      }
    }
  }

  /** Lifts `expr` with each name in `shadowed` bound to `value`, then restores the environment. */
  private liftExprWithShadow(expr: Node, shadowed: Set<string>, value: ValueId): ValueId {
    const saved = new Map<string, ValueId | undefined>();
    for (const name of shadowed) {
      saved.set(name, this.env.get(name));
      this.env.set(name, value);
    }
    try {
      return this.liftExpr(expr);
    } finally {
      for (const [name, prev] of saved) {
        if (prev === undefined) this.env.delete(name);
        else this.env.set(name, prev);
      }
    }
  }

  /**
   * Every value a subtree reads. Identifiers bound *inside* the subtree (loop
   * variables, body-local `const`/`let`, a nested closure's own parameters) are
   * internal to the opaque region and are skipped — resolving them would mint a
   * spurious diamond-source for a name that is not actually an external unknown.
   */
  private collectReads(node: Node, extraLocals: ReadonlySet<string> = new Set()): ValueId[] {
    const locals = collectRegionLocals(node);
    for (const name of extraLocals) locals.add(name);
    const values: ValueId[] = [];
    const seen = new Set<ValueId>();
    for (const id of descendantsOfKind(node, SyntaxKind.Identifier)) {
      if (!isValueRead(id)) continue;
      const name = id.getText();
      if (locals.has(name)) continue; // declared inside this region — not a read of outer scope
      const value = this.resolveIdentifier(name);
      if (!seen.has(value)) {
        seen.add(value);
        values.push(value);
      }
    }
    return values;
  }

  /**
   * Outer names a subtree may assign. Covers identifier targets (`x = …`, `x +=
   * …`, `x++`) and member/element targets whose base is an outer identifier
   * (`o.v = …`, `arr[i] = …`) — the latter mutate the object the name refers to,
   * so the loop summary must re-define that name or the mutation's influence is
   * lost.
   */
  private collectAssignedOuterNames(node: Node): string[] {
    const names = new Set<string>();
    const consider = (target: Node | undefined): void => {
      // A member store rebinds no name (format version 8, #2348): its object is not carried.
      if (
        target !== undefined &&
        (Node.isPropertyAccessExpression(target) || Node.isElementAccessExpression(target))
      )
        return;
      const base = baseIdentifierOfTarget(target);
      // A cell is one object for the whole scope: writing it rebinds nothing (#1276).
      // So is a binding outside the atom: a write changes the binding, not a value carried here.
      if (
        base !== undefined &&
        this.env.has(base) &&
        !this.cells.has(base) &&
        !this.bindings.has(base)
      )
        names.add(base);
    };
    // The node itself counts too: a loop's incrementor is often a bare assignment (`i = i + 1`).
    const bins = [
      ...(Node.isBinaryExpression(node) ? [node] : []),
      ...descendantsOfKind(node, SyntaxKind.BinaryExpression),
    ];
    // A destructuring assignment's targets are every name its pattern writes (`({ a: x, b } = o)`,
    // `[x, , ...y] = xs`, defaults and nested patterns included).
    const considerPattern = (target: Node): void => {
      if (Node.isParenthesizedExpression(target)) {
        considerPattern(target.getExpression());
        return;
      }
      if (Node.isObjectLiteralExpression(target)) {
        for (const p of target.getProperties()) {
          if (Node.isShorthandPropertyAssignment(p)) consider(p.getNameNode());
          else if (Node.isPropertyAssignment(p)) {
            const init = p.getInitializer();
            if (init !== undefined) considerPattern(init);
          } else if (Node.isSpreadAssignment(p)) considerPattern(p.getExpression());
        }
        return;
      }
      if (Node.isArrayLiteralExpression(target)) {
        for (const el of target.getElements()) {
          if (Node.isSpreadElement(el)) considerPattern(el.getExpression());
          else if (!Node.isOmittedExpression(el)) considerPattern(el);
        }
        return;
      }
      // A default (`x = 1` in a pattern) writes its left side.
      if (
        Node.isBinaryExpression(target) &&
        target.getOperatorToken().getKind() === SyntaxKind.EqualsToken
      )
        considerPattern(target.getLeft());
      else consider(target);
    };
    for (const bin of bins) {
      const op = bin.getOperatorToken().getKind();
      if (op === SyntaxKind.EqualsToken) considerPattern(bin.getLeft());
      else if (COMPOUND_ASSIGN.has(op)) consider(bin.getLeft());
    }
    const unaries = [
      ...(Node.isPostfixUnaryExpression(node) || Node.isPrefixUnaryExpression(node) ? [node] : []),
      ...descendantsOfKind(node, SyntaxKind.PostfixUnaryExpression),
      ...descendantsOfKind(node, SyntaxKind.PrefixUnaryExpression),
    ];
    // Only a step assigns its operand: `!x` and `-x` read it.
    for (const un of unaries) {
      const op = un.getOperatorToken();
      if (op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken)
        consider(un.getOperand());
    }
    return [...names];
  }

  // --- expressions ---
  private liftExpr(node: Node): ValueId {
    const overridden = this.chainBases.get(node.compilerNode);
    if (overridden !== undefined) return overridden;
    // `a?.b.c`: the whole chain short-circuits on its first optional link (#1360).
    const optionalLink = this.innermostOptionalLink(node);
    if (optionalLink !== undefined) return this.liftOptionalChain(node, optionalLink);
    if (node.getKind() === SyntaxKind.ThisKeyword) return this.thisValue();
    // `new.target` and `import.meta` are what the platform gives the call or the module, read like
    // a platform primitive by their text (#1173).
    if (Node.isMetaProperty(node)) return this.resolveName(node.getText());
    // `({ "q r": () => .. })["q r"]` is the function, named by the key (#1825): how a name no
    // binding can give is written, and read back as the function alone.
    const keyed = keyNamedDefinition(node);
    if (keyed !== undefined) return this.liftExpr(keyed);
    if (Node.isIdentifier(node)) {
      // `undefined`, unless a binding shadows it, is the literal: the same value a bare `return;` has.
      if (node.getText() === "undefined" && !this.env.has("undefined"))
        return this.undefinedValue();
      // `arguments`, unless a binding shadows it, is the function's own (#1330).
      if (
        node.getText() === "arguments" &&
        !this.env.has("arguments") &&
        !this.bindings.has("arguments") &&
        (this.ownsArguments || this.env.has(ARGUMENTS))
      )
        return this.argumentsValue();
      return this.resolveIdentifier(node.getText());
    }
    if (Node.isRegularExpressionLiteral(node)) return this.liftRegexLiteral(node.getText());
    if (isLiteralExpression(node)) {
      return this.emit("literal-source", [], 1, {
        origin: { kind: node.getKindName(), text: truncate(node.getText()) },
        label: normalizeLiteral(node.getText()),
      })[0] as ValueId;
    }
    if (Node.isParenthesizedExpression(node)) {
      return this.liftExpr(node.getExpression());
    }
    if (
      Node.isAsExpression(node) ||
      Node.isTypeAssertion(node) ||
      Node.isNonNullExpression(node) ||
      Node.isSatisfiesExpression(node)
    ) {
      return this.liftExpr(node.getExpression());
    }
    if (Node.isBinaryExpression(node)) {
      return this.liftBinary(node);
    }
    if (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) {
      const operand = node.getOperand();
      // The operator is structure: `-x` and `+x`, `++x` and `x++` are different operations.
      const token = ts.tokenToString(node.getOperatorToken()) ?? node.getKindName();
      const value = this.liftExpr(operand);
      // `o[k]++` reads and writes the member of one lifting of `o` and `k`.
      const target =
        (token === "++" || token === "--") && this.plainMember(operand)
          ? this.targetOfRead(operand, value)
          : undefined;
      // `x++` and `x--` are worth the value before the step, as a number or a bigint (#1276):
      // ToNumeric, once, which `-(-x)` is (`+x` throws on a bigint, #1370). The step is of that
      // value, so an object's valueOf runs once, as ECMAScript's does.
      const parent = node.getParent();
      const valueUsed =
        Node.isPostfixUnaryExpression(node) &&
        !Node.isExpressionStatement(parent) &&
        !(Node.isForStatement(parent) && parent.getIncrementor() === node);
      const negate = (v: ValueId): ValueId =>
        this.emit("op", [v], 1, {
          origin: { kind: "PrefixUnaryExpression" },
          label: "-",
        })[0] as ValueId;
      const before = valueUsed ? negate(negate(value)) : undefined;
      const [out] = this.emit("op", [before ?? value], 1, {
        origin: { kind: node.getKindName() },
        label: Node.isPrefixUnaryExpression(node) ? token : `post${token}`,
      });
      // ++/-- writes its operand: a binding is reassigned, a member written (`o.x++`, `o[k]--`,
      // `this.#n++`), as `x += 1` would. No other unary operator does: `-x` leaves x as it is.
      const steps = token === "++" || token === "--";
      if (
        steps &&
        (Node.isPropertyAccessExpression(operand) || Node.isElementAccessExpression(operand))
      )
        this.assignTo(operand, out as ValueId, target);
      else if (steps && Node.isIdentifier(operand) && this.isBinding(operand.getText()))
        this.writeBinding(operand.getText(), out as ValueId);
      else if (steps && Node.isIdentifier(operand) && this.env.has(operand.getText())) {
        if (this.cells.has(operand.getText())) this.writeCell(operand.getText(), out as ValueId);
        else this.env.set(operand.getText(), out as ValueId);
      }
      return before ?? (out as ValueId);
    }
    if (Node.isConditionalExpression(node)) {
      const cond = this.liftExpr(node.getCondition());
      // An arm that could do more than produce a value runs only when it is chosen: a branch.
      if (!this.inert(node.getWhenTrue()) || !this.inert(node.getWhenFalse())) {
        return this.liftLazy(
          cond,
          () => this.liftExpr(node.getWhenTrue()),
          () => this.liftExpr(node.getWhenFalse()),
        );
      }
      const whenTrue = this.liftExpr(node.getWhenTrue());
      const whenFalse = this.liftExpr(node.getWhenFalse());
      return this.emit("sel", [cond, whenTrue, whenFalse], 1, {
        origin: { kind: "Conditional" },
      })[0] as ValueId;
    }
    // `import(specifier)`: loading a module at run time, a heap operation on its arguments whose value
    // is the promise of the module's namespace (#1292).
    if (Node.isCallExpression(node) && node.getExpression().getKind() === SyntaxKind.ImportKeyword)
      return this.emit("op", this.liftElements(node.getArguments() as Node[]), 1, {
        origin: { kind: "ImportCall", text: truncate(node.getText()) },
        label: "import()",
        heap: true,
      })[0] as ValueId;
    if (Node.isCallExpression(node) && Node.isSuperExpression(node.getExpression())) {
      // `super(args)` in a derived constructor (#1276): it makes the receiver, so it is `this` after.
      const [made] = this.emit("op", this.liftElements(node.getArguments() as Node[]), 1, {
        origin: { kind: "SuperCall", text: truncate(node.getText()) },
        label: "super",
        heap: true,
      });
      // A receiver held in a cell (an arrow made before the call reads it) is written there (#1330).
      if (this.cells.has(THIS) && this.env.has(THIS)) this.writeCell(THIS, made as ValueId);
      else this.env.set(THIS, made as ValueId);
      return made as ValueId;
    }
    if (Node.isCallExpression(node) && !this.optional(node)) {
      // `__yakccObjectRest(o, ["a", ..], k, ..)`, the runtime's, as the TypeScript lowering writes
      // an object rest: the `ObjectRest` operation it stands for (#1330), its computed keys after
      // the object (#1370).
      const callee = node.getExpression();
      const [restOf, takenList, ...takenKeys] = node.getArguments();
      if (
        Node.isIdentifier(callee) &&
        callee.getText() === OBJECT_REST_PRIMITIVE &&
        this.isPlatformName(OBJECT_REST_PRIMITIVE) &&
        node.getArguments().length >= 2 &&
        takenKeys.every((k) => !Node.isSpreadElement(k)) &&
        restOf !== undefined &&
        Node.isArrayLiteralExpression(takenList) &&
        takenList.getElements().every((e) => Node.isStringLiteral(e))
      ) {
        const taken = takenList
          .getElements()
          .map((e) => (e as import("ts-morph").StringLiteral).getLiteralValue());
        const object = this.liftExpr(restOf);
        return this.emit("op", [object, ...takenKeys.map((k) => this.liftExpr(k))], 1, {
          origin: { kind: "Destructure", text: truncate(node.getText()) },
          label: `ObjectRest:${JSON.stringify(taken)}`,
        })[0] as ValueId;
      }
    }
    if (Node.isCallExpression(node) && !this.optional(node)) {
      // `Math.sin(x)`, with `Math` the platform's: the operation `Math.sin`, a reference to the atom
      // that implements it (DEC-DUC-OPERATIONS-AS-ATOMS-001, #1362). Pure, as `+` is.
      const op = this.operationCall(node);
      if (op !== undefined)
        return this.emit("op", this.liftElements(node.getArguments() as Node[]), 1, {
          origin: { kind: "Operation", text: truncate(node.getText()) },
          label: op,
        })[0] as ValueId;
    }
    if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
      const inputs: ValueId[] = [];
      const callee = node.getExpression();
      if (callee !== undefined && Node.isPropertyAccessExpression(callee)) {
        // A method's lookup is ordered just before its call, after the arguments (#1285): a
        // lowering writes `o.f(args)`, the lookup inside the call, so that is the order it keeps.
        // `super.f(args)` is the parent's f, called with this function's receiver (#1294).
        const viaSuper = Node.isSuperExpression(callee.getExpression());
        const base = viaSuper ? this.thisValue() : this.liftExpr(callee.getExpression());
        const args = this.liftElements(node.getArguments() as Node[]);
        const [method] = this.emit("op", [base], 1, {
          origin: { kind: "PropertyAccess", text: truncate(callee.getText()) },
          label: viaSuper
            ? `super.${callee.getName()}`
            : `${this.optional(callee) ? "?." : "."}${callee.getName()}`,
        });
        inputs.push(method as ValueId, ...args);
      } else if (callee !== undefined && Node.isElementAccessExpression(callee)) {
        // So is a method looked up by a key, `o[k](args)`: the object and the key first, then the
        // arguments, then the lookup. `super[k](args)` is the parent's member k, called with this
        // function's receiver (#1330).
        const viaSuper = Node.isSuperExpression(callee.getExpression());
        const base = viaSuper ? this.thisValue() : this.liftExpr(callee.getExpression());
        const key = this.liftExpr(callee.getArgumentExpressionOrThrow());
        const args = this.liftElements(node.getArguments() as Node[]);
        const [method] = this.emit("op", [base, key], 1, {
          origin: { kind: "ElementAccess" },
          ...(viaSuper
            ? { label: "super[]" }
            : this.optional(callee)
              ? { label: "ElementAccess?." }
              : {}),
        });
        inputs.push(method as ValueId, ...args);
      } else if (
        callee !== undefined &&
        Node.isIdentifier(callee) &&
        this.cells.has(callee.getText()) &&
        this.env.has(callee.getText())
      ) {
        // A call through a cell is `(0, cell.value)(args)`: the function, with no receiver (#1276).
        const read = this.resolveIdentifier(callee.getText());
        const [zero] = this.emit("literal-source", [], 1, {
          origin: { kind: "NumericLiteral", text: "0" },
          label: "0",
        });
        const [fn] = this.emit("op", [zero as ValueId, read], 1, {
          origin: { kind: "Binary", text: "," },
          label: ",",
        });
        inputs.push(fn as ValueId, ...this.liftElements(node.getArguments() as Node[]));
      } else {
        let fn = callee !== undefined ? this.liftExpr(callee) : undefined;
        // A function read into a name and then called has no receiver: `const m = o.m; m()` is not
        // `o.m()`. A call of a member read's value means the method call, so the name's value is
        // `(0, m)`, as a lowering writes it (#1330).
        if (
          fn !== undefined &&
          callee !== undefined &&
          !this.isMemberCallee(callee) &&
          this.isMemberRead(fn)
        ) {
          const [zero] = this.emit("literal-source", [], 1, {
            origin: { kind: "NumericLiteral", text: "0" },
            label: "0",
          });
          fn = this.emit("op", [zero as ValueId, fn], 1, {
            origin: { kind: "Binary", text: "," },
            label: ",",
          })[0] as ValueId;
        }
        if (fn !== undefined) inputs.push(fn);
        inputs.push(...this.liftElements(node.getArguments() as Node[]));
      }
      const optional = Node.isCallExpression(node) && this.optional(node);
      return this.emit("op", inputs, 1, {
        origin: { kind: node.getKindName(), text: truncate(node.getText()) },
        ...(optional ? { label: `${node.getKindName()}?.` } : {}),
      })[0] as ValueId;
    }
    if (Node.isPropertyAccessExpression(node) && Node.isSuperExpression(node.getExpression())) {
      // `super.a`: the parent's member a, read with this function's receiver (#1294).
      return this.emit("op", [this.thisValue()], 1, {
        origin: { kind: "PropertyAccess", text: truncate(node.getText()) },
        label: `super.${node.getName()}`,
      })[0] as ValueId;
    }
    if (Node.isElementAccessExpression(node) && Node.isSuperExpression(node.getExpression())) {
      // `super[k]`: the parent's member k, read with this function's receiver (#1330).
      return this.emit(
        "op",
        [this.thisValue(), this.liftExpr(node.getArgumentExpressionOrThrow())],
        1,
        { origin: { kind: "ElementAccess", text: truncate(node.getText()) }, label: "super[]" },
      )[0] as ValueId;
    }
    if (Node.isPropertyAccessExpression(node)) {
      // The member name is structure: `o.a` and `o.b` are different reads.
      return this.emit("op", [this.liftExpr(node.getExpression())], 1, {
        origin: { kind: "PropertyAccess", text: truncate(node.getText()) },
        label: `${this.optional(node) ? "?." : "."}${node.getName()}`,
      })[0] as ValueId;
    }
    if (Node.isElementAccessExpression(node)) {
      const inputs = [
        this.liftExpr(node.getExpression()),
        this.liftExpr(node.getArgumentExpressionOrThrow()),
      ];
      return this.emit("op", inputs, 1, {
        origin: { kind: "ElementAccess" },
        ...(this.optional(node) ? { label: "ElementAccess?." } : {}),
      })[0] as ValueId;
    }
    if (Node.isSpreadElement(node)) {
      return this.emit("op", [this.liftExpr(node.getExpression())], 1, {
        origin: { kind: "SpreadElement" },
        label: "...",
      })[0] as ValueId;
    }
    if (Node.isArrayLiteralExpression(node)) {
      const elements = node.getElements();
      const holes = elements.flatMap((el, i) => (Node.isOmittedExpression(el) ? [i] : []));
      const inputs = this.liftElements(elements.filter((el) => !Node.isOmittedExpression(el)));
      // A hole (`[, a]`) is no element at all, not `undefined`: its positions are structure (#1330).
      return this.emit("op", inputs, 1, {
        origin: { kind: "ArrayLiteral" },
        ...(holes.length > 0 ? { label: `array-with-holes:${JSON.stringify(holes)}` } : {}),
      })[0] as ValueId;
    }
    if (Node.isObjectLiteralExpression(node)) {
      return this.liftObjectLiteral(node);
    }
    if (Node.isTemplateExpression(node)) {
      // The literal parts are structure; the expressions between them are the inputs. A part is its
      // value (cooked), as a string literal's label is: `\x61` and `a` are one part (#1303).
      const parts = [
        cookedTextOf(node.getHead()),
        ...node.getTemplateSpans().map((span) => cookedTextOf(span.getLiteral())),
      ];
      const inputs = node.getTemplateSpans().map((span) => this.liftExpr(span.getExpression()));
      return this.emit("op", inputs, 1, {
        origin: { kind: "Template" },
        label: `template:${labelJson(parts)}`,
      })[0] as ValueId;
    }
    if (Node.isTaggedTemplateExpression(node)) {
      const template = node.getTemplate();
      // A tag written as a member (`o.f\`..\``) is called with its object, as a method call is;
      // a member's value read into a name and then the tag has no receiver, `(0, m)` (#1370).
      const tagNode = node.getTag();
      let tag = this.liftExpr(tagNode);
      if (!this.isMemberCallee(tagNode) && this.isMemberRead(tag)) {
        const [zero] = this.emit("literal-source", [], 1, {
          origin: { kind: "NumericLiteral", text: "0" },
          label: "0",
        });
        tag = this.emit("op", [zero as ValueId, tag], 1, {
          origin: { kind: "Binary", text: "," },
          label: ",",
        })[0] as ValueId;
      }
      const inputs = [tag];
      // A tag sees each part's value and its raw text (`strings.raw`): the label carries both, the
      // value null where an escape has none (#1303).
      const both = (part: Node): [string | null, string] => [
        hasInvalidEscape(part) ? null : cookedTextOf(part),
        rawTextOf(part),
      ];
      let parts: [string | null, string][];
      if (Node.isTemplateExpression(template)) {
        parts = [
          both(template.getHead()),
          ...template.getTemplateSpans().map((span) => both(span.getLiteral())),
        ];
        for (const span of template.getTemplateSpans())
          inputs.push(this.liftExpr(span.getExpression()));
      } else {
        parts = [both(template)];
      }
      return this.emit("op", inputs, 1, {
        origin: { kind: "TaggedTemplate" },
        label: `tagged:${labelJson(parts)}`,
      })[0] as ValueId;
    }
    if (Node.isTypeOfExpression(node)) {
      // `typeof name` of a binding outside the atom is typeof of the reference, as of any free name,
      // not of a read of it: an unresolvable name's typeof is "undefined", where reading it throws.
      // It stays in order with the writes around it, as the read would.
      let operand: Node = node.getExpression();
      while (Node.isParenthesizedExpression(operand)) operand = operand.getExpression();
      if (Node.isIdentifier(operand) && this.isBinding(operand.getText()))
        return this.emit("op", [this.throughLoop(this.resolveName(operand.getText()))], 1, {
          origin: { kind: node.getKindName() },
          label: node.getKindName(),
          heap: true,
        })[0] as ValueId;
    }
    if (Node.isTypeOfExpression(node) || Node.isVoidExpression(node)) {
      // An operator on one value: its operand is the input.
      return this.emit("op", [this.liftExpr(node.getExpression())], 1, {
        origin: { kind: node.getKindName() },
        label: node.getKindName(),
      })[0] as ValueId;
    }
    if (Node.isAwaitExpression(node) || Node.isYieldExpression(node)) {
      const inner = node.getExpression();
      const inputs = inner !== undefined ? [this.liftExpr(inner)] : [];
      const delegates = Node.isYieldExpression(node) && node.getAsteriskToken() !== undefined;
      return this.emit("op", inputs, 1, {
        origin: { kind: node.getKindName() },
        label: delegates ? "YieldExpression*" : node.getKindName(),
      })[0] as ValueId;
    }
    if (Node.isClassExpression(node)) {
      const lifted = this.liftClass(node);
      if (lifted !== undefined) return lifted;
    }
    // `delete o.p` and `delete o[k]`: a heap operation on the object; its value is delete's result.
    if (Node.isDeleteExpression(node)) {
      // `delete (o.p)` is `delete o.p`.
      let target: Node = node.getExpression();
      while (Node.isParenthesizedExpression(target)) target = target.getExpression();
      // What is not a reference is evaluated, and deleting it is true (`delete f()`, `delete 1`,
      // #1370). A name is a reference: strict code cannot delete it, sloppy code may.
      if (
        !Node.isPropertyAccessExpression(target) &&
        !Node.isElementAccessExpression(target) &&
        !Node.isIdentifier(target) &&
        !Node.isNonNullExpression(target) &&
        (target.compilerNode.flags & ts.NodeFlags.OptionalChain) === 0
      ) {
        const operand = this.liftExpr(target);
        const [yes] = this.emit("literal-source", [], 1, {
          origin: { kind: "TrueKeyword", text: "true" },
          label: "true",
        });
        return this.emit("op", [operand, yes as ValueId], 1, {
          origin: { kind: "Binary", text: "," },
          label: ",",
        })[0] as ValueId;
      }
      if (Node.isPropertyAccessExpression(target) && !target.hasQuestionDotToken())
        return this.emit("op", [this.liftExpr(target.getExpression())], 1, {
          origin: { kind: "DeleteExpression", text: truncate(node.getText()) },
          label: `delete.${target.getName()}`,
        })[0] as ValueId;
      if (Node.isElementAccessExpression(target) && !target.hasQuestionDotToken())
        return this.emit(
          "op",
          [
            this.liftExpr(target.getExpression()),
            this.liftExpr(target.getArgumentExpressionOrThrow()),
          ],
          1,
          {
            origin: { kind: "DeleteExpression", text: truncate(node.getText()) },
            label: "delete[]",
          },
        )[0] as ValueId;
    }
    if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
      const lifted = this.liftClosure(node);
      if (lifted !== undefined) return lifted;
      // A closure it cannot express is a value that carries the free variables it captures.
      return this.emit("op", this.collectReads(node), 1, {
        origin: { kind: "Closure" },
        label: this.opaqueLabel("Closure", node),
      })[0] as ValueId;
    }
    // Fallback: opaque node over every value the expression reads (sound).
    return this.emit("op", this.collectReads(node), 1, {
      origin: { kind: node.getKindName(), text: truncate(node.getText()) },
      label: this.opaqueLabel(node.getKindName(), node),
    })[0] as ValueId;
  }

  /**
   * An object literal: one input per entry, in order, and its keys as structure. A static key is a
   * string, a spread is null, a computed key is 1 (its value is the input before the entry's
   * value), and a method or accessor is an object naming its kind and key, with an opaque value.
   */
  private liftObjectLiteral(node: import("ts-morph").ObjectLiteralExpression): ValueId {
    const entries: unknown[] = [];
    const inputs: ValueId[] = [];
    const keyOf = (name: Node): string | 1 => {
      if (Node.isComputedPropertyName(name)) {
        inputs.push(this.liftExpr(name.getExpression()));
        return 1;
      }
      return literalKeyName(name);
    };
    for (const prop of node.getProperties()) {
      if (Node.isPropertyAssignment(prop)) {
        entries.push(keyOf(prop.getNameNode()));
        inputs.push(this.liftExpr(prop.getInitializerOrThrow()));
      } else if (Node.isShorthandPropertyAssignment(prop)) {
        entries.push(prop.getName());
        inputs.push(this.resolveIdentifier(prop.getName()));
      } else if (Node.isSpreadAssignment(prop)) {
        entries.push(null);
        inputs.push(this.liftExpr(prop.getExpression()));
      } else {
        // A method or an accessor is a closure, its entry `{method|get|set: key}` (#1276); one that
        // is not a closure is opaque, its entry named by its syntax.
        const member = prop as import("ts-morph").MethodDeclaration;
        const key = keyOf(member.getNameNode());
        const lifted =
          Node.isMethodDeclaration(prop) ||
          Node.isGetAccessorDeclaration(prop) ||
          Node.isSetAccessorDeclaration(prop)
            ? this.liftClosure(prop)
            : undefined;
        if (lifted !== undefined) {
          const kind = Node.isMethodDeclaration(prop)
            ? "method"
            : Node.isGetAccessorDeclaration(prop)
              ? "get"
              : "set";
          entries.push({ [kind]: key });
          inputs.push(lifted);
          continue;
        }
        entries.push({ [prop.getKindName()]: key });
        inputs.push(
          this.emit("op", this.collectReads(prop), 1, {
            origin: { kind: "Closure" },
            label: this.opaqueLabel("Closure", prop),
          })[0] as ValueId,
        );
      }
    }
    return this.emit("op", inputs, 1, {
      origin: { kind: "ObjectLiteral" },
      label: `object:${labelJson(entries)}`,
      // A spread entry reads the object it spreads, so the literal is ordered among heap operations.
      ...(entries.includes(null) ? { heap: true } : {}),
    })[0] as ValueId;
  }

  /**
   * The structural label of an opaque node: its kind and a hash of its text. The names it reads from
   * outside are replaced by their order of first use, so renaming an outer name keeps the label; the
   * rest of the text is the structure, since the node has no other.
   */
  private opaqueLabel(
    kind: string,
    node: Node,
    extraLocals: ReadonlySet<string> = new Set(),
  ): string {
    const locals = collectRegionLocals(node);
    for (const name of extraLocals) locals.add(name);
    const start = node.getStart();
    const text = node.getText();
    const order = new Map<string, number>();
    const spans: [number, number, string][] = [];
    for (const id of descendantsOfKind(node, SyntaxKind.Identifier)) {
      if (!isValueRead(id)) continue;
      const name = id.getText();
      if (locals.has(name)) continue;
      if (!order.has(name)) order.set(name, order.size);
      spans.push([id.getStart() - start, id.getEnd() - start, `$${order.get(name)}`]);
    }
    let normalized = "";
    let at = 0;
    for (const [from, to, placeholder] of spans.sort((a, b) => a[0] - b[0])) {
      normalized += text.slice(at, from) + placeholder;
      at = to;
    }
    normalized += text.slice(at);
    return `${kind}#${createHash("sha256").update(normalized).digest("hex").slice(0, 16)}`;
  }

  private liftBinary(node: import("ts-morph").BinaryExpression): ValueId {
    const op = node.getOperatorToken().getKind();
    const left = node.getLeft();
    // `a, b, c, ..`: its left spine walked in a loop, not by recursion, in the order recursion
    // lifts it (#1370: binaryen's Emscripten exports, one comma expression of ~2000 assignments,
    // overflowed the stack).
    if (op === SyntaxKind.CommaToken && isCommaExpression(left)) {
      const spine: import("ts-morph").BinaryExpression[] = [node];
      let inner: Node = left;
      while (isCommaExpression(inner)) {
        spine.push(inner);
        inner = inner.getLeft();
      }
      let value = this.liftExpr(inner);
      for (let i = spine.length - 1; i >= 0; i--) {
        const comma = spine[i] as import("ts-morph").BinaryExpression;
        const r = this.liftExpr(comma.getRight());
        value = this.emit("op", [value, r], 1, {
          origin: { kind: "Binary", text: "," },
          label: ",",
        })[0] as ValueId;
      }
      return value;
    }
    // `(0, () => ..)`: the function (or class), unnamed, as the TypeScript printer writes an anonymous one so
    // that the const it initializes does not name it (#1370). `(0 as any, () => ..)` too, as the strict
    // emit writes it (#2348): an assertion does nothing at run time.
    let zero: Node = left;
    while (
      Node.isParenthesizedExpression(zero) ||
      Node.isAsExpression(zero) ||
      Node.isTypeAssertion(zero) ||
      Node.isNonNullExpression(zero) ||
      Node.isSatisfiesExpression(zero)
    )
      zero = zero.getExpression();
    if (op === SyntaxKind.CommaToken && Node.isNumericLiteral(zero)) {
      let right: Node = node.getRight();
      while (Node.isParenthesizedExpression(right)) right = right.getExpression();
      if (
        Node.isArrowFunction(right) ||
        Node.isFunctionExpression(right) ||
        Node.isClassExpression(right)
      )
        return this.liftExpr(right);
    }
    // `#x in o`: whether o has the private name of the nearest class that declares it (#1330).
    if (op === SyntaxKind.InKeyword && Node.isPrivateIdentifier(left))
      return this.emit("op", [this.liftExpr(node.getRight())], 1, {
        origin: { kind: "Binary", text: truncate(node.getText()) },
        label: `in:${left.getText()}`,
        heap: true,
      })[0] as ValueId;
    if (op === SyntaxKind.EqualsToken) {
      const target = this.plainMember(left) ? this.memberTarget(left) : undefined;
      const value = this.liftExpr(node.getRight());
      this.assignTo(left, value, target);
      return value;
    }
    if (
      op === SyntaxKind.BarBarEqualsToken ||
      op === SyntaxKind.AmpersandAmpersandEqualsToken ||
      op === SyntaxKind.QuestionQuestionEqualsToken
    ) {
      // `a ||= b` is `a || (a = b)`, `a &&= b` is `a && (a = b)`, `a ??= b` is `a ?? (a = b)`: the
      // right side is evaluated, and the target written, only where the old value does not decide
      // (#1370; test262's logical-assignment). Lifted as one compound op they ran on every path: a
      // call on the right ran though the old value was kept, and a getter-only or read-only
      // property was written.
      const oldValue = this.liftExpr(left);
      const target = this.plainMember(left) ? this.targetOfRead(left, oldValue) : undefined;
      const assign = (): ValueId => {
        const rhs = this.liftExpr(node.getRight());
        this.assignTo(left, rhs, target);
        return rhs;
      };
      if (op === SyntaxKind.AmpersandAmpersandEqualsToken)
        return this.liftLazy(oldValue, assign, () => oldValue);
      if (op === SyntaxKind.BarBarEqualsToken)
        return this.liftLazy(oldValue, () => oldValue, assign);
      const [nullValue] = this.emit("literal-source", [], 1, {
        origin: { kind: "NullKeyword", text: "null" },
        label: "null",
      });
      const [isNullish] = this.emit("op", [oldValue, nullValue as ValueId], 1, {
        origin: { kind: "Binary", text: "==" },
        label: "==",
      });
      return this.liftLazy(isNullish as ValueId, assign, () => oldValue);
    }
    if (COMPOUND_ASSIGN.has(op)) {
      // `x += e` reads the old value and the rhs, then rebinds.
      const oldValue = this.liftExpr(left);
      const target = this.plainMember(left) ? this.targetOfRead(left, oldValue) : undefined;
      const rhs = this.liftExpr(node.getRight());
      const [out] = this.emit("op", [oldValue, rhs], 1, {
        origin: { kind: node.getKindName() },
        label: node.getOperatorToken().getText(),
      });
      this.assignTo(left, out as ValueId, target);
      return out as ValueId;
    }
    const l = this.liftExpr(left);
    // A short-circuit operator evaluates its right side only on some paths: unless that side only
    // produces a value, it is a branch, as the equivalent if is (#1276).
    const right = node.getRight();
    if (
      (op === SyntaxKind.AmpersandAmpersandToken ||
        op === SyntaxKind.BarBarToken ||
        op === SyntaxKind.QuestionQuestionToken) &&
      !this.inert(right)
    ) {
      if (op === SyntaxKind.AmpersandAmpersandToken)
        return this.liftLazy(
          l,
          () => this.liftExpr(right),
          () => l,
        );
      if (op === SyntaxKind.BarBarToken)
        return this.liftLazy(
          l,
          () => l,
          () => this.liftExpr(right),
        );
      const [nullValue] = this.emit("literal-source", [], 1, {
        origin: { kind: "NullKeyword", text: "null" },
        label: "null",
      });
      const [isNullish] = this.emit("op", [l, nullValue as ValueId], 1, {
        origin: { kind: "Binary", text: "==" },
        label: "==",
      });
      return this.liftLazy(
        isNullish as ValueId,
        () => this.liftExpr(right),
        () => l,
      );
    }
    const r = this.liftExpr(right);
    return this.emit("op", [l, r], 1, {
      origin: { kind: "Binary", text: node.getOperatorToken().getText() },
      label: node.getOperatorToken().getText(),
    })[0] as ValueId;
  }

  /**
   * A value chosen by a condition whose arms run only when chosen: a branch whose sides compute the
   * arms, joined into one value. Names an arm assigns join as an if's do.
   */
  /**
   * The inputs for a list of elements or arguments. A spread's operand is lifted in its place, and its
   * iteration (`...`) just before the list's consumer (#1285): a lowering writes `[a, ...xs, b]`, the
   * iteration inside the list, so that is the order it keeps.
   */
  private liftElements(elements: readonly Node[]): ValueId[] {
    const inputs: (ValueId | undefined)[] = [];
    const spreads: { at: number; operand: ValueId }[] = [];
    for (const el of elements) {
      if (Node.isSpreadElement(el)) {
        spreads.push({ at: inputs.length, operand: this.liftExpr(el.getExpression()) });
        inputs.push(undefined);
      } else inputs.push(this.liftExpr(el));
    }
    for (const { at, operand } of spreads) {
      inputs[at] = this.emit("op", [operand], 1, {
        origin: { kind: "SpreadElement" },
        label: "...",
      })[0] as ValueId;
    }
    return inputs as ValueId[];
  }

  private liftLazy(cond: ValueId, whenTrue: () => ValueId, whenFalse: () => ValueId): ValueId {
    const before = new Map(this.env);
    const id = `b${this.branchCount++}`;
    const within = this.regionStack.length > 0 ? this.regionStack.join("/") : undefined;
    this.branches.push({ id, cond, ...(within !== undefined ? { within } : {}) });
    let thenValue = cond;
    let elseValue = cond;
    const thenEnv = this.inRegion(`${id}.t`, () =>
      this.branch(before, () => {
        thenValue = whenTrue();
      }),
    );
    const elseEnv = this.inRegion(`${id}.e`, () =>
      this.branch(before, () => {
        elseValue = whenFalse();
      }),
    );
    for (const [name, beforeValue] of before) {
      const t = thenEnv.get(name) ?? beforeValue;
      const e = elseEnv.get(name) ?? beforeValue;
      if (t !== e || t !== beforeValue) {
        const [joined] = this.emit("sel", [cond, t, e], 1, {
          origin: { kind: "IfJoin", text: name },
        });
        this.env.set(name, joined as ValueId);
      }
    }
    return this.emit("sel", [cond, thenValue, elseValue], 1, {
      origin: { kind: "Conditional" },
    })[0] as ValueId;
  }

  /**
   * A member target's object, and its key for `o[k]`, lifted once and before the value written
   * (#1292): JavaScript evaluates `o` and `k` in `o[k] = v` before `v`, and in `o[k] += v` reads
   * `o[k]` with them, so a `v` that changes `k` (a cell a call rebinds) does not move the write.
   * Undefined for any other target.
   */
  private memberTarget(lhs: Node): ValueId[] | undefined {
    if (Node.isParenthesizedExpression(lhs)) return this.memberTarget(lhs.getExpression());
    if (Node.isPropertyAccessExpression(lhs)) return [this.liftExpr(lhs.getExpression())];
    if (Node.isElementAccessExpression(lhs))
      return [
        this.liftExpr(lhs.getExpression()),
        this.liftExpr(lhs.getArgumentExpressionOrThrow()),
      ];
    return undefined;
  }

  /**
   * A member target `memberTarget` takes: `o.a` or `o[k]` on an object, not through `super`, and
   * not a private name (`this.#x`), whose reads and writes are their own.
   */
  private plainMember(lhs: Node): boolean {
    const n = Node.isParenthesizedExpression(lhs) ? lhs.getExpression() : lhs;
    if (!(Node.isPropertyAccessExpression(n) || Node.isElementAccessExpression(n))) return false;
    if (Node.isSuperExpression(n.getExpression())) return false;
    return !(Node.isPropertyAccessExpression(n) && Node.isPrivateIdentifier(n.getNameNode()));
  }

  /**
   * The object and key a member read just made took (`o` and `k` of `o[k]`), when the read is the
   * plain one, so a write of the member uses them rather than lifting them again. Undefined when the
   * read was another form (a platform member, a binding's), which the write lifts as before.
   */
  private targetOfRead(lhs: Node, read: ValueId): ValueId[] | undefined {
    const n = Node.isParenthesizedExpression(lhs) ? lhs.getExpression() : lhs;
    const made = this.producer(read);
    const node = made?.outputs[0] === read ? made : undefined;
    if (node === undefined || node.kind !== "op") return undefined;
    // A heap operation's last input is the token it is ordered after, which `emit` adds.
    const given = node.order === 1 ? node.inputs.slice(0, -1) : [...node.inputs];
    if (Node.isPropertyAccessExpression(n))
      return node.label === `.${n.getName()}` && given.length === 1 ? given : undefined;
    return node.label === "ElementAccess" && given.length === 2 ? given : undefined;
  }

  /** Reassign an lvalue. Identifier -> rebind; member/element -> mutate base object. */
  private assignTo(lhs: Node, value: ValueId, target?: readonly ValueId[]): void {
    if (Node.isIdentifier(lhs) && this.isBinding(lhs.getText())) {
      this.writeBinding(lhs.getText(), value);
      return;
    }
    if (Node.isIdentifier(lhs)) {
      if (this.cells.has(lhs.getText()) && this.env.has(lhs.getText()))
        this.writeCell(lhs.getText(), value);
      else {
        // The value a variable or parameter is reassigned takes its name (`options = {...}`;
        // #2348 12-24 19:10), as a declared one does: a reader annotation, outside identity.
        this.nameValue(value, lhs.getText());
        this.env.set(lhs.getText(), value);
      }
      return;
    }
    if (Node.isPropertyAccessExpression(lhs) || Node.isElementAccessExpression(lhs)) {
      const base = lhs.getExpression();
      // For `arr[i] = v`, the index chooses which slot is written, so it
      // influences the mutated object; include it as an input.
      const inputs = [...(target ?? this.memberTarget(lhs) ?? [])];
      inputs.push(value);
      const label = Node.isPropertyAccessExpression(lhs) ? `.${lhs.getName()}=` : "[]=";
      const [mutated] = this.emit("op", inputs, 1, { origin: { kind: "Write" }, label });
      // A member store rebinds no name (format version 8, #2348): what reads the object after it
      // reads the same value, ordered after the store by the heap token, whichever name the store
      // was written through. Influence carries the store's output to the result (influence.ts).
      return;
    }
    // A destructuring assignment reads each member as a declaration's pattern does (#1276).
    if (Node.isObjectLiteralExpression(lhs) || Node.isArrayLiteralExpression(lhs)) {
      this.assignPattern(lhs, value);
      return;
    }
    if (Node.isParenthesizedExpression(lhs)) {
      this.assignTo(lhs.getExpression(), value, target);
      return;
    }
    // Another lvalue: conservatively rebind every bound name inside.
    for (const name of patternNames(lhs)) {
      if (this.isBinding(name)) this.writeBinding(name, value);
      else if (this.cells.has(name) && this.env.has(name)) this.writeCell(name, value);
      else if (this.env.has(name)) this.env.set(name, value);
    }
  }

  /**
   * `{ a, b: [c], d = e, ...rest } = v` and `[a, , b = e, ...rest] = v`: each target is assigned the
   * member it names, read as bindPattern reads a declaration's, its default applied when undefined.
   */
  private assignPattern(
    lhs: import("ts-morph").ObjectLiteralExpression | import("ts-morph").ArrayLiteralExpression,
    value: ValueId,
  ): void {
    const read = (label: string, inputs: ValueId[], text: string): ValueId =>
      this.emit("op", inputs, 1, {
        origin: { kind: "Destructure", text: truncate(text) },
        label,
      })[0] as ValueId;
    const literal = (text: string): ValueId =>
      this.emit("literal-source", [], 1, {
        origin: { kind: "Literal", text },
        label: normalizeLiteral(text),
      })[0] as ValueId;
    // A target with `= default` is the target, its member defaulted.
    const assign = (target: Node, member: ValueId): void => {
      if (
        Node.isBinaryExpression(target) &&
        target.getOperatorToken().getKind() === SyntaxKind.EqualsToken
      ) {
        this.assignTo(target.getLeft(), this.withDefault(member, target.getRight()));
        return;
      }
      this.assignTo(target, member);
    };
    if (Node.isObjectLiteralExpression(lhs)) {
      const taken: string[] = [];
      // A computed key's value is taken too: an input of the rest after the object (#1370).
      const takenKeys: ValueId[] = [];
      for (const prop of lhs.getProperties()) {
        if (Node.isSpreadAssignment(prop)) {
          assign(
            prop.getExpression(),
            read(`ObjectRest:${JSON.stringify(taken)}`, [value, ...takenKeys], prop.getText()),
          );
          continue;
        }
        if (Node.isShorthandPropertyAssignment(prop)) {
          const name = prop.getName();
          taken.push(name);
          const member = read(`.${name}`, [value], prop.getText());
          const init = prop.getObjectAssignmentInitializer();
          this.assignTo(
            prop.getNameNode(),
            init !== undefined ? this.withDefault(member, init) : member,
          );
          continue;
        }
        if (!Node.isPropertyAssignment(prop))
          throw new Error("a destructuring target with a method");
        const key = prop.getNameNode();
        let member: ValueId;
        if (Node.isComputedPropertyName(key)) {
          const k = this.liftExpr(key.getExpression());
          takenKeys.push(k);
          member = read("ElementAccess", [value, k], prop.getText());
        } else {
          const name = literalKeyName(key);
          taken.push(name);
          member = /^[A-Za-z_$][\w$]*$/.test(name)
            ? read(`.${name}`, [value], prop.getText())
            : read("ElementAccess", [value, literal(JSON.stringify(name))], prop.getText());
        }
        assign(prop.getInitializerOrThrow(), member);
      }
      return;
    }
    // An array pattern steps the iterator, as a declaration's does (bindPattern).
    const it = this.openIterator(lhs, value);
    for (const el of lhs.getElements()) {
      if (Node.isOmittedExpression(el)) {
        it.step();
        continue;
      }
      if (Node.isSpreadElement(el)) {
        assign(el.getExpression(), it.rest());
        continue;
      }
      assign(el, it.step());
    }
    it.close();
  }

  private iteratorCount = 0;
  /** A loop invariant's source, to the value outside the loop it stands for. */
  private readonly invariantOuter = new Map<ValueId, ValueId>();
  /** Captured names whose outer value is certainly a primitive, and their sources inside. */
  private readonly primitiveCaptures = new Set<string>();
  private readonly knownPrimitive = new Set<ValueId>();

  /** Synthesized statements, lifted in the current scope: their `__yk<n>_` names are private to them. */
  private liftSynthetic(near: Node, source: string): void {
    this.liftStatements(syntheticFile(near, "iterate", source).getStatements());
  }

  /**
   * ECMAScript's iterator protocol over a value, as the operations it is made of: GetIterator
   * (`v[Symbol.iterator]()`, its `next` read once), IteratorStepValue (a call of `next`, its result
   * checked to be an object, `done` then `value` read; a step that throws leaves the iterator done),
   * and IteratorClose (`return`, called if the iterator is not done, its result checked). Written as
   * source and lifted in place, so every lowering gets the protocol from operations it has.
   */
  private openIterator(
    near: Node,
    value: ValueId,
  ): { step: () => ValueId; rest: () => ValueId; close: () => void } {
    // The protocol reads %Symbol.iterator% through the global `Symbol`. A program's own `Symbol`
    // would be read instead, so under one the pattern is refused rather than lifted wrong.
    if (
      this.env.has("Symbol") ||
      this.bindings.has("Symbol") ||
      this.cells.has("Symbol") ||
      this.imports.has("Symbol")
    )
      throw new Error("array destructuring where Symbol is a binding of the program's own");
    const p = `${ITERATOR_PREFIX}${this.iteratorCount++}_`;
    // A result that is no object is a TypeError, thrown by calling what is not a function, so the
    // protocol reads no global but Symbol.
    const isObject = (x: string): string =>
      `if ((typeof ${x} !== "object" || ${x} === null) && typeof ${x} !== "function") (0)();`;
    this.env.set(`${p}src`, value);
    this.liftSynthetic(
      near,
      `const ${p}it = ${p}src[Symbol.iterator](); const ${p}next = ${p}it.next; let ${p}done = false;`,
    );
    const take = (name: string): ValueId => {
      const v = this.env.get(name) as ValueId;
      for (const k of [...this.env.keys()]) if (k === name || k === `${p}s`) this.env.delete(k);
      return v;
    };
    return {
      step: () => {
        this.liftSynthetic(
          near,
          `let ${p}v; if (!${p}done) { ${p}done = true; const ${p}s = ${p}next.call(${p}it); ${isObject(`${p}s`)} if (!${p}s.done) { ${p}v = ${p}s.value; ${p}done = false; } }`,
        );
        return take(`${p}v`);
      },
      rest: () => {
        this.liftSynthetic(
          near,
          `const ${p}r = []; while (!${p}done) { ${p}done = true; const ${p}s = ${p}next.call(${p}it); ${isObject(`${p}s`)} if (!${p}s.done) { ${p}r.push(${p}s.value); ${p}done = false; } }`,
        );
        return take(`${p}r`);
      },
      close: () => {
        this.liftSynthetic(
          near,
          `if (!${p}done) { const ${p}ret = ${p}it.return; if (${p}ret !== undefined && ${p}ret !== null) { const ${p}rr = ${p}ret.call(${p}it); ${isObject(`${p}rr`)} } }`,
        );
        for (const k of [...this.env.keys()]) if (k.startsWith(p)) this.env.delete(k);
      },
    };
  }

  /** Resolve an identifier read to a value: bound name, import, ambient, or free. */
  private resolveIdentifier(name: string): ValueId {
    if (this.isBinding(name))
      return this.emit("op", [this.throughLoop(this.resolveName(name))], 1, {
        origin: { kind: "Identifier", text: truncate(name) },
        label: "binding",
        heap: true,
      })[0] as ValueId;
    const bound = this.throughLoop(this.resolveName(name));
    if (!this.cells.has(name) || !this.env.has(name)) return bound;
    return this.emit("op", [bound], 1, {
      origin: { kind: "PropertyAccess", text: truncate(name) },
      label: ".value",
    })[0] as ValueId;
  }

  /**
   * The operation a call is, when it calls a member of the platform's `Math` that is an operation
   * reference with as many plain arguments as it takes (`Math.sin(x)`); undefined otherwise.
   */
  private operationCall(call: CallExpression): string | undefined {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || this.optional(callee)) return undefined;
    const object = callee.getExpression();
    if (!Node.isIdentifier(object) || object.getText() !== "Math") return undefined;
    const args = call.getArguments();
    if (args.some((a) => Node.isSpreadElement(a))) return undefined;
    if (mathOperation(callee.getName(), args.length) === undefined) return undefined;
    return this.isPlatformName("Math") ? `Math.${callee.getName()}` : undefined;
  }

  /**
   * A regex literal (#2367): each evaluation makes a new object, with its own `lastIndex`, so it is
   * not one value shared by every place that writes it. It is `new RegExp(pattern, flags)` of the
   * intrinsic RegExp, made where the source evaluates it: `var p = /a/g; while (p.exec(s)) …` makes
   * one before the loop, and two literals are two objects. The pattern is the source as written
   * (its `.source`), the flags in one order (#1303). Where the program binds its own `RegExp`
   * (Node's library destructures it from its primordials), the literal is still the intrinsic's: it
   * reads the platform's RegExp, not the binding (#2398).
   */
  private liftRegexLiteral(text: string): ValueId {
    const end = text.lastIndexOf("/");
    const pattern = text.slice(1, end);
    const flags = [...text.slice(end + 1)].sort().join("");
    const string = (value: string): ValueId =>
      this.emit("literal-source", [], 1, {
        origin: { kind: "StringLiteral", text: truncate(JSON.stringify(value)) },
        label: JSON.stringify(value),
      })[0] as ValueId;
    const inputs = [
      this.isPlatformName("RegExp") ? this.resolveIdentifier("RegExp") : this.intrinsic("RegExp"),
      string(pattern),
      ...(flags.length > 0 ? [string(flags)] : []),
    ];
    return this.emit("op", inputs, 1, {
      origin: { kind: "NewExpression", text: truncate(text) },
    })[0] as ValueId;
  }

  /**
   * The platform's own value of a name the program also binds: the diamond the name would read
   * where nothing bound it, made at the top level, one per graph, whatever the binding is.
   */
  private intrinsic(name: string): ValueId {
    const known = this.intrinsics.get(name);
    if (known !== undefined) return known;
    const savedRegion = this.regionStack.splice(0);
    let value: ValueId;
    try {
      [value] = this.emit("diamond-source", [], 1, {
        diamond: { reason: "platform-primitive", symbol: name },
        origin: { kind: "DiamondSource", text: name },
      }) as [ValueId];
    } finally {
      this.regionStack.push(...savedRegion);
    }
    this.intrinsics.set(name, value);
    return value;
  }

  /** Whether a name, read here, is the platform's: nothing in or around the atom binds it. */
  private isPlatformName(name: string): boolean {
    return (
      !this.env.has(name) &&
      !this.imports.has(name) &&
      !this.bindings.has(name) &&
      !this.cells.has(name) &&
      name !== this.functionSelf &&
      name !== this.classSelf &&
      (this.ambient.has(name) || RUNTIME_PRIMITIVES.has(name))
    );
  }

  /**
   * Whether a link of a chain is written optional (`?.`) and is still one: a link whose chain has
   * already been tested by `liftOptionalChain` reads plainly.
   */
  private optional(n: Node): boolean {
    return (
      (Node.isPropertyAccessExpression(n) ||
        Node.isElementAccessExpression(n) ||
        Node.isCallExpression(n)) &&
      n.hasQuestionDotToken() &&
      !this.plainLinks.has(n.compilerNode)
    );
  }

  /**
   * For the outermost expression of an optional chain, its optional link nearest the base, when that
   * link is not the expression itself (`a?.b.c`, `a?.m(1)`, `a?.b?.c`), or is it with a key or
   * arguments that do something (`a?.[++x]`); undefined otherwise. A chain of one optional link
   * (`a?.b`, `a?.[k]`, `f?.()`) is an operation of its own.
   */
  private innermostOptionalLink(node: Node): Node | undefined {
    const inChain = (n: Node): n is Node & { getExpression(): Node } =>
      (Node.isPropertyAccessExpression(n) ||
        Node.isElementAccessExpression(n) ||
        Node.isCallExpression(n) ||
        Node.isNonNullExpression(n)) &&
      (n.compilerNode.flags & ts.NodeFlags.OptionalChain) !== 0;
    if (!inChain(node)) return undefined;
    const parent = node.getParent();
    if (parent !== undefined && inChain(parent) && parent.getExpression() === node)
      return undefined;
    let innermost: Node | undefined;
    for (let at: Node = node; inChain(at); at = at.getExpression())
      if (this.optional(at)) innermost = at;
    // A lone optional link is an operation of its own only when its key or arguments may run on
    // every path: `a?.[++x]` and `f?.(g())` evaluate them only when the base is not nullish (#1370).
    const lazyParts = Node.isElementAccessExpression(node)
      ? [node.getArgumentExpressionOrThrow()]
      : Node.isCallExpression(node)
        ? node.getArguments()
        : [];
    if (innermost === node && lazyParts.every((p) => isInert(p))) return undefined;
    return innermost;
  }

  /**
   * An optional chain, as ECMAScript evaluates it (#1360): the base of its first optional link, then
   * a branch. When the base is null or undefined the chain is undefined and nothing after the base
   * runs; otherwise the rest of the chain reads the base plainly.
   */
  private liftOptionalChain(node: Node, link: Node): ValueId {
    const baseNode = (link as Node & { getExpression(): Node }).getExpression();
    let member: Node = baseNode;
    while (Node.isParenthesizedExpression(member)) member = member.getExpression();
    // `o.m?.(..).rest` (#1370): the method is read once, from the object, and called with it as
    // the receiver, `m.call(o, ..)`, where the base is not nullish: the call's value is the base of
    // the rest of the chain. Reading the base plainly lost the receiver, and read `o.m` again.
    if (
      Node.isCallExpression(link) &&
      (Node.isPropertyAccessExpression(member) || Node.isElementAccessExpression(member)) &&
      !Node.isSuperExpression(member.getExpression()) &&
      ((member.compilerNode.flags & ts.NodeFlags.OptionalChain) === 0 ||
        // `(o?.m)?.(..)`: a chain of its own, of one link.
        (member.hasQuestionDotToken() &&
          (member.getExpression().compilerNode.flags & ts.NodeFlags.OptionalChain) === 0))
    )
      return this.liftOptionalMethodCall(node, link, member);
    const base = this.liftExpr(baseNode);
    const [nullValue] = this.emit("literal-source", [], 1, {
      origin: { kind: "NullKeyword", text: "null" },
      label: "null",
    });
    const [isNullish] = this.emit("op", [base, nullValue as ValueId], 1, {
      origin: { kind: "Binary", text: "==" },
      label: "==",
    });
    return this.liftLazy(
      isNullish as ValueId,
      () => this.undefinedValue(),
      () => {
        this.plainLinks.add(link.compilerNode);
        this.chainBases.set(baseNode.compilerNode, base);
        try {
          return this.liftExpr(node);
        } finally {
          this.plainLinks.delete(link.compilerNode);
          this.chainBases.delete(baseNode.compilerNode);
        }
      },
    );
  }

  /** `o.m?.(args)` where more of the chain follows it (liftOptionalChain). */
  private liftOptionalMethodCall(node: Node, link: CallExpression, member: Node): ValueId {
    const object = this.liftExpr((member as Node & { getExpression(): Node }).getExpression());
    const read = (): ValueId =>
      Node.isPropertyAccessExpression(member)
        ? (this.emit("op", [object], 1, {
            origin: { kind: "PropertyAccess", text: truncate(member.getText()) },
            label: `.${member.getName()}`,
          })[0] as ValueId)
        : (this.emit(
            "op",
            [
              object,
              this.liftExpr(
                (
                  member as import("ts-morph").ElementAccessExpression
                ).getArgumentExpressionOrThrow(),
              ),
            ],
            1,
            { origin: { kind: "ElementAccess" } },
          )[0] as ValueId);
    const isNull = (v: ValueId): ValueId => {
      const [nullValue] = this.emit("literal-source", [], 1, {
        origin: { kind: "NullKeyword", text: "null" },
        label: "null",
      });
      return this.emit("op", [v, nullValue as ValueId], 1, {
        origin: { kind: "Binary", text: "==" },
        label: "==",
      })[0] as ValueId;
    };
    // `(o?.m)`: undefined where o is nullish.
    const method = (member as import("ts-morph").PropertyAccessExpression).hasQuestionDotToken()
      ? this.liftLazy(isNull(object), () => this.undefinedValue(), read)
      : read();
    return this.liftLazy(
      isNull(method),
      () => this.undefinedValue(),
      () => {
        const args = this.liftElements(link.getArguments() as Node[]);
        const [call] = this.emit("op", [method], 1, {
          origin: { kind: "PropertyAccess", text: "call" },
          label: ".call",
        });
        const [made] = this.emit("op", [call as ValueId, object, ...args], 1, {
          origin: { kind: "CallExpression", text: truncate(link.getText()) },
        });
        if (link === node) return made as ValueId;
        this.plainLinks.add(link.compilerNode);
        this.chainBases.set(link.compilerNode, made as ValueId);
        try {
          return this.liftExpr(node);
        } finally {
          this.plainLinks.delete(link.compilerNode);
          this.chainBases.delete(link.compilerNode);
        }
      },
    );
  }

  /** Whether a call's callee is written as a member access (`o.m`, `o[k]`, `(o.m)`): a method call. */
  private isMemberCallee(callee: Node): boolean {
    let c = callee;
    while (Node.isParenthesizedExpression(c)) c = c.getExpression();
    return Node.isPropertyAccessExpression(c) || Node.isElementAccessExpression(c);
  }

  /** Whether a value is a member read's result (`.m`, `?.m`, `[k]`, `super.m`): a method if called. */
  private isMemberRead(v: ValueId): boolean {
    const n = this.producer(v);
    if (n !== undefined) {
      const label = n.kind === "op" ? (n.label ?? "") : "";
      return (
        ((label.startsWith(".") || label.startsWith("?.")) &&
          label.length > 1 &&
          !label.endsWith("=")) ||
        label.startsWith("super.") ||
        label === "super[]" ||
        label === "ElementAccess" ||
        label === "ElementAccess?."
      );
    }
    return false;
  }

  /** Whether a name is a binding outside the atom that it writes (its value is the binding). */
  private isBinding(name: string): boolean {
    return this.bindings.has(name);
  }

  /** Writes a binding outside the atom: `name = value`, a heap operation. */
  private writeBinding(name: string, value: ValueId): void {
    this.emit("op", [this.throughLoop(this.resolveName(name)), value], 1, {
      origin: { kind: "Write", text: truncate(name) },
      label: "binding=",
      heap: true,
    });
  }

  /**
   * Writes a cell's value. The cell stays the name's value: it is one object, shared with the
   * closures that hold it, and heap order puts every later read after the write.
   */
  private writeCell(name: string, value: ValueId): void {
    const cell = this.throughLoop(this.env.get(name) as ValueId);
    this.emit("op", [cell, value], 1, {
      origin: { kind: "Write", text: truncate(name) },
      label: ".value=",
    });
  }

  private resolveName(name: string): ValueId {
    const bound = this.env.get(name);
    if (bound !== undefined) return bound;
    if (name === this.functionSelf && name !== undefined) {
      // The function itself, one source per graph, at its top level.
      if (this.functionSelfValue === undefined) {
        const saved = this.regionStack.splice(0);
        try {
          [this.functionSelfValue] = this.emit("op", [], 1, {
            origin: { kind: "FunctionSelf", text: truncate(name) },
            label: "function-self",
          }) as [ValueId];
        } finally {
          this.regionStack.push(...saved);
        }
      }
      return this.functionSelfValue;
    }
    if (name === this.classSelf) {
      // The class itself, one source per graph, at its top level.
      if (this.classSelfValue === undefined) {
        const saved = this.regionStack.splice(0);
        try {
          [this.classSelfValue] = this.emit("op", [], 1, {
            origin: { kind: "ClassSelf", text: truncate(name) },
            label: "class-self",
          }) as [ValueId];
        } finally {
          this.regionStack.push(...saved);
        }
      }
      return this.classSelfValue;
    }

    const existingDiamond = this.diamonds.get(name);
    if (existingDiamond !== undefined) return existingDiamond;

    const imported = this.imports.get(name);
    const reason: DiamondReason =
      imported !== undefined
        ? "unlinked-reference"
        : this.ambient.has(name) || RUNTIME_PRIMITIVES.has(name)
          ? "platform-primitive"
          : "free-identifier";
    // A source is one per symbol and is reused wherever the name is read, so it lives at the top
    // level, not in the branch where it was first read.
    const savedRegion = this.regionStack.splice(0);
    let value: ValueId;
    try {
      [value] = this.emit("diamond-source", [], 1, {
        diamond: {
          reason,
          symbol: name,
          ...(imported !== undefined ? { module: imported.module } : {}),
        },
        origin: { kind: "DiamondSource", text: name },
      }) as [ValueId];
    } finally {
      this.regionStack.push(...savedRegion);
    }
    this.diamonds.set(name, value as ValueId);
    return value as ValueId;
  }

  finish(): DucGraph {
    // Renumber by structure, so the graph does not depend on traversal order (P1, #1275).
    const nodes: DucNode[] = this.nodes.map((n) => ({
      id: n.id,
      inputs: n.inputs,
      outputs: n.outputs,
      kind: n.kind,
      ...(n.diamond !== undefined ? { diamond: n.diamond } : {}),
      ...(n.origin !== undefined ? { origin: n.origin } : {}),
      ...(n.label !== undefined ? { label: n.label } : {}),
      ...(n.order !== undefined ? { order: n.order } : {}),
      ...(n.region !== undefined ? { region: n.region } : {}),
      ...(n.loop !== undefined ? { loop: n.loop } : {}),
      ...(n.closure !== undefined ? { closure: n.closure } : {}),
      ...(n.name !== undefined ? { name: n.name } : {}),
      ...(n.namedByKey !== undefined ? { namedByKey: n.namedByKey } : {}),
    }));
    const graph = canonicalizeGraph(nodes, dedupe(this.obs), this.branches);
    return this.mode !== undefined ? { ...graph, mode: this.mode } : graph;
  }
}

// ---------------------------------------------------------------------------
// ts-morph helpers
// ---------------------------------------------------------------------------

/** The names bound inside a closure: its declarations, parameters, inner functions and classes, and its own name. */
/**
 * Whether the name an identifier reads is declared between it and `fn`, `fn` included: by a
 * function's parameters, own name or `var`s, a block's or a case block's declarations, a loop's
 * header or a catch clause. A name declared only in a nested function elsewhere is not.
 */
function declaredWithin(id: Node, fn: Node): boolean {
  const name = id.getText();
  for (let p: Node | undefined = id.getParent(); p !== undefined; p = p.getParent()) {
    if (scopeNames(p).has(name)) return true;
    if (p.compilerNode === fn.compilerNode) return false;
  }
  return false;
}

/**
 * The scope whose binding of `name` a reference at `node` resolves to: the nearest enclosing scope
 * (above `node` itself) that declares it, or undefined for a name no scope here declares.
 */
function bindingScope(node: Node, name: string): object | undefined {
  for (let p: Node | undefined = node.getParent(); p !== undefined; p = p.getParent())
    if (scopeNames(p).has(name)) return p.compilerNode;
  return undefined;
}

/** Whether a scope strictly inside `top` (not `top` itself) declares the name `id` reads. */
function declaredBelow(id: Node, top: Node): boolean {
  const name = id.getText();
  for (let p: Node | undefined = id.getParent(); p !== undefined; p = p.getParent()) {
    if (p.compilerNode === top.compilerNode) return false;
    if (scopeNames(p).has(name)) return true;
  }
  return false;
}

const scopeNamesCache = new WeakMap<object, Set<string>>();
const NO_NAMES: Set<string> = new Set();

/** The names a node declares as a scope (see declaredWithin), memoized. */
function scopeNames(scope: Node): Set<string> {
  const known = scopeNamesCache.get(scope.compilerNode);
  if (known !== undefined) return known;
  const names = new Set<string>();
  const add = (n: Node): void => {
    for (const x of patternNames(n)) names.add(x);
  };
  const statements =
    Node.isBlock(scope) || Node.isSourceFile(scope)
      ? scope.getStatements()
      : Node.isCaseBlock(scope)
        ? scope.getClauses().flatMap((c) => c.getStatements())
        : [];
  for (const st of statements) {
    if (Node.isVariableStatement(st) && st.getDeclarationKind() !== "var")
      for (const d of st.getDeclarations()) add(d.getNameNode());
    if (
      (Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) &&
      st.getName() !== undefined
    )
      names.add(st.getName() as string);
  }
  if (Node.isForStatement(scope) || Node.isForOfStatement(scope) || Node.isForInStatement(scope)) {
    const init = scope.getInitializer();
    if (Node.isVariableDeclarationList(init))
      for (const d of init.getDeclarations()) add(d.getNameNode());
  }
  if (Node.isCatchClause(scope)) {
    const v = scope.getVariableDeclaration();
    if (v !== undefined) add(v.getNameNode());
  }
  // A named class expression's name is bound inside it, as a named function expression's is
  // (#1292): it was checked only among function-like nodes, which a class is not.
  if (Node.isClassExpression(scope)) {
    const own = scope.getName();
    if (own !== undefined) names.add(own);
  }
  if (isFunctionLikeNode(scope)) {
    const f = scope as FunctionLike;
    for (const p of f.getParameters()) add(p.getNameNode());
    if (Node.isFunctionExpression(scope)) {
      const own = scope.getName();
      if (own !== undefined) names.add(own);
    }
  }
  // A `var` anywhere in the function, outside nested functions, is the function's; one outside any
  // function is the module's (#1368: `var _a; (_a = globalThis).x`, a bundler's helper binding,
  // was a write to a name outside the atom).
  if (isFunctionLikeNode(scope) || Node.isSourceFile(scope)) {
    for (const list of descendantsOfKind(scope, SyntaxKind.VariableDeclarationList)) {
      if (list.getDeclarationKind() !== "var" || isInsideNestedFunction(list, scope)) continue;
      for (const d of list.getDeclarations()) add(d.getNameNode());
    }
  }
  const result = names.size > 0 ? names : NO_NAMES;
  scopeNamesCache.set(scope.compilerNode, result);
  return result;
}

function closureLocals(fn: Node): Set<string> {
  // Asked for again by each scope around the closure, and by the closure's own lift: memoized per
  // node (#1361), a copy each time, since a caller deletes from it.
  const cached = closureLocalsCache.get(fn.compilerNode);
  if (cached !== undefined) return new Set(cached);
  const locals = closureLocalsOf(fn);
  closureLocalsCache.set(fn.compilerNode, locals);
  return new Set(locals);
}

function closureLocalsOf(fn: Node): Set<string> {
  const locals = collectRegionLocals(fn);
  for (const decl of [
    ...descendantsOfKind(fn, SyntaxKind.FunctionDeclaration),
    ...descendantsOfKind(fn, SyntaxKind.ClassDeclaration),
    ...descendantsOfKind(fn, SyntaxKind.FunctionExpression),
  ]) {
    const name = decl.getName();
    if (name !== undefined) locals.add(name);
  }
  if (Node.isFunctionExpression(fn)) {
    const name = fn.getName();
    if (name !== undefined) locals.add(name);
  }
  return locals;
}

/**
 * The names a scope declares that a closure inside it rebinds (#1276): they are held in cells. A name
 * bound by a `for` header, or a `var` inside a loop, is left out: JavaScript copies the first from one
 * pass's binding to the next and gives the second one binding for all passes, and a cell made at the
 * declaration is neither. A `for-of` or `for-in` header's `let` is in: its binding is new each pass,
 * and so is its cell, made where the element is bound (#1330).
 */
function cellNames(scope: Node): Set<string> {
  // A try statement's blocks are closures once it is lowered (Lifter.lowerTry): they count as nested.
  // So does a class's static block: a closure run with the class as its receiver (#1368); and a
  // field's initializer, run with the instance when it is made (#1330: `id = ++ID` in minimatch).
  const fieldInit = (d: Node): boolean =>
    Node.isPropertyDeclaration(d) && d.getInitializer() !== undefined;
  // Found on the compiler's nodes, wrapping only those (#1361): a scope's descendants, each wrapped,
  // were most of a large statement's lift (the TypeScript compiler's bundle, 9 MB).
  const sf = scope.getSourceFile();
  const nested: Node[] = [];
  const declarations: VariableDeclaration[] = [];
  forEachCompilerDescendant(scope.compilerNode, (d) => {
    if (d.kind === SyntaxKind.VariableDeclaration)
      declarations.push(wrappedNode(sf, d) as VariableDeclaration);
    if (
      ts.isFunctionDeclaration(d) ||
      ts.isFunctionExpression(d) ||
      ts.isArrowFunction(d) ||
      ts.isMethodDeclaration(d) ||
      ts.isConstructorDeclaration(d) ||
      ts.isGetAccessorDeclaration(d) ||
      ts.isSetAccessorDeclaration(d) ||
      ts.isClassStaticBlockDeclaration(d) ||
      (ts.isPropertyDeclaration(d) && d.initializer !== undefined) ||
      (ts.isBlock(d) && ts.isTryStatement(d.parent)) ||
      ts.isCatchClause(d)
    )
      nested.push(wrappedNode(sf, d));
  });
  if (nested.length === 0) return new Set();
  // The ancestor tests read the compiler's parents: wrapping each ancestor of each declaration and
  // assignment was a third of this function on a large closure (validator's `csCzCheck`).
  const insideNested = (n: Node): boolean => {
    for (let a = n.compilerNode.parent; a !== undefined; a = a.parent) {
      if (a === scope.compilerNode) return false;
      if (
        FUNCTION_LIKE_KINDS.has(a.kind) ||
        a.kind === SyntaxKind.ClassStaticBlockDeclaration ||
        (ts.isPropertyDeclaration(a) && a.initializer !== undefined)
      )
        return true;
    }
    return false;
  };
  const inLoop = (n: Node): boolean => {
    for (let a = n.compilerNode.parent; a !== undefined; a = a.parent) {
      if (a === scope.compilerNode) return false;
      if (LOOP_KINDS.has(a.kind)) return true;
    }
    return false;
  };
  const declared = new Set<string>();
  if (isFunctionLikeNode(scope))
    for (const p of (scope as FunctionLike).getParameters())
      for (const name of patternNames(p.getNameNode())) declared.add(name);
  // A function declaration's binding is a binding like a var's: a closure that rebinds it (Babel's
  // `_typeof`, which replaces itself on its first call, #1832) shares it through a cell.
  for (const d of nested)
    if (Node.isFunctionDeclaration(d) && d.getName() !== undefined && !insideNested(d))
      declared.add(d.getName() as string);
  for (const decl of declarations) {
    if (insideNested(decl)) continue;
    const list = decl.getParent();
    const header = list?.getParent();
    // A for-of or for-in header's let is bound anew each pass, where bindPattern makes its cell
    // (#1330); a for header's is copied from pass to pass (perPassForBinding). A var header's is one
    // for all passes, the function's like any var (#1370). One in a loop has its cell made where
    // the function starts (Lifter.hoistVars), so the cell is the same one each pass.
    if (header !== undefined && Node.isForStatement(header)) {
      if (!Node.isVariableDeclarationList(list) || list.getDeclarationKind() !== "var") continue;
      for (const name of patternNames(decl.getNameNode())) declared.add(name);
      continue;
    }
    if (
      header !== undefined &&
      (Node.isForOfStatement(header) || Node.isForInStatement(header)) &&
      Node.isVariableDeclarationList(list) &&
      list.getDeclarationKind() === "var"
    )
      continue;
    for (const name of patternNames(decl.getNameNode())) declared.add(name);
  }
  const out = new Set<string>();
  for (const fn of nested) {
    const locals = closureLocals(fn);
    if (!isFunctionLikeNode(fn) && !Node.isClassStaticBlockDeclaration(fn) && !fieldInit(fn)) {
      // A var in a try statement's block is the function's: the block's closure assigns it.
      for (const list of descendantsOfKind(fn, SyntaxKind.VariableDeclarationList)) {
        if (list.getDeclarationKind() !== "var" || isInsideNestedFunction(list, fn)) continue;
        for (const d of list.getDeclarations()) {
          for (const name of patternNames(d.getNameNode())) {
            locals.delete(name);
            if (declared.has(name)) out.add(name);
          }
        }
      }
    }
    for (const t of assignmentTargets(fn)) {
      for (const id of targetNames(t)) {
        const name = id.getText();
        if (declared.has(name) && !declaredWithin(id, fn)) out.add(name);
      }
    }
  }
  // A name a closure reads and the scope reassigns after the closure may exist is shared too: the
  // closure sees its value when it runs. A reassignment certainly done before the closure is made (in
  // the scope itself, earlier, with the closure in no loop and not hoisted) is the value it captures.
  const scopeAssignments = [
    ...assignmentTargets(scope).filter((t) => !insideNested(t)),
    // A var's initializer in a loop assigns it each pass (#1370): a closure made in an earlier pass
    // sees the later value.
    ...declarations
      .filter((d) => {
        const list = d.getParent();
        return (
          !insideNested(d) &&
          d.getInitializer() !== undefined &&
          Node.isVariableDeclarationList(list) &&
          list.getDeclarationKind() === "var" &&
          inLoop(d)
        );
      })
      .map((d) => d.getNameNode()),
  ];
  for (const fn of nested) {
    if (!isFunctionLikeNode(fn)) continue;
    const locals = closureLocals(fn);
    // Only a name the scope declares is asked about below: others are not tested (the tests are
    // most of this function on a large closure).
    const reads = new Set(
      identifiersIn(fn)
        .filter((id) => declared.has(id.getText()) && isValueRead(id) && !declaredWithin(id, fn))
        .map((id) => id.getText()),
    );
    for (const t of scopeAssignments) {
      const before =
        !Node.isFunctionDeclaration(fn) &&
        t.getEnd() <= fn.getStart() &&
        !inLoop(fn) &&
        !insideNested(fn.getParent() ?? fn);
      if (before) continue;
      for (const id of targetNames(t)) {
        const name = id.getText();
        if (declared.has(name) && reads.has(name)) out.add(name);
      }
    }
  }
  return out;
}

/** The names an assignment target rebinds: itself, or those inside a destructuring; none for a member. */
function targetNames(t: Node): Node[] {
  if (Node.isIdentifier(t)) return [t];
  if (Node.isPropertyAccessExpression(t) || Node.isElementAccessExpression(t)) return [];
  return descendantsOfKind(t, SyntaxKind.Identifier);
}

/** The targets of assignments, compound assignments and ++/-- in a subtree. */
function assignmentTargets(node: Node): Node[] {
  // The whole file is asked for once per closure: memoized per node.
  const cached = assignmentTargetsCache.get(node.compilerNode);
  if (cached !== undefined) return cached;
  const targets = assignmentTargetsOf(node);
  assignmentTargetsCache.set(node.compilerNode, targets);
  return targets;
}

/**
 * The names an atom assigns that it declares nowhere (#1276): bindings outside it. A name declared
 * anywhere in the atom is not one, though a shadowed declaration may be another binding.
 */
function writtenFreeNames(file: Node): string[] {
  // A name is free where it is written when no scope around the write, up to `file`, declares it: a
  // function or class expression's own name, or a parameter, binds only inside it (#1330).
  const written: string[] = [];
  for (const t of assignmentTargets(file)) {
    const names = assignedNames(t);
    const ids = Node.isIdentifier(t)
      ? [t]
      : descendantsOfKind(t, SyntaxKind.Identifier).filter(
          (id) => names.includes(id.getText()) && !isPropertyKey(id),
        );
    for (const id of ids) {
      const name = id.getText();
      if (!declaredWithin(id, file) && !written.includes(name)) written.push(name);
    }
  }
  return written;
}

/**
 * The free names a statement only reads, `name;` or `void name;` (test262's probes; `try { g; } catch {}`): the read is
 * all the statement does, and it may throw (the name may be unresolvable, or uninitialized), so it is
 * a read of a binding outside the atom, in its place and in order, not a value read on entry.
 */
function bareReadFreeNames(file: Node): string[] {
  const read: string[] = [];
  forEachCompilerDescendant(file.compilerNode, (d) => {
    if (d.kind !== SyntaxKind.ExpressionStatement) return;
    let e = (d as ts.ExpressionStatement).expression;
    // `name;` and `(name);`: the statement is the read. (`void name;` is the value read on entry, as
    // the TypeScript form writes a free name nothing uses: see liftStatement.)
    while (e.kind === SyntaxKind.ParenthesizedExpression)
      e = (e as ts.ParenthesizedExpression).expression;
    if (e.kind !== SyntaxKind.Identifier) return;
    const id = wrappedNode(file.getSourceFile(), e);
    const name = id.getText();
    if (name !== "undefined" && !declaredWithin(id, file) && !read.includes(name)) read.push(name);
  });
  return read;
}

/** Whether an identifier is the key of a property assignment (`k` in `{ k: v }`), not a name. */
function isPropertyKey(id: Node): boolean {
  const p = id.getParent();
  return Node.isPropertyAssignment(p) && p.getNameNode() === id;
}

/** The names an assignment target rebinds: a name, or the names in a destructuring pattern. */
function assignedNames(t: Node): string[] {
  if (Node.isIdentifier(t)) return [t.getText()];
  if (Node.isParenthesizedExpression(t)) return assignedNames(t.getExpression());
  if (Node.isBinaryExpression(t) && t.getOperatorToken().getKind() === SyntaxKind.EqualsToken)
    return assignedNames(t.getLeft());
  if (Node.isArrayLiteralExpression(t))
    return t
      .getElements()
      .flatMap((e) => assignedNames(Node.isSpreadElement(e) ? e.getExpression() : e));
  if (Node.isObjectLiteralExpression(t))
    return t
      .getProperties()
      .flatMap((p) =>
        Node.isShorthandPropertyAssignment(p)
          ? [p.getName()]
          : Node.isPropertyAssignment(p)
            ? assignedNames(p.getInitializerOrThrow())
            : Node.isSpreadAssignment(p)
              ? assignedNames(p.getExpression())
              : [],
      );
  return [];
}

function assignmentTargetsOf(node: Node): Node[] {
  const targets: Node[] = [];
  for (const bin of descendantsOfKind(node, SyntaxKind.BinaryExpression)) {
    const op = bin.getOperatorToken().getKind();
    if (op === SyntaxKind.EqualsToken || COMPOUND_ASSIGN.has(op)) targets.push(bin.getLeft());
  }
  for (const un of [
    ...descendantsOfKind(node, SyntaxKind.PostfixUnaryExpression),
    ...descendantsOfKind(node, SyntaxKind.PrefixUnaryExpression),
  ]) {
    const op = un.getOperatorToken();
    if (op === SyntaxKind.PlusPlusToken || op === SyntaxKind.MinusMinusToken)
      targets.push(un.getOperand());
  }
  return targets;
}

type FunctionLike =
  | import("ts-morph").FunctionDeclaration
  | import("ts-morph").ArrowFunction
  | import("ts-morph").FunctionExpression
  | import("ts-morph").MethodDeclaration
  | import("ts-morph").ConstructorDeclaration
  | import("ts-morph").GetAccessorDeclaration
  | import("ts-morph").SetAccessorDeclaration;

const COMPOUND_ASSIGN = new Set<SyntaxKind>([
  SyntaxKind.PlusEqualsToken,
  SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken,
  SyntaxKind.AmpersandEqualsToken,
  SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken,
  SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

/**
 * The property key a literal member name is: a string's value, a number's canonical string (`0x10`
 * is "16"), a bigint's decimal digits (`1n` is "1", #1370), an identifier's text.
 */
function literalKeyName(name: Node): string {
  if (Node.isStringLiteral(name) || Node.isNoSubstitutionTemplateLiteral(name))
    return name.getLiteralValue();
  if (Node.isNumericLiteral(name)) return String(name.getLiteralValue());
  if (Node.isBigIntLiteral(name)) return BigInt(name.getText().slice(0, -1)).toString();
  return name.getText();
}

function isLiteralExpression(node: Node): boolean {
  return (
    Node.isNumericLiteral(node) ||
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    Node.isBigIntLiteral(node) ||
    Node.isRegularExpressionLiteral(node) ||
    node.getKind() === SyntaxKind.TrueKeyword ||
    node.getKind() === SyntaxKind.FalseKeyword ||
    node.getKind() === SyntaxKind.NullKeyword
  );
}

/**
 * The kinds ts-morph's `getKindName` names `JSDoc…`: the first name `SyntaxKind` gives each value,
 * as `@ts-morph/common`'s `getSyntaxKindName` takes it.
 */
const JSDOC_KINDS: ReadonlySet<number> = (() => {
  const first = new Map<number, string>();
  for (const name of Object.keys(ts.SyntaxKind).filter((k) =>
    Number.isNaN(Number.parseInt(k, 10)),
  )) {
    const value = (ts.SyntaxKind as unknown as Record<string, number>)[name] as number;
    if (!first.has(value)) first.set(value, name);
  }
  return new Set([...first].filter(([, name]) => name.startsWith("JSDoc")).map(([kind]) => kind));
})();

/**
 * isValueRead's answers by the compiler's node: it reads only the tree, whose nodes the compiler
 * never changes in place, and a lift asks it of each name about six times (18,202 calls over 2,791
 * names in diff's `applyPatches`).
 */
const valueReads = new WeakMap<ts.Node, boolean>();

/** Whether an identifier node is a *value read* (not a declaration name, property key, etc.). */
function isValueRead(id: import("ts-morph").Identifier): boolean {
  const known = valueReads.get(id.compilerNode);
  if (known !== undefined) return known;
  const read = isValueReadUncached(id);
  valueReads.set(id.compilerNode, read);
  return read;
}

function isValueReadUncached(id: import("ts-morph").Identifier): boolean {
  // Names inside JSDoc (tags such as @param, @returns, and type expressions) are
  // documentation, not value reads.
  // On the compiler's parents, as ts-morph names their kinds: wrapping each ancestor of every name
  // was a seventh of a whole-text lift (lane:native's readable passes, #2836).
  for (let a = id.compilerNode.parent; a !== undefined; a = a.parent)
    if (JSDOC_KINDS.has(a.kind)) return false;
  const parent = id.getParent();
  if (parent === undefined) return false;
  // A name in a type (an annotation, a cast's type, a type argument, `implements`) is a type, never
  // a value the graph reads (#1297). An `extends` clause's expression is a value.
  for (let a: Node | undefined = parent; a !== undefined; a = a.getParent()) {
    if (Node.isTypeNode(a) && !Node.isExpressionWithTypeArguments(a)) return false;
    if (Node.isHeritageClause(a)) {
      if (a.getToken() === SyntaxKind.ImplementsKeyword) return false;
      break;
    }
    if (Node.isStatement(a) || Node.isSourceFile(a)) break;
  }
  // `new.target` and `import.meta` are one name, read as a whole (#1173): `target` is not a variable.
  if (Node.isMetaProperty(parent)) return false;
  // Statement labels (`outer:` and `break outer` / `continue outer`) name a statement,
  // not a value.
  if (
    (Node.isLabeledStatement(parent) ||
      Node.isBreakStatement(parent) ||
      Node.isContinueStatement(parent)) &&
    (parent as { getLabel?: () => Node | undefined }).getLabel?.() === id
  ) {
    return false;
  }
  // Property access member name (`obj.PROP`) is not a free read.
  if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return false;
  // Property assignment key (`{ KEY: v }`) is not a read.
  if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) return false;
  // A destructuring pattern's key (`{ key: local }`) names the property, not a binding (#1297).
  if (Node.isBindingElement(parent) && parent.getPropertyNameNode() === id) return false;
  // An import attribute's key (`with { type: "json" }`) names the attribute.
  if (Node.isImportAttribute(parent) && parent.getNameNode() === id) return false;
  // A binding/declaration name is not a read.
  if (
    (Node.isVariableDeclaration(parent) ||
      Node.isParameterDeclaration(parent) ||
      Node.isBindingElement(parent) ||
      Node.isFunctionDeclaration(parent) ||
      Node.isFunctionExpression(parent) ||
      Node.isClassDeclaration(parent) ||
      Node.isClassExpression(parent) ||
      Node.isMethodDeclaration(parent) ||
      // A class member's own name (a field, an accessor) names it (#1294).
      Node.isPropertyDeclaration(parent) ||
      // An enum's name and its members' names are declared, not read (#1297).
      Node.isEnumDeclaration(parent) ||
      Node.isEnumMember(parent) ||
      Node.isPropertySignature(parent) ||
      Node.isMethodSignature(parent) ||
      Node.isGetAccessorDeclaration(parent) ||
      Node.isSetAccessorDeclaration(parent) ||
      // A type parameter's, a type alias's or an interface's own name is a type's (#1292: a
      // generic arrow, `<T>(c: Map<string, T>) => ..`, read its `T` as a value).
      Node.isTypeParameterDeclaration(parent) ||
      Node.isTypeAliasDeclaration(parent) ||
      Node.isInterfaceDeclaration(parent)) &&
    (parent as { getNameNode?: () => Node | undefined }).getNameNode?.() === id
  ) {
    return false;
  }
  return true;
}

/**
 * Whether `node` sits inside a function-like scope nested within `boundary`
 * (a function, arrow, method, constructor, or accessor). Such a node belongs to
 * that closure, not to the enclosing region's own control flow.
 */
function isInsideNestedFunction(node: Node, boundary: Node): boolean {
  for (let cur = node.getParent(); cur !== undefined; cur = cur.getParent()) {
    if (cur.compilerNode === boundary.compilerNode) return false;
    if (
      Node.isFunctionDeclaration(cur) ||
      Node.isFunctionExpression(cur) ||
      Node.isArrowFunction(cur) ||
      Node.isMethodDeclaration(cur) ||
      Node.isConstructorDeclaration(cur) ||
      Node.isGetAccessorDeclaration(cur) ||
      Node.isSetAccessorDeclaration(cur)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Names bound *inside* a region: variable declarations (including `for`-header
 * and `for-of`/`for-in` loop variables) and parameters of nested functions. Used
 * to tell an opaque region's genuine external reads from its own internal names.
 */
function collectRegionLocals(node: Node): Set<string> {
  const locals = new Set<string>();
  for (const decl of descendantsOfKind(node, SyntaxKind.VariableDeclaration)) {
    for (const name of patternNames(decl.getNameNode())) locals.add(name);
  }
  for (const param of descendantsOfKind(node, SyntaxKind.Parameter)) {
    for (const name of patternNames(param.getNameNode())) locals.add(name);
  }
  return locals;
}

/**
 * The root identifier name of an assignment target: `x` for `x`, `o` for `o.v`
 * or `o.a.b`, `arr` for `arr[i]`. Returns undefined for any other lvalue shape
 * (e.g. a destructuring pattern), which the caller handles conservatively.
 */
function baseIdentifierOfTarget(target: Node | undefined): string | undefined {
  let current = target;
  while (current !== undefined) {
    if (Node.isIdentifier(current)) return current.getText();
    if (Node.isPropertyAccessExpression(current) || Node.isElementAccessExpression(current)) {
      current = current.getExpression();
      continue;
    }
    return undefined;
  }
  return undefined;
}

/** All identifier names bound by a (possibly destructuring) binding-name node. */
/**
 * The names a statement declares in the scope it is in: those of a variable statement and of a
 * named function or class declaration.
 */
/** The names a block declares for its own scope: let, const, class and function, not var. */
function blockLexicalNames(block: import("ts-morph").Block): string[] {
  return block.getStatements().flatMap((st) => {
    if (Node.isVariableStatement(st))
      return st.getDeclarationKind() === "var"
        ? []
        : st.getDeclarations().flatMap((d) => patternNames(d.getNameNode()));
    if ((Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)) && st.getName())
      return [st.getName() as string];
    return [];
  });
}

function topLevelDeclaredNames(stmt: Node): string[] {
  if (Node.isVariableStatement(stmt))
    return stmt.getDeclarations().flatMap((d) => patternNames(d.getNameNode()));
  if ((Node.isFunctionDeclaration(stmt) || Node.isClassDeclaration(stmt)) && stmt.getName())
    return [stmt.getName() as string];
  return [];
}

/**
 * Whether a short-circuit's left side is a literal that decides it, so its right side never runs: a
 * falsy one before `&&`, a truthy one before `||`, one that is not null before `??`. `undefined` is a
 * name, which a scope can bind, and is not one.
 */
function decidedByLeft(n: ts.BinaryExpression): boolean {
  const left = n.left;
  const truthy = ts.isNumericLiteral(left)
    ? Number(left.text) !== 0
    : ts.isStringLiteral(left) || ts.isNoSubstitutionTemplateLiteral(left)
      ? left.text !== ""
      : left.kind === SyntaxKind.TrueKeyword
        ? true
        : left.kind === SyntaxKind.FalseKeyword ||
            left.kind === SyntaxKind.NullKeyword ||
            (ts.isVoidExpression(left) && ts.isNumericLiteral(left.expression))
          ? false
          : undefined;
  if (truthy === undefined) return false;
  switch (n.operatorToken.kind) {
    case SyntaxKind.AmpersandAmpersandToken:
      return !truthy;
    case SyntaxKind.BarBarToken:
      return truthy;
    case SyntaxKind.QuestionQuestionToken:
      return left.kind !== SyntaxKind.NullKeyword && !ts.isVoidExpression(left);
    default:
      return false;
  }
}

/**
 * The closures a statement makes, outermost only (an inner one's reads of outer names are its
 * outer one's too), found on the compiler's nodes and wrapped as ts-morph's.
 */
function outermostClosures(stmt: Node): Node[] {
  const sf = stmt.getSourceFile();
  const found: Node[] = [];
  // In order, by a stack of its own, as forEachCompilerDescendant walks.
  const pending: ts.Node[] = [];
  const pushChildren = (n: ts.Node): void => {
    const children: ts.Node[] = [];
    ts.forEachChild(n, (c) => {
      children.push(c);
    });
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i] as ts.Node);
  };
  pushChildren(stmt.compilerNode);
  for (let n = pending.pop(); n !== undefined; n = pending.pop()) {
    if (
      ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isGetAccessorDeclaration(n) ||
      ts.isSetAccessorDeclaration(n) ||
      ts.isConstructorDeclaration(n) ||
      ts.isFunctionDeclaration(n)
    ) {
      found.push(wrappedNode(sf, n));
      continue;
    }
    pushChildren(n);
  }
  return found;
}

/**
 * Each node under `node`, in order, read from the compiler's nodes: ts-morph's getDescendants wraps
 * every node it passes, and a pass over each source the slicer lifts paid that for the whole source
 * (#1368).
 */
function forEachCompilerDescendant(node: ts.Node, visit: (n: ts.Node) => void): void {
  // In order, by a stack of its own (#1370: a comma expression of thousands of operands is a tree
  // that deep, which recursion overflowed).
  const pending: ts.Node[] = [];
  const pushChildren = (n: ts.Node): void => {
    const children: ts.Node[] = [];
    ts.forEachChild(n, (c) => {
      children.push(c);
    });
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i] as ts.Node);
  };
  pushChildren(node);
  for (let n = pending.pop(); n !== undefined; n = pending.pop()) {
    visit(n);
    pushChildren(n);
  }
}

/** An identifier's first declaration, by its compiler node: a parsed file's symbols do not change. */
const firstDeclarations = new WeakMap<ts.Node, Node | null>();
function firstDeclaration(id: Node): Node | undefined {
  let decl = firstDeclarations.get(id.compilerNode);
  if (decl === undefined) {
    decl = id.getSymbol()?.getDeclarations()[0] ?? null;
    firstDeclarations.set(id.compilerNode, decl);
  }
  return decl ?? undefined;
}

/** The kinds isFunctionLikeNode is true of. */
const FUNCTION_LIKE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
]);

/** The kinds isLoopStatement is true of. */
const LOOP_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ForStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
]);

/** The kinds primitiveCarries reads writes from. */
const WRITE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.VariableDeclaration,
  SyntaxKind.BinaryExpression,
  SyntaxKind.PrefixUnaryExpression,
  SyntaxKind.PostfixUnaryExpression,
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
]);

/**
 * A node and its descendants of the given kinds, in order, read from the compiler's nodes: what
 * `[node, ...node.getDescendants()]` filtered by kind gives, without wrapping every token and syntax
 * list on the way (#1517: ts-morph's recursive iterator was most of a deep loop's lift).
 */
function nodesOfKinds(node: Node, kinds: ReadonlySet<SyntaxKind>): Node[] {
  const sf = node.getSourceFile();
  const out: Node[] = kinds.has(node.getKind()) ? [node] : [];
  forEachCompilerDescendant(node.compilerNode, (d) => {
    if (kinds.has(d.kind)) out.push(wrappedNode(sf, d));
  });
  return out;
}

/**
 * The descendants of a node of one kind, in order, read from the compiler's nodes (#1361): what
 * getDescendantsOfKind gives, without the tokens and syntax lists ts-morph makes on its way, which
 * were most of a large statement's lift.
 */
function descendantsOfKind<K extends SyntaxKind>(node: Node, kind: K): KindToNodeMappings[K][] {
  const sf = node.getSourceFile();
  const out: KindToNodeMappings[K][] = [];
  forEachCompilerDescendant(node.compilerNode, (d) => {
    if (d.kind === kind) out.push(wrappedNode(sf, d) as KindToNodeMappings[K]);
  });
  return out;
}

/**
 * The descendants of `node` whose kind is one of `kinds`, in `getDescendants`' order, found on the
 * compiler's nodes and wrapping only those: `getDescendants` wraps every node and token, and the
 * passes before a lift that walked the whole text so were a fifth of a lift of a large closure
 * (lane:native's readable passes lift the whole text again and again, #2836).
 */
function descendantsOfKinds(node: Node, kinds: ReadonlySet<SyntaxKind>): Node[] {
  const sf = node.getSourceFile();
  const out: Node[] = [];
  forEachCompilerDescendant(node.compilerNode, (d) => {
    if (kinds.has(d.kind)) out.push(wrappedNode(sf, d));
  });
  return out;
}

const FUNCTION_OR_STATIC_BLOCK_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...FUNCTION_LIKE_KINDS,
  SyntaxKind.ClassStaticBlockDeclaration,
]);
const FUNCTION_OR_CLASS_EXPRESSION_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...FUNCTION_LIKE_KINDS,
  SyntaxKind.ClassExpression,
]);
/** A function, a static block, a catch clause, or a block (kept when it is a try statement's). */
const NESTED_SCOPE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...FUNCTION_OR_STATIC_BLOCK_KINDS,
  SyntaxKind.Block,
  SyntaxKind.CatchClause,
]);
const ENUM_OR_MODULE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EnumDeclaration,
  SyntaxKind.ModuleDeclaration,
]);
/**
 * The ts-morph node of a compiler node of `sf`. ts-morph wraps a node's parent first, by recursion:
 * its ancestors not wrapped yet are wrapped here first, outermost first (#1370: a node at the
 * bottom of binaryen's comma expression of ~2000 operands overflowed the stack).
 */
export function wrappedNode(sf: SourceFile, node: ts.Node): Node {
  const file = sf as unknown as {
    _getNodeFromCompilerNode(n: ts.Node): Node;
    _context: { compilerFactory: { hasCompilerNode(n: ts.Node): boolean } };
  };
  const factory = file._context.compilerFactory;
  const missing: ts.Node[] = [];
  for (let p = node.parent; p !== undefined && !factory.hasCompilerNode(p); p = p.parent)
    missing.push(p);
  for (let i = missing.length - 1; i >= 0; i--)
    file._getNodeFromCompilerNode(missing[i] as ts.Node);
  return file._getNodeFromCompilerNode(node);
}

function patternNames(nameNode: Node): string[] {
  if (Node.isIdentifier(nameNode)) return [nameNode.getText()];
  const names: string[] = [];
  for (const id of descendantsOfKind(nameNode, SyntaxKind.Identifier)) {
    // Inside a binding pattern, an identifier is a bound name iff it is the
    // name-node of its binding element (excludes property keys, computed keys,
    // and default-value references to outer scope).
    const parent = id.getParent();
    if (parent !== undefined && Node.isBindingElement(parent) && parent.getNameNode() === id) {
      names.push(id.getText());
    }
  }
  return names.length > 0 ? names : [nameNode.getText()];
}

/**
 * The atom's primary function-like, if it has one. A shaved atom is typically a
 * single factored function; that function's parameters are the atom's boundary
 * (parameter-sources) and its returns are the observations.
 *
 * Selection order:
 *   1. If exactly one top-level function-like is *exported*, it is primary
 *      (an entry point among helpers). More than one exported → ambiguous, none.
 *   2. Otherwise, if the file has exactly one top-level function-like at all
 *      (whether or not it is exported), that lone function is primary. This is
 *      the common shave-atom shape: a bare `function f(...) {…}` fragment. Without
 *      this clause such an atom falls to the top-level-statement path, where the
 *      declaration is summarized as one opaque region and its `return`s are
 *      re-lifted in the empty outer scope — so the function's own parameters and
 *      `var` locals surface as spurious `free-identifier` diamonds and the
 *      observations disconnect from the body.
 *
 * Only genuine top-level bindings are considered (nested closures are not
 * candidates); imports are irrelevant here (handled by `collectImports`).
 */
function findPrimaryFunction(file: Node): FunctionLike | undefined {
  const sourceFile = file as import("ts-morph").SourceFile;
  // A class member sliced out of its class, parsed in the `class __atom__` form (#1297): the atom is
  // that member's function, its receiver the instance it is called on.
  const [only0, ...more] = sourceFile.getStatements();
  if (more.length === 0 && Node.isClassDeclaration(only0) && only0.getName() === "__atom__") {
    const [member, ...others] = only0.getMembers();
    if (
      others.length === 0 &&
      (Node.isMethodDeclaration(member) ||
        Node.isConstructorDeclaration(member) ||
        Node.isGetAccessorDeclaration(member) ||
        Node.isSetAccessorDeclaration(member)) &&
      member.getBody() !== undefined &&
      // A computed name that does work (`[(a = new WeakMap(), Symbol.iterator)]() {..}`, as the
      // TypeScript lowering writes a class's private state) runs where the class is defined: the
      // atom is the class with that member, not only the member's function (#1368).
      !(
        !Node.isConstructorDeclaration(member) &&
        Node.isComputedPropertyName(member.getNameNode()) &&
        !isInert((member.getNameNode() as import("ts-morph").ComputedPropertyName).getExpression())
      )
    )
      return member;
  }
  const exported: FunctionLike[] = [];
  const all: FunctionLike[] = [];

  for (const fn of sourceFile.getFunctions()) {
    all.push(fn);
    if (fn.isExported()) exported.push(fn);
  }
  // Only top-level variable statements bind module-scope names; iterating
  // statements (not getVariableDeclarations, which can reach into nested scopes)
  // keeps a nested arrow from being mistaken for a top-level function-like.
  for (const stmt of sourceFile.getVariableStatements()) {
    for (const decl of stmt.getDeclarations()) {
      const init = decl.getInitializer();
      if (init === undefined) continue;
      if (!Node.isArrowFunction(init) && !Node.isFunctionExpression(init)) continue;
      all.push(init);
      if (stmt.isExported()) exported.push(init);
    }
  }

  // A function is the atom only when nothing else at the top level runs (#1290): other statements
  // (module state, a call, an assignment) are part of the atom, and the module path lifts them all.
  const only =
    exported.length === 1
      ? exported[0]
      : exported.length === 0 && all.length === 1
        ? all[0]
        : undefined;
  if (only === undefined) return undefined;
  const own = Node.isFunctionDeclaration(only)
    ? only
    : only.getFirstAncestorByKind(SyntaxKind.VariableStatement);
  // Not the function alone where its own statement declares more (#2351: `const o = {..}, f =
  // function () {..}` declares `o` too), or where a function expression's own name is not the
  // variable's (`const f = function g() {..}`: its `name` is `g`, the binding `f`). The module path
  // lifts both, declaring every name and keeping the function's own.
  if (own !== undefined && Node.isVariableStatement(own) && own.getDeclarations().length > 1)
    return undefined;
  if (Node.isFunctionExpression(only)) {
    const own2 = only.getName();
    const decl = only.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    if (own2 !== undefined && decl !== undefined && decl.getName() !== own2) return undefined;
  }
  for (const stmt of sourceFile.getStatements()) {
    if (stmt === own || !runsAtModuleLevel(stmt)) continue;
    return undefined;
  }
  return only;
}

/** Whether a top-level statement does anything when the module runs (#1290). */
function runsAtModuleLevel(stmt: Node): boolean {
  if (
    Node.isImportDeclaration(stmt) ||
    Node.isTypeAliasDeclaration(stmt) ||
    Node.isInterfaceDeclaration(stmt) ||
    Node.isEmptyStatement(stmt)
  )
    return false;
  if (Node.isExportDeclaration(stmt)) return false; // export lists and re-exports bind nothing new
  if (Node.isFunctionDeclaration(stmt) && !stmt.hasBody()) return false; // an overload signature
  // A directive ("use strict") is a string expression statement.
  if (Node.isExpressionStatement(stmt) && Node.isStringLiteral(stmt.getExpression())) return false;
  return true;
}

/** Whether a function is async, a generator, or both (#1276). */
function functionModeOf(fn: FunctionLike): FunctionMode | undefined {
  const isAsync =
    (Node.isFunctionDeclaration(fn) ||
      Node.isFunctionExpression(fn) ||
      Node.isArrowFunction(fn) ||
      Node.isMethodDeclaration(fn)) &&
    fn.isAsync();
  const isGenerator =
    (Node.isFunctionDeclaration(fn) ||
      Node.isFunctionExpression(fn) ||
      Node.isMethodDeclaration(fn)) &&
    fn.isGenerator();
  if (isAsync && isGenerator) return "async generator";
  if (isAsync) return "async";
  if (isGenerator) return "generator";
  return undefined;
}

/**
 * A closure's label: `function` when it has its own receiver, else `closure`; `async ` before it
 * when it is async. A generator is always a `function*`: it has no arrow form.
 */
/** The const a function expression or arrow initializes directly, when it does. */
/** A name ECMAScript gives from a key computed when the code runs (`{ [k]: () => .. }`). */
const COMPUTED_NAME: unique symbol = Symbol("computed name");
type GivenName = string | undefined | typeof COMPUTED_NAME;

/**
 * The names of the functions and classes a class's fields initialize (`f = () => ..`), in the copy
 * of the file its members are lifted from, where each initializer is returned by a method and is no
 * longer where ECMAScript names it (#1825).
 */
const fieldNames = new WeakMap<import("ts-morph").ts.Node, GivenName>();

/** A property key as the name ECMAScript gives from it: `p`, `"p q"`, `1`, `#p`; computed, or none. */
function keyName(key: Node | undefined): GivenName {
  if (key === undefined) return undefined;
  if (Node.isIdentifier(key) || Node.isPrivateIdentifier(key)) return key.getText();
  if (Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key))
    return key.getLiteralText();
  if (Node.isNumericLiteral(key)) return String(Number(key.getText().replace(/_/g, "")));
  if (Node.isBigIntLiteral(key))
    return BigInt(key.getText().replace(/_/g, "").slice(0, -1)).toString();
  if (Node.isComputedPropertyName(key)) return COMPUTED_NAME;
  return undefined;
}

/**
 * The name ECMAScript gives an anonymous function or class where it is written (NamedEvaluation): the
 * binding it initializes or is assigned to, the property or field it defines, the parameter or element
 * it is the default of, or `default` for `export default`. `COMPUTED_NAME` when it is a computed key's,
 * known only when the code runs. TypeScript's type-only wrappers (`as`, `!`, `satisfies`) are erased,
 * as parentheses are.
 */
function inferredName(fn: Node): GivenName {
  if (
    !(
      Node.isArrowFunction(fn) ||
      ((Node.isFunctionExpression(fn) || Node.isClassExpression(fn)) && fn.getName() === undefined)
    )
  )
    return undefined;
  let at: Node = fn;
  let up = fn.getParent();
  while (
    up !== undefined &&
    (Node.isParenthesizedExpression(up) ||
      Node.isAsExpression(up) ||
      Node.isNonNullExpression(up) ||
      Node.isSatisfiesExpression(up) ||
      Node.isTypeAssertion(up))
  ) {
    at = up;
    up = up.getParent();
  }
  if (up === undefined) return undefined;
  if (Node.isReturnStatement(up) && fieldNames.has(up.compilerNode))
    return fieldNames.get(up.compilerNode);
  if (
    (Node.isVariableDeclaration(up) ||
      Node.isParameterDeclaration(up) ||
      Node.isBindingElement(up) ||
      Node.isPropertyDeclaration(up)) &&
    up.getInitializer() === at
  ) {
    const name = up.getNameNode();
    // A pattern (`const { a } = ..`) is not a name: NamedEvaluation is for a binding identifier.
    return Node.isPropertyDeclaration(up)
      ? keyName(name)
      : Node.isIdentifier(name)
        ? name.getText()
        : undefined;
  }
  if (Node.isBinaryExpression(up) && up.getRight() === at) {
    const op = up.getOperatorToken().getKind();
    if (
      op === SyntaxKind.EqualsToken ||
      op === SyntaxKind.BarBarEqualsToken ||
      op === SyntaxKind.AmpersandAmpersandEqualsToken ||
      op === SyntaxKind.QuestionQuestionEqualsToken
    )
      return Node.isIdentifier(up.getLeft()) ? up.getLeft().getText() : undefined;
  }
  if (Node.isPropertyAssignment(up) && up.getInitializer() === at) {
    const name = up.getNameNode();
    // `__proto__: v` sets the prototype, and names nothing (ECMA-262 13.2.5.5).
    if ((Node.isIdentifier(name) || Node.isStringLiteral(name)) && keyName(name) === "__proto__")
      return undefined;
    return keyName(name);
  }
  if (Node.isShorthandPropertyAssignment(up) && up.getObjectAssignmentInitializer() === at)
    return up.getName();
  if (Node.isExportAssignment(up) && !up.isExportEquals()) return "default";
  return undefined;
}

/** Whether a function is the value of an object literal's entry with a computed key (#1825). */
function definedByComputedEntry(fn: Node): boolean {
  let at: Node = fn;
  let up = fn.getParent();
  while (
    up !== undefined &&
    (Node.isParenthesizedExpression(up) ||
      Node.isAsExpression(up) ||
      Node.isNonNullExpression(up) ||
      Node.isSatisfiesExpression(up) ||
      Node.isTypeAssertion(up))
  ) {
    at = up;
    up = up.getParent();
  }
  return (
    up !== undefined &&
    Node.isPropertyAssignment(up) &&
    up.getInitializer() === at &&
    Node.isComputedPropertyName(up.getNameNode())
  );
}

/**
 * The function or class `({ k: <it> })[k]` reads (#1825): an object literal of that one property, a
 * static key that is not `__proto__`, an anonymous function or class, read at once by the same key.
 * ECMAScript names it by the key, and the object is made only to be read, so the read is the function.
 */
function keyNamedDefinition(node: Node): Node | undefined {
  let key: GivenName;
  if (Node.isElementAccessExpression(node) && !node.hasQuestionDotToken()) {
    const arg = node.getArgumentExpression();
    key =
      arg !== undefined &&
      (Node.isStringLiteral(arg) ||
        Node.isNoSubstitutionTemplateLiteral(arg) ||
        Node.isNumericLiteral(arg))
        ? keyName(arg)
        : undefined;
  } else if (Node.isPropertyAccessExpression(node) && !node.hasQuestionDotToken())
    key = keyName(node.getNameNode());
  else return undefined;
  if (typeof key !== "string" || key === "__proto__") return undefined;
  let obj: Node = node.getExpression();
  while (Node.isParenthesizedExpression(obj)) obj = obj.getExpression();
  if (!Node.isObjectLiteralExpression(obj)) return undefined;
  const props = obj.getProperties();
  const prop = props[0];
  if (props.length !== 1 || prop === undefined || !Node.isPropertyAssignment(prop))
    return undefined;
  if (keyName(prop.getNameNode()) !== key) return undefined;
  const init = prop.getInitializerOrThrow();
  let fn: Node = init;
  while (Node.isParenthesizedExpression(fn)) fn = fn.getExpression();
  const anonymous =
    Node.isArrowFunction(fn) ||
    ((Node.isFunctionExpression(fn) || Node.isClassExpression(fn)) && fn.getName() === undefined);
  return anonymous ? init : undefined;
}

/**
 * The name a closure's node carries (#1825): a function declaration's or a named function
 * expression's own, else the one ECMAScript gives it where it is written; none for a method, an
 * accessor or a constructor, whose key in its object or class names it.
 */
function functionName(fn: Node, givenSelf: string | undefined): GivenName {
  if (Node.isFunctionDeclaration(fn)) return givenSelf ?? fn.getName();
  if (Node.isFunctionExpression(fn) && fn.getName() !== undefined) return fn.getName();
  if (Node.isFunctionExpression(fn) || Node.isArrowFunction(fn)) return inferredName(fn);
  return undefined;
}

function constInitializedBy(fn: Node): string | undefined {
  if (!Node.isFunctionExpression(fn) && !Node.isArrowFunction(fn)) return undefined;
  let up = fn.getParent();
  while (up !== undefined && Node.isParenthesizedExpression(up)) up = up.getParent();
  if (!Node.isVariableDeclaration(up)) return undefined;
  const list = up.getParent();
  if (
    !Node.isVariableDeclarationList(list) ||
    list.getDeclarationKind() !== VariableDeclarationKind.Const
  )
    return undefined;
  const nameNode = up.getNameNode();
  return Node.isIdentifier(nameNode) ? nameNode.getText() : undefined;
}

export function closureLabel(dynamicThis: boolean, mode: FunctionMode | undefined): string {
  const generator = mode === "generator" || mode === "async generator";
  const base = generator ? "function*" : dynamicThis ? "function" : "closure";
  return mode === "async" || mode === "async generator" ? `async ${base}` : base;
}

/** Names of all exported top-level bindings (for the no-primary-function case). */
/**
 * The names a module statement declares at its top level (#1290): `var`/`let`/`const`, and
 * function and class declarations, in order.
 */
function moduleDeclaredNames(file: Node): string[] {
  const names: string[] = [];
  // A `__yakcc` name is a lowering's own (the TypeScript lowering's default export), not the module's.
  const add = (name: string): void => {
    if (!names.includes(name) && !name.startsWith("__yakcc")) names.push(name);
  };
  for (const stmt of (file as import("ts-morph").SourceFile).getStatements()) {
    if (Node.isVariableStatement(stmt)) {
      for (const decl of stmt.getDeclarations())
        for (const n of patternNames(decl.getNameNode())) add(n);
    } else if (Node.isFunctionDeclaration(stmt) || Node.isClassDeclaration(stmt)) {
      const name = stmt.getName();
      if (name !== undefined) add(name);
    }
  }
  return names;
}

function exportedBindingNames(file: Node): string[] {
  const sf = file as import("ts-morph").SourceFile;
  const names: string[] = [];
  const add = (name: string): void => {
    if (!names.includes(name)) names.push(name);
  };
  // In the order the file writes them (#1292): `export const x`, `export { a, b as c }` (the file's
  // own bindings a and b, #1276), and `export default …` (the name `default`).
  for (const stmt of sf.getStatements()) {
    if (Node.isVariableStatement(stmt) && stmt.hasExportKeyword()) {
      for (const decl of stmt.getDeclarations())
        for (const n of patternNames(decl.getNameNode())) add(n);
    } else if (Node.isExportDeclaration(stmt)) {
      if (stmt.getModuleSpecifier() !== undefined || stmt.isTypeOnly()) continue;
      for (const spec of stmt.getNamedExports())
        if (!spec.isTypeOnly()) add(spec.getNameNode().getText());
    } else if (Node.isExportAssignment(stmt)) add("default");
  }
  return names;
}

function truncate(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function dedupe(values: readonly ValueId[]): ValueId[] {
  return [...new Set(values)];
}

/** JSON as one token: whitespace inside strings is escaped, so a label is one word of the line form. */
function labelJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /\s/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** A template part's value: its escapes applied, a line break in the source as LF (#1303). */
function cookedTextOf(part: Node): string {
  return (part.compilerNode as unknown as { text: string }).text;
}

/** Whether a tagged template's part has an escape with no value (`\unicode` in a tag). */
function hasInvalidEscape(part: Node): boolean {
  // TokenFlags.ContainsInvalidEscape, which TypeScript does not export.
  const flags = (part.compilerNode as { templateFlags?: number }).templateFlags ?? 0;
  return (flags & 2048) !== 0;
}

/** The raw text of a template part, exactly as written (escapes kept). */
function rawTextOf(part: Node): string {
  const raw = (part.compilerNode as { rawText?: string }).rawText;
  return raw ?? (part as import("ts-morph").TemplateHead).getLiteralText();
}

/** A loop being lifted (see `liftLoop`). */
interface LoopFrame {
  readonly id: string;
  /** Values numbered below this were made before the loop, so they are outside its body. */
  readonly start: number;
  /** The depth of the body region in the region path. */
  depth: number;
  /** The outer values the body reads, and the body's own source for each, in order. */
  readonly invariants: ValueId[];
  readonly invariantSources: ValueId[];
  readonly byOuter: Map<ValueId, ValueId>;
}

function valueIndex(value: ValueId): number {
  return Number(String(value).slice(1));
}

/** True when the loop body has a break, a continue or a return that belongs to it (not to a nested function). */
function hasJump(node: Node): boolean {
  // A break or continue that belongs to an inner loop or switch stays inside this loop.
  const leaves = (
    jump: import("ts-morph").BreakStatement | import("ts-morph").ContinueStatement,
  ): boolean => {
    if (jump.getLabel() !== undefined) return true;
    if (Node.isBreakStatement(jump)) return breakTarget(jump) === node;
    for (let p: Node | undefined = jump.getParent(); p !== undefined; p = p.getParent()) {
      if (
        Node.isForStatement(p) ||
        Node.isForOfStatement(p) ||
        Node.isForInStatement(p) ||
        Node.isWhileStatement(p) ||
        Node.isDoStatement(p)
      )
        return p === node;
    }
    return false;
  };
  const jumps = [
    ...descendantsOfKind(node, SyntaxKind.BreakStatement).filter(leaves),
    ...descendantsOfKind(node, SyntaxKind.ContinueStatement).filter(leaves),
    ...descendantsOfKind(node, SyntaxKind.ReturnStatement),
    // A throw leaves the loop too: the rest of the body would run unguarded (#1276).
    ...descendantsOfKind(node, SyntaxKind.ThrowStatement),
  ];
  return jumps.some((jump) => !isInsideNestedFunction(jump, node));
}

/**
 * Whether evaluating an expression can only produce a value: no call or `new`, no member read (which
 * can throw on null or run a getter), no assignment, step, delete, await or yield, and no division,
 * remainder or power (which throw on some bigints). Other operators on values count as producing a
 * value. Such an expression may be computed on every path, so a
 * ternary of such arms is a select (D3); otherwise it is a branch.
 */
function isInert(node: Node): boolean {
  const effect = (n: Node): boolean => {
    if (Node.isArrowFunction(n) || Node.isFunctionExpression(n) || Node.isClassExpression(n))
      return false;
    if (
      Node.isCallExpression(n) ||
      Node.isNewExpression(n) ||
      Node.isPropertyAccessExpression(n) ||
      Node.isElementAccessExpression(n) ||
      Node.isTaggedTemplateExpression(n) ||
      Node.isDeleteExpression(n) ||
      Node.isAwaitExpression(n) ||
      Node.isYieldExpression(n) ||
      // A spread runs the iterator protocol (`[...x]`, `f(...x)`) or reads each own property, a
      // getter's too (`{ ...o }`): it may throw or call user code (#1370: `c === undefined ?
      // undefined : [...c]` spread undefined).
      Node.isSpreadElement(n) ||
      Node.isSpreadAssignment(n)
    ) {
      return true;
    }
    // An operand's conversion may call user code or throw, and `in`/`instanceof` throw (#1370):
    // run only on the paths that reach it.
    if (convertsOperand(n)) return true;
    if (Node.isBinaryExpression(n)) {
      const k = n.getOperatorToken().getKind();
      if (k === SyntaxKind.EqualsToken || COMPOUND_ASSIGN.has(k)) return true;
      // A division or remainder throws on a bigint zero, and a power on a negative bigint exponent:
      // computed only on the paths that reach it.
      if (
        k === SyntaxKind.SlashToken ||
        k === SyntaxKind.PercentToken ||
        k === SyntaxKind.AsteriskAsteriskToken
      )
        return true;
    }
    if (
      (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) &&
      [SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(n.getOperatorToken())
    ) {
      return true;
    }
    return n.getChildren().some(effect);
  };
  return !effect(node);
}

/**
 * Whether a switch lowers to one pass of a loop (see lowerSwitchAsPass), and the continues and
 * returns it leaves the pass by: those with no loop or switch between them and it, of its own
 * function. Undefined for a labelled break or continue of its own, a continue of a loop or switch
 * within it, and a name a clause declares by `let`, `const`, `function` or `class` and another
 * clause reads (the clauses share one scope; a `var` is the function's).
 */
function switchPassShape(sw: import("ts-morph").SwitchStatement):
  | {
      readonly continues: readonly Node[];
      readonly returns: readonly Node[];
    }
  | undefined {
  const clauses = sw.getCaseBlock().getClauses();
  const own = (n: Node): boolean => !isInsideNestedFunction(n, sw);
  const nearestBreakable = (n: Node): Node | undefined =>
    n
      .getAncestors()
      .find(
        (a) =>
          isLoopStatement(a) || Node.isSwitchStatement(a) || a.compilerNode === sw.compilerNode,
      );
  const loopInside = (c: Node): boolean => {
    for (const a of c.getAncestors()) {
      if (a.compilerNode === sw.compilerNode) return false;
      if (isLoopStatement(a)) return true;
    }
    return false;
  };
  const continues = descendantsOfKind(sw, SyntaxKind.ContinueStatement).filter(
    (c) => own(c) && !loopInside(c),
  );
  if (
    continues.some(
      (c) => c.getLabel() !== undefined || nearestBreakable(c)?.compilerNode !== sw.compilerNode,
    )
  )
    return undefined;
  if (
    descendantsOfKind(sw, SyntaxKind.BreakStatement).some(
      (b) => b.getLabel() !== undefined && own(b),
    )
  )
    return undefined;
  for (const clause of clauses) {
    const declared = clause.getStatements().flatMap((st) =>
      // A `var` is the function's binding, hoisted before the body is lifted (hoistVars), so
      // another clause reads the same binding in the pass as in the switch (#2128: lodash's
      // `equalByTag`, whose `mapTag` clause's `var convert` the `setTag` clause reads).
      Node.isVariableStatement(st) && st.getDeclarationKind() !== VariableDeclarationKind.Var
        ? st.getDeclarations().flatMap((d) => patternNames(d.getNameNode()))
        : Node.isFunctionDeclaration(st) || Node.isClassDeclaration(st)
          ? [st.getName() ?? ""]
          : [],
    );
    // A property's name (`declaration.type`) is not the name `type` (#1368).
    const elsewhere = clauses
      .filter((c) => c !== clause)
      .flatMap((c) =>
        descendantsOfKind(c, SyntaxKind.Identifier)
          .filter((id) => isValueRead(id))
          .map((id) => id.getText()),
      );
    if (declared.some((name) => elsewhere.includes(name))) return undefined;
  }
  const returns = descendantsOfKind(sw, SyntaxKind.ReturnStatement).filter(
    (r) => own(r) && nearestBreakable(r)?.compilerNode === sw.compilerNode,
  );
  return { continues, returns };
}

const passShapeCache = new WeakMap<object, ReturnType<typeof switchPassShape> | null>();

/**
 * Whether a switch is lifted as one opaque region: neither a chain of ifs (switchArms) nor a pass
 * (switchPassShape). An exit inside one that lowers is an exit of the statement it is in (#1368).
 */
function opaqueSwitch(sw: import("ts-morph").SwitchStatement): boolean {
  if (switchArms(sw) !== undefined) return false;
  let shape = passShapeCache.get(sw.compilerNode);
  if (shape === undefined) {
    shape = switchPassShape(sw) ?? null;
    passShapeCache.set(sw.compilerNode, shape);
  }
  return shape === null;
}

interface SwitchArm {
  /** The case expressions that select the arm, as source text. */
  readonly tests: readonly string[];
  readonly isDefault: boolean;
  /** The arm's statements, as source text, without its closing break. */
  readonly body: string;
}

/**
 * The arms of a switch whose every clause ends in a break, a return or a throw (or is the last), with
 * no other break of its own and only inert case expressions. Undefined for any other switch, which
 * stays opaque.
 */
function switchArms(sw: import("ts-morph").SwitchStatement): SwitchArm[] | undefined {
  const cached = switchArmsCache.get(sw.compilerNode);
  if (cached !== undefined) return cached ?? undefined;
  const arms = switchArmsOf(sw);
  switchArmsCache.set(sw.compilerNode, arms ?? null);
  return arms;
}

function switchArmsOf(sw: import("ts-morph").SwitchStatement): SwitchArm[] | undefined {
  const clauses = sw.getCaseBlock().getClauses();
  const arms: SwitchArm[] = [];
  let tests: string[] = [];
  let isDefault = false;
  for (const [i, clause] of clauses.entries()) {
    if (Node.isCaseClause(clause)) {
      const expr = clause.getExpression();
      if (!isInert(expr)) return undefined;
      tests.push(expr.getText());
    } else {
      isDefault = true;
    }
    let stmts: Node[] = clause.getStatements();
    if (stmts.length === 0) continue;
    if (stmts.length === 1 && Node.isBlock(stmts[0] as Node))
      stmts = (stmts[0] as import("ts-morph").Block).getStatements();
    const last = stmts[stmts.length - 1];
    const ownBreaks = descendantsOfKind(clause, SyntaxKind.BreakStatement).filter(
      (b) => b.getLabel() === undefined && breakTarget(b) === sw,
    );
    if (last !== undefined && Node.isBreakStatement(last) && last.getLabel() === undefined) {
      if (ownBreaks.length !== 1) return undefined;
      stmts = stmts.slice(0, -1);
    } else if (ownBreaks.length > 0) {
      return undefined;
    } else if (
      !(
        last !== undefined &&
        (alwaysReturns(last) || (Node.isContinueStatement(last) && last.getLabel() === undefined))
      ) &&
      i !== clauses.length - 1
    ) {
      return undefined; // Falls into the next clause.
    }
    arms.push({ tests, isDefault, body: stmts.map((st) => st.getText()).join("\n") });
    tests = [];
    isDefault = false;
  }
  // Trailing labels with no body: a match runs nothing.
  if (tests.length > 0 || isDefault) arms.push({ tests, isDefault, body: "" });
  return arms;
}

/** The statement an unlabelled break leaves: its nearest enclosing loop or switch. */
function breakTarget(node: Node): Node | undefined {
  for (let p = node.getParent(); p !== undefined; p = p.getParent()) {
    if (Node.isFunctionDeclaration(p) || Node.isFunctionExpression(p) || Node.isArrowFunction(p))
      return undefined;
    if (
      Node.isSwitchStatement(p) ||
      Node.isForStatement(p) ||
      Node.isForOfStatement(p) ||
      Node.isForInStatement(p) ||
      Node.isWhileStatement(p) ||
      Node.isDoStatement(p)
    )
      return p;
  }
  return undefined;
}

function isFunctionLikeNode(n: Node): boolean {
  return (
    Node.isFunctionDeclaration(n) ||
    Node.isFunctionExpression(n) ||
    Node.isArrowFunction(n) ||
    Node.isMethodDeclaration(n) ||
    Node.isConstructorDeclaration(n) ||
    Node.isGetAccessorDeclaration(n) ||
    Node.isSetAccessorDeclaration(n)
  );
}

function isLoopStatement(n: Node): boolean {
  return (
    Node.isForStatement(n) ||
    Node.isForOfStatement(n) ||
    Node.isForInStatement(n) ||
    Node.isWhileStatement(n) ||
    Node.isDoStatement(n)
  );
}

interface WhileGuard {
  /** The statements before the test: what the condition needs. */
  readonly prefix: readonly Node[];
  readonly cond: Node;
  /** The statements after the test: the rest of the body. */
  readonly rest: readonly Node[];
}

/**
 * `while (true) { ...prefix; if (!(c)) break; ...rest }` whose only jump of its own is that break:
 * how a lowering writes a condition it cannot put in the loop's header (#1276).
 */
function whileGuard(loop: Node): WhileGuard | undefined {
  if (!Node.isWhileStatement(loop) || loop.getExpression().getKind() !== SyntaxKind.TrueKeyword)
    return undefined;
  const body = loop.getStatement();
  if (!Node.isBlock(body)) return undefined;
  const statements = body.getStatements();
  // A throw is no jump of the guard's: the body is lifted with its exits, so it ends its path (#1292).
  const jumps = loopJumpsOf(loop).filter((j) => !Node.isThrowStatement(j));
  if (jumps.length !== 1) return undefined;
  const at = statements.findIndex((st) => {
    if (!Node.isIfStatement(st) || st.getElseStatement() !== undefined) return false;
    const then = st.getThenStatement();
    const inner =
      Node.isBlock(then) && then.getStatements().length === 1 ? then.getStatements()[0] : then;
    return (
      inner !== undefined &&
      Node.isBreakStatement(inner) &&
      inner.getLabel() === undefined &&
      inner.compilerNode === jumps[0]?.compilerNode
    );
  });
  if (at === -1) return undefined;
  const test = (statements[at] as import("ts-morph").IfStatement).getExpression();
  if (
    !Node.isPrefixUnaryExpression(test) ||
    test.getOperatorToken() !== SyntaxKind.ExclamationToken
  )
    return undefined;
  let c: Node = test.getOperand();
  while (Node.isParenthesizedExpression(c)) c = c.getExpression();
  return { prefix: statements.slice(0, at), cond: c, rest: statements.slice(at + 1) };
}

/**
 * Whether an iterating loop has a form the lifter expresses: one declared variable; `for await`
 * only where it can be, in an async function (#1330).
 */
function iterateLiftable(
  node: import("ts-morph").ForOfStatement | import("ts-morph").ForInStatement,
): boolean {
  if (Node.isForOfStatement(node) && node.isAwaited()) {
    // At the top level it is a fragment of an async body, or a module's own top-level await, as a
    // top-level `await` is (#1368: a `for await` cut from an async method).
    const fn = node.getAncestors().find(isFunctionLikeNode);
    if (fn !== undefined && !(fn as import("ts-morph").FunctionDeclaration).isAsync?.())
      return false;
  }
  const init = node.getInitializer();
  // One declared variable, or an existing name the loop assigns each element to (#1276).
  return (
    (Node.isVariableDeclarationList(init) && init.getDeclarations().length === 1) ||
    Node.isIdentifier(init)
  );
}

/**
 * The condition `c` of an iterating loop whose body starts with `if (!(c)) break;` and has no other
 * jump of its own: how a lowering writes an iterating loop's condition (#1276).
 */
function iterateGuard(loop: Node): Node | undefined {
  if (!(Node.isForOfStatement(loop) || Node.isForInStatement(loop))) return undefined;
  const body = loop.getStatement();
  if (!Node.isBlock(body)) return undefined;
  const first = body.getStatements()[0];
  const inner = guardBreak(first);
  if (inner === undefined) return undefined;
  // The guard, and the same guard again after the pass (emit-ts writes both, so a break leaves
  // before the next element is pulled, #1330).
  const last = trailingIterateGuard(loop);
  // A throw is no jump of the guard's: the body is lifted with its exits, so it ends its path (#1292).
  const jumps = loopJumpsOf(loop).filter((j) => !Node.isThrowStatement(j));
  const expected = last !== undefined ? [inner, last] : [inner];
  if (
    jumps.length !== expected.length ||
    jumps.some((j) => !expected.some((e) => e.compilerNode === j.compilerNode))
  )
    return undefined;
  const test = (first as import("ts-morph").IfStatement).getExpression();
  if (
    !Node.isPrefixUnaryExpression(test) ||
    test.getOperatorToken() !== SyntaxKind.ExclamationToken
  )
    return undefined;
  let c: Node = test.getOperand();
  while (Node.isParenthesizedExpression(c)) c = c.getExpression();
  // The loop's condition is tested before the element is bound: a guard that reads the loop's own
  // variable (`for (const v of a) { if (!p(v)) break; .. }`) is a test of each element, a break
  // like any other, not a condition the lowering wrote (#1368).
  const init = loop.getInitializer();
  const own = Node.isVariableDeclarationList(init)
    ? init.getDeclarations().flatMap((d) => patternNames(d.getNameNode()))
    : [init.getText()];
  const reads = (n: Node): boolean =>
    (Node.isIdentifier(n) && own.includes(n.getText())) ||
    descendantsOfKind(n, SyntaxKind.Identifier).some((id) => own.includes(id.getText()));
  if (reads(c)) return undefined;
  return c;
}

/**
 * The function a construct rewritten as source is re-parsed in (a switch's pass, a tested loop): a
 * generator, or async, as the construct's own `yield` and `await` need, so they parse as written.
 */
/** How many synthetic files each lift's project has. */
const syntheticFiles = new WeakMap<Project, number>();

/**
 * A rewrite's source, parsed as a new file of the lift's project under a name no other file of it
 * has. A closure is lifted by its own lifter, whose counters start again: a name taken from them
 * would overwrite its parent's rewrite, and ts-morph forgets the nodes the parent is still lifting.
 */
function syntheticFile(near: Node, prefix: string, source: string): SourceFile {
  const project = near.getSourceFile().getProject();
  const n = syntheticFiles.get(project) ?? 0;
  syntheticFiles.set(project, n + 1);
  return project.createSourceFile(`${prefix}${n}.ts`, source);
}

function syntheticFunction(node: Node): string {
  const own = (n: Node): boolean => !isInsideNestedFunction(n, node);
  const yields = descendantsOfKind(node, SyntaxKind.YieldExpression).some(own);
  const awaits =
    descendantsOfKind(node, SyntaxKind.AwaitExpression).some(own) ||
    descendantsOfKind(node, SyntaxKind.ForOfStatement).some((f) => own(f) && f.isAwaited());
  return `${awaits ? "async " : ""}function${yields ? "*" : ""}`;
}

/** Whether a constructor's `super(..)` call is in a try statement's block. */
function superInTry(ctor: Node): boolean {
  return descendantsOfKind(ctor, SyntaxKind.CallExpression).some(
    (c) =>
      Node.isSuperExpression(c.getExpression()) &&
      receiverOwner(c) === ctor &&
      c.getAncestors().some((a) => Node.isTryStatement(a) && !isInsideNestedFunction(a, ctor)),
  );
}

/** Whether a constructor makes an arrow that reads `this` before its first `super(..)` call. */
function arrowReadsThisBeforeSuper(ctor: Node): boolean {
  const superCall = descendantsOfKind(ctor, SyntaxKind.CallExpression).find(
    (c) => Node.isSuperExpression(c.getExpression()) && receiverOwner(c) === ctor,
  );
  if (superCall === undefined) return false;
  return descendantsOfKind(ctor, SyntaxKind.ArrowFunction).some(
    (arrow) =>
      arrow.getStart() < superCall.getStart() &&
      receiverOwner(arrow) === ctor &&
      descendantsOfKind(arrow, SyntaxKind.ThisKeyword).some((t) => receiverOwner(t) === ctor),
  );
}

/** For `if (..) break;` (or with the break in a block), the break; undefined for anything else. */
function guardBreak(st: Node | undefined): Node | undefined {
  if (st === undefined || !Node.isIfStatement(st) || st.getElseStatement() !== undefined)
    return undefined;
  const then = st.getThenStatement();
  const inner =
    Node.isBlock(then) && then.getStatements().length === 1 ? then.getStatements()[0] : then;
  return inner !== undefined && Node.isBreakStatement(inner) && inner.getLabel() === undefined
    ? inner
    : undefined;
}

/**
 * An iterating loop's last statement when it is the same `if (!(c)) break;` as its first: the
 * written condition, tested again after the pass. Its break, or undefined.
 */
function trailingIterateGuard(loop: Node): Node | undefined {
  const body = (loop as import("ts-morph").ForOfStatement).getStatement();
  if (!Node.isBlock(body)) return undefined;
  const statements = body.getStatements();
  if (statements.length < 2) return undefined;
  const first = statements[0] as Node;
  const last = statements[statements.length - 1] as Node;
  if (guardBreak(first) === undefined) return undefined;
  const brk = guardBreak(last);
  if (brk === undefined) return undefined;
  const text = (st: Node): string =>
    (st as import("ts-morph").IfStatement).getExpression().getText();
  return text(first) === text(last) ? brk : undefined;
}

/** The jumps of a loop that leave it or end its iteration: its own breaks and continues, and its returns. */
function loopJumpsOf(loop: Node): Node[] {
  // (Asked of one loop for each statement in it: found once per loop.)
  const cached = LOOP_JUMPS.get(loop.compilerNode);
  if (cached !== undefined) return cached;
  const found = findLoopJumps(loop);
  LOOP_JUMPS.set(loop.compilerNode, found);
  return found;
}
const LOOP_JUMPS = new WeakMap<object, Node[]>();

function findLoopJumps(loop: Node): Node[] {
  const own = (
    j: import("ts-morph").BreakStatement | import("ts-morph").ContinueStatement,
  ): boolean => {
    if (Node.isBreakStatement(j)) return breakTarget(j) === loop;
    for (let p: Node | undefined = j.getParent(); p !== undefined; p = p.getParent())
      if (isLoopStatement(p)) return p === loop;
    return false;
  };
  return [
    ...descendantsOfKind(loop, SyntaxKind.BreakStatement).filter(
      (b) => b.getLabel() === undefined && own(b),
    ),
    ...descendantsOfKind(loop, SyntaxKind.ContinueStatement).filter(
      (c) => c.getLabel() === undefined && own(c),
    ),
    ...descendantsOfKind(loop, SyntaxKind.ReturnStatement).filter(
      (r) => !isInsideNestedFunction(r, loop),
    ),
    // A throw ends its path; one inside an inner loop is that loop's, and one inside a try is inside
    // the closures the try lowers to (#1330).
    ...descendantsOfKind(loop, SyntaxKind.ThrowStatement).filter((t) => {
      if (isInsideNestedFunction(t, loop) || outermostTry(t, loop) !== undefined) return false;
      for (let p: Node | undefined = t.getParent(); p !== undefined; p = p.getParent())
        if (isLoopStatement(p)) return p === loop;
      return false;
    }),
  ];
}

function hasOwnBreak(loop: Node): boolean {
  return loopJumpsOf(loop).some((j) => Node.isBreakStatement(j));
}

function loopReturns(loop: Node): boolean {
  return loopJumpsOf(loop).some((j) => Node.isReturnStatement(j));
}

/** Whether a statement holds a jump of `loop` (outside nested functions). */
function containsLoopJump(stmt: Node, loop: Node): boolean {
  const jumps = new Set(loopJumpsOf(loop).map((j) => j.compilerNode));
  return stmt.getDescendants().some((d) => jumps.has(d.compilerNode));
}

/**
 * A try statement's blocks, the function's own names they declare with `var`, and whether they await:
 * what Lifter.lowerTry needs. Undefined when it cannot be lowered: a var that is not a plain name, a
 * yield, or a break or continue that leaves the statement.
 */
type TryShape = NonNullable<ReturnType<typeof computeTryShape>>;
const tryShapeCache = new WeakMap<ts.Node, TryShape | null>();

/** tryShape, memoized: it is asked again for each return inside the try (containsDirectReturn). */
function tryShape(t: import("ts-morph").TryStatement): TryShape | undefined {
  const known = tryShapeCache.get(t.compilerNode);
  if (known !== undefined) return known ?? undefined;
  const shape = computeTryShape(t);
  tryShapeCache.set(t.compilerNode, shape ?? null);
  return shape;
}

function computeTryShape(t: import("ts-morph").TryStatement):
  | {
      parts: import("ts-morph").Block[];
      vars: string[];
      awaits: boolean;
      yields: boolean;
      leaves: Node[];
    }
  | undefined {
  const leaves: Node[] = [];
  // The function the try is in: a yield inside moves into a generator closure, delegated to.
  const owner = t.getAncestors().find((a) => isFunctionLikeNode(a));
  const generator =
    owner !== undefined &&
    (Node.isFunctionDeclaration(owner) ||
      Node.isFunctionExpression(owner) ||
      Node.isMethodDeclaration(owner)) &&
    owner.isGenerator();
  let yields = false;
  const handler = t.getCatchClause();
  const finalizer = t.getFinallyBlock();
  const parts = [
    t.getTryBlock(),
    ...(handler !== undefined ? [handler.getBlock()] : []),
    ...(finalizer !== undefined ? [finalizer] : []),
  ];
  const vars: string[] = [];
  let awaits = false;
  for (const part of parts) {
    const own = (n: Node): boolean => !isInsideNestedFunction(n, part);
    for (const list of descendantsOfKind(part, SyntaxKind.VariableDeclarationList)) {
      if (!own(list) || list.getDeclarationKind() !== "var") continue;
      // A var belongs to the function: only a plain name can be declared there instead.
      const header = list.getParent();
      if (Node.isForInStatement(header) || Node.isForOfStatement(header)) return undefined;
      for (const d of list.getDeclarations()) {
        if (!Node.isIdentifier(d.getNameNode())) return undefined;
        if (!vars.includes(d.getName())) vars.push(d.getName());
      }
    }
    // A yield moves into a generator closure, delegated to with yield* (#1330); an await moves into
    // an async one. A generator closure is a function: it does not see the receiver or arguments.
    // The receiver is passed in by name (lowerTry); `super` and `arguments` are not.
    if (descendantsOfKind(part, SyntaxKind.YieldExpression).some(own)) {
      if (!generator) return undefined;
      const usesOwn = descendantsOfKind(part, SyntaxKind.SuperKeyword).some(
        (k) => receiverOwner(k) === owner,
      );
      const readsArguments = descendantsOfKind(part, SyntaxKind.Identifier).some(
        (id) => id.getText() === "arguments" && receiverOwner(id) === owner,
      );
      if (usesOwn || readsArguments) return undefined;
      yields = true;
    }
    if (descendantsOfKind(part, SyntaxKind.AwaitExpression).some(own)) awaits = true;
    if (descendantsOfKind(part, SyntaxKind.ForOfStatement).some((f) => own(f) && f.isAwaited()))
      awaits = true;
    const inside = (target: Node | undefined): boolean =>
      target?.getAncestors().some((a) => a.compilerNode === part.compilerNode) === true;
    for (const j of [
      ...descendantsOfKind(part, SyntaxKind.BreakStatement),
      ...descendantsOfKind(part, SyntaxKind.ContinueStatement),
    ]) {
      if (!own(j)) continue;
      if (j.getLabel() !== undefined) return undefined;
      const target = Node.isBreakStatement(j)
        ? breakTarget(j)
        : j.getAncestors().find((a) => isLoopStatement(a));
      if (inside(target)) continue;
      // One that leaves the statement for the loop around it is a completion of the closure, done
      // after the call (#1330); not from a finally, whose completion the primitive does not keep.
      if (target === undefined || !isLoopStatement(target) || part === finalizer) return undefined;
      leaves.push(j);
    }
  }
  return { parts, vars, awaits, yields, leaves };
}

/** Whether a loop statement is between a node and `boundary`. */
function insideLoop(node: Node, boundary: Node): boolean {
  for (
    let p = node.getParent();
    p !== undefined && p.compilerNode !== boundary.compilerNode;
    p = p.getParent()
  )
    if (isLoopStatement(p)) return true;
  return false;
}

/** The outermost try statement between a node and `boundary`, if any. */
function outermostTry(node: Node, boundary: Node): import("ts-morph").TryStatement | undefined {
  let found: import("ts-morph").TryStatement | undefined;
  for (
    let p = node.getParent();
    p !== undefined && p.compilerNode !== boundary.compilerNode;
    p = p.getParent()
  )
    if (Node.isTryStatement(p)) found = p;
  return found;
}

/**
 * Whether a loop's jumps can be lifted as exits: none labelled, none inside a nested loop or a switch
 * of the loop that could not take them, no throw, and a block holding a jump declares no name the
 * rest of the body could read.
 */
function jumpsSupported(loop: Node): boolean {
  if (!isLoopStatement(loop)) return false;
  const labelled = [
    ...descendantsOfKind(loop, SyntaxKind.BreakStatement),
    ...descendantsOfKind(loop, SyntaxKind.ContinueStatement),
  ].some((j) => j.getLabel() !== undefined && !isInsideNestedFunction(j, loop));
  if (labelled) return false;
  // Every loop statement has a body statement.
  const body = (loop as import("ts-morph").WhileStatement).getStatement();
  for (const j of loopJumpsOf(loop)) {
    // A jump inside a try is the one after the call the try lowers to (#1330): it is written where
    // the try is.
    const t = outermostTry(j, body);
    if (t !== undefined && tryShape(t) === undefined) return false;
    for (
      let p: Node | undefined = t !== undefined ? t.getParent() : j.getParent();
      p !== undefined && p.compilerNode !== body.compilerNode;
      p = p.getParent()
    ) {
      // A jump inside an inner loop, or a try or label of the body, is not one this lifts; nor
      // one inside a switch, unless it is a return and the switch is the chain of ifs it lowers to
      // (#1330): a return leaves the function wherever it is written.
      // A continue in a switch nearest to it is the flag the switch's pass sets (#1330); so is a
      // return, when the switch is a pass (#1368). A continue that ends an arm of the chain of ifs
      // is the loop's (#1368).
      const nearest = breakTarget(j)?.compilerNode === p.compilerNode;
      // A throw ends its path wherever it is: in a switch that lowers, either way, it stays a throw
      // (#1292).
      const switchLeaves =
        Node.isSwitchStatement(p) &&
        ((Node.isThrowStatement(j) && !opaqueSwitch(p)) ||
          ((Node.isContinueStatement(j) || Node.isReturnStatement(j)) &&
            (switchArms(p) !== undefined
              ? Node.isReturnStatement(j) || nearest
              : nearest && switchPassShape(p) !== undefined)));
      if (
        isLoopStatement(p) ||
        (Node.isSwitchStatement(p) && !switchLeaves) ||
        Node.isTryStatement(p) ||
        Node.isLabeledStatement(p)
      )
        return false;
    }
  }
  return true;
}

/** The env name of the receiver (not a valid source name). */
const THIS = "%this";

/**
 * The prefix of the names the iterator protocol is lifted with (openIterator): private to it, so
 * none is a program's own, nor any module's result.
 */
export const ITERATOR_PREFIX = "__yk";
/** A function's `arguments`, as a name an arrow captures (#1330). */
const ARGUMENTS = "%arguments";
/** The heap token (#1285): the last heap operation on the path, or the start. */
const HEAP = "%heap";
/** The platform primitive a try statement is a call of (#1276); see runtime.ts. */
/** The ifs on one path that may each take the rest of the function on both sides (#1444). */
const MAX_TAIL_COPIES = 4;
/** The longest rest of a function (in characters) an if takes on both sides (canTakeTail). */
const TAIL_COPY_SIZE = 4000;

const TRY_PRIMITIVE = "__yakccTry";
const ASYNC_TRY_PRIMITIVE = "__yakccTryAsync";
const GEN_TRY_PRIMITIVE = "__yakccTryGen";
const ASYNC_GEN_TRY_PRIMITIVE = "__yakccTryAsyncGen";
const OBJECT_REST_PRIMITIVE = "__yakccObjectRest";
const RUNTIME_PRIMITIVES = new Set([
  OBJECT_REST_PRIMITIVE,
  TRY_PRIMITIVE,
  ASYNC_TRY_PRIMITIVE,
  GEN_TRY_PRIMITIVE,
  ASYNC_GEN_TRY_PRIMITIVE,
]);

/**
 * Whether a parameter is declared a primitive (#1370): its type is one (primitiveType), or a
 * lowering marked it so (PRIMITIVE_COMMENT). A rest parameter is an array.
 */
export function declaredPrimitive(param: import("ts-morph").ParameterDeclaration): boolean {
  if (param.isRestParameter()) return false;
  return (
    primitiveType(param.getTypeNode()) ||
    param
      .getNameNode()
      .getTrailingCommentRanges()
      .some((c) => c.getText() === PRIMITIVE_COMMENT)
  );
}

/**
 * Whether a name read is a parameter declared a primitive (declaredPrimitive) that nothing assigns:
 * the nearest declaration of the name, in the scopes around the read, is that parameter.
 */
function primitiveParameter(id: Node): boolean {
  const cached = primitiveParameterCache.get(id.compilerNode);
  if (cached !== undefined) return cached;
  // TypeScript's binder resolves the name to its declaration (no type checking is involved).
  const decl = id.getSymbol()?.getDeclarations()[0];
  const result =
    decl !== undefined &&
    Node.isParameterDeclaration(decl) &&
    Node.isIdentifier(decl.getNameNode()) &&
    declaredPrimitive(decl) &&
    !assignmentTargets(decl.getParentOrThrow()).some(
      (t) => Node.isIdentifier(t) && t.getSymbol() === decl.getSymbol(),
    );
  primitiveParameterCache.set(id.compilerNode, result);
  return result;
}

const primitiveParameterCache = new WeakMap<object, boolean>();

/**
 * Whether a declared type is certainly a primitive no operator converts by calling code, and not a
 * BigInt or a Symbol (which an operator mixed with a Number throws on): `number`, `string`,
 * `boolean`, their literal and template literal types, `null`, `undefined`, and unions of those.
 */
function primitiveType(t: Node | undefined): boolean {
  if (t === undefined) return false;
  if (Node.isParenthesizedTypeNode(t)) return primitiveType(t.getTypeNode());
  if (Node.isUnionTypeNode(t)) return t.getTypeNodes().every(primitiveType);
  if (Node.isLiteralTypeNode(t)) {
    const l = t.getLiteral();
    // `-1` is a number; `1n` and `-1n` are BigInts.
    if (Node.isPrefixUnaryExpression(l)) return Node.isNumericLiteral(l.getOperand());
    return !Node.isBigIntLiteral(l);
  }
  if (Node.isTemplateLiteralTypeNode(t)) return true;
  return [
    SyntaxKind.NumberKeyword,
    SyntaxKind.StringKeyword,
    SyntaxKind.BooleanKeyword,
    SyntaxKind.UndefinedKeyword,
    SyntaxKind.NullKeyword,
  ].includes(t.getKind());
}

/** Binary operator tokens that convert their operands (TO_PRIMITIVE_OPERATIONS, as syntax). */
const TO_PRIMITIVE_TOKENS = new Set([
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.CaretToken,
]);

/**
 * Whether an expression is certainly a primitive by its syntax alone, and not a BigInt (which a
 * Number operand would throw on): a number, string, boolean or null literal, `undefined`, `typeof`,
 * `void`, `!`, or an operator over such operands. A name is not: it may hold an object.
 */
function syntacticallyPrimitive(e: Node): boolean {
  if (Node.isParenthesizedExpression(e)) return syntacticallyPrimitive(e.getExpression());
  if (
    Node.isNumericLiteral(e) ||
    Node.isStringLiteral(e) ||
    Node.isNoSubstitutionTemplateLiteral(e) ||
    Node.isTrueLiteral(e) ||
    Node.isFalseLiteral(e) ||
    Node.isNullLiteral(e) ||
    Node.isTypeOfExpression(e) ||
    Node.isVoidExpression(e)
  )
    return true;
  if (Node.isIdentifier(e)) return e.getText() === "undefined" || primitiveParameter(e);
  if (Node.isPrefixUnaryExpression(e)) {
    const t = e.getOperatorToken();
    if (t === SyntaxKind.ExclamationToken) return true;
    if (t === SyntaxKind.PlusPlusToken || t === SyntaxKind.MinusMinusToken) return false;
    return syntacticallyPrimitive(e.getOperand());
  }
  if (Node.isBinaryExpression(e)) {
    const k = e.getOperatorToken().getKind();
    if (TO_PRIMITIVE_TOKENS.has(k))
      return syntacticallyPrimitive(e.getLeft()) && syntacticallyPrimitive(e.getRight());
    if (k === SyntaxKind.EqualsEqualsEqualsToken || k === SyntaxKind.ExclamationEqualsEqualsToken)
      return true;
    return false;
  }
  if (Node.isTemplateExpression(e))
    return e.getTemplateSpans().every((sp) => syntacticallyPrimitive(sp.getExpression()));
  return false;
}

/**
 * Whether an expression may run user code or throw by converting an operand (#1370): an operator
 * of TO_PRIMITIVE_TOKENS, a unary `+`, `-` or `~`, or a template's substitution, on an operand that
 * is not syntactically a primitive. `in` and `instanceof` throw on operands of the wrong kind, and
 * `instanceof` calls `Symbol.hasInstance`.
 */
function convertsOperand(n: Node): boolean {
  if (Node.isBinaryExpression(n)) {
    const k = n.getOperatorToken().getKind();
    if (k === SyntaxKind.InKeyword || k === SyntaxKind.InstanceOfKeyword) return true;
    if (TO_PRIMITIVE_TOKENS.has(k))
      return !syntacticallyPrimitive(n.getLeft()) || !syntacticallyPrimitive(n.getRight());
  }
  if (Node.isPrefixUnaryExpression(n)) {
    const t = n.getOperatorToken();
    if (t === SyntaxKind.PlusToken || t === SyntaxKind.MinusToken || t === SyntaxKind.TildeToken)
      return !syntacticallyPrimitive(n.getOperand());
  }
  if (Node.isTemplateExpression(n))
    return n.getTemplateSpans().some((sp) => !syntacticallyPrimitive(sp.getExpression()));
  return false;
}

const HEAP_SYNTAX = new Set([
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.ElementAccessExpression,
  SyntaxKind.DeleteExpression,
  SyntaxKind.SpreadElement,
  SyntaxKind.SpreadAssignment,
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.TaggedTemplateExpression,
  SyntaxKind.AwaitExpression,
  SyntaxKind.YieldExpression,
  SyntaxKind.TryStatement,
  SyntaxKind.SwitchStatement,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
  SyntaxKind.LabeledStatement,
  SyntaxKind.WithStatement,
  SyntaxKind.ObjectBindingPattern,
  SyntaxKind.ArrayBindingPattern,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.ForStatement,
]);

/** Whether code may run a heap operation: a loop over it carries the heap token. */
function touchesHeap(node: Node): boolean {
  // The node itself too (#1368): a loop condition that is a call, `while (p())`, ran its call each
  // pass with no order between passes, where `while ((p()))` had one.
  if (heapSyntax(node.compilerNode, node.getSourceFile()) || convertsOperand(node)) return true;
  let found = false;
  const sf = node.getSourceFile();
  forEachCompilerDescendant(node.compilerNode, (d) => {
    if (!found && heapSyntax(d, sf)) found = true;
  });
  // An operand's conversion may call user code, so it is ordered as a call is (#1370).
  return found || node.getDescendants().some(convertsOperand);
}

/**
 * Whether a node is syntax that is a heap operation, or may lift to one. A switch that is a chain of
 * ifs (switchArms) is not: it lifts to its tests and arms, and its TypeScript form has no switch, so
 * a loop holding it lifted again carried no heap token where it had one (#1517).
 */
function heapSyntax(n: ts.Node, sf: SourceFile): boolean {
  if (!HEAP_SYNTAX.has(n.kind)) return false;
  if (n.kind !== SyntaxKind.SwitchStatement) return true;
  return switchArms(wrappedNode(sf, n) as import("ts-morph").SwitchStatement) === undefined;
}

/** The function whose `this` a node sees: its nearest enclosing function that is not an arrow. */
/**
 * The function a lowered try statement was in, by the synthetic `__try` wrapper its blocks are
 * lifted in (Lifter.lowerTry, #2128).
 */
const loweredTryOwner = new WeakMap<object, Node>();

/** A keyword's owner (receiverOwner), seen through the wrappers of lowered try statements. */
function ownerThroughTries(node: Node): Node | undefined {
  let owner = receiverOwner(node);
  while (owner !== undefined && loweredTryOwner.has(owner.compilerNode))
    owner = loweredTryOwner.get(owner.compilerNode);
  return owner;
}

function receiverOwner(node: Node): Node | undefined {
  for (let p = node.getParent(); p !== undefined; p = p.getParent()) {
    if (
      Node.isFunctionDeclaration(p) ||
      Node.isFunctionExpression(p) ||
      Node.isMethodDeclaration(p) ||
      Node.isConstructorDeclaration(p) ||
      Node.isGetAccessorDeclaration(p) ||
      Node.isSetAccessorDeclaration(p) ||
      Node.isClassDeclaration(p) ||
      Node.isClassExpression(p)
    ) {
      return p;
    }
  }
  return undefined;
}

/** Names of the return state (not valid source names, so they never clash with a binding). */
const RETURN_DONE = "%returned";
const RETURN_VALUE = "%returnValue";

/** The statements of an `if`'s two sides, once the rest of its statement list is placed on a side. */
interface IfSides {
  readonly whenTrue: readonly Node[];
  readonly whenFalse: readonly Node[];
}

/** True when every path through the node reaches a return or a throw. Loops and switches are not followed. */
function alwaysReturns(node: Node): boolean {
  if (Node.isReturnStatement(node) || Node.isThrowStatement(node)) return true;
  if (Node.isBlock(node)) return node.getStatements().some(alwaysReturns);
  if (Node.isIfStatement(node)) {
    const elseNode = node.getElseStatement();
    return (
      elseNode !== undefined && alwaysReturns(node.getThenStatement()) && alwaysReturns(elseNode)
    );
  }
  // A switch with a default, no break of its own, and every clause with statements ending in an
  // exit: every value reaches a clause that exits (an empty clause falls into the next), so the
  // statement after it never runs (#1330: cjs-module-lexer's nested switches on characters).
  if (Node.isSwitchStatement(node)) {
    const clauses = node.getCaseBlock().getClauses();
    const last = clauses[clauses.length - 1];
    return (
      clauses.some((c) => Node.isDefaultClause(c)) &&
      last !== undefined &&
      last.getStatements().length > 0 &&
      clauses.every(
        (c) => c.getStatements().length === 0 || c.getStatements().some(alwaysReturns),
      ) &&
      !descendantsOfKind(node, SyntaxKind.BreakStatement).some(
        (b) => b.getLabel() === undefined && breakTarget(b) === node,
      )
    );
  }
  return false;
}

/** True when the node has a return that is not inside a nested function, loop, switch or try. */
/**
 * How many ifs in a statement, outside nested functions, exit on some paths with both sides going
 * on: each takes the rest of the function on both of its sides (canTakeTail). Memoized per node.
 */
function twiceTakers(node: Node, itself = false): number {
  if (itself) {
    if (!Node.isIfStatement(node) || !containsExitOrLoopReturn(node)) return 0;
    const elseNode = node.getElseStatement();
    return !alwaysReturns(node.getThenStatement()) &&
      !(elseNode !== undefined && alwaysReturns(elseNode))
      ? 1
      : 0;
  }
  const known = twiceTakersCache.get(node.compilerNode);
  if (known !== undefined) return known;
  let n = 0;
  for (const st of [node, ...descendantsOfKind(node, SyntaxKind.IfStatement)]) {
    if (!Node.isIfStatement(st) || (st !== node && isInsideNestedFunction(st, node))) continue;
    if (!containsExitOrLoopReturn(st)) continue;
    const elseNode = st.getElseStatement();
    if (
      !alwaysReturns(st.getThenStatement()) &&
      !(elseNode !== undefined && alwaysReturns(elseNode))
    )
      n++;
  }
  twiceTakersCache.set(node.compilerNode, n);
  return n;
}
const twiceTakersCache = new WeakMap<ts.Node, number>();

function containsDirectReturn(node: Node): boolean {
  // A try that lowers to its call (lowerTry) returns as the statements after the call do, so its
  // returns are the statement's own: an if around it returns on some path (test262).
  return descendantsOfKind(node, SyntaxKind.ReturnStatement).some(
    (ret) => !insideOpaque(ret, node, true),
  );
}

/** True when the node has a return or a throw that is not inside a nested function, loop, switch or try. */
function containsDirectExit(node: Node): boolean {
  // Asked of the same statements many times (each list position, each tail): memoized per node.
  const key = node.compilerNode;
  const known = exitCache.get(key);
  if (known !== undefined) return known;
  const result =
    containsDirectReturn(node) ||
    descendantsOfKind(node, SyntaxKind.ThrowStatement).some((t) => !insideOpaque(t, node));
  exitCache.set(key, result);
  return result;
}

/** Whether a statement's exits are all throws: no return of its own, and no loop in it that returns. */
function throwsOnly(node: Node): boolean {
  return (
    containsExitOrLoopReturn(node) &&
    !containsDirectReturn(node) &&
    ![...node.getDescendants()].some(
      (d) => isLoopStatement(d) && !insideOpaqueNonLoop(d, node) && loopReturns(d),
    )
  );
}

/** Whether a statement holds a loop that returns (outside nested functions, tries and switches). */
function holdsReturningLoop(node: Node): boolean {
  return [...node.getDescendants()].some(
    (d) => isLoopStatement(d) && !insideOpaqueNonLoop(d, node) && loopReturns(d),
  );
}

/**
 * Whether a statement exits on some path, by a direct exit or by a return from a loop inside it:
 * a loop that returns lifts with the rest of the function after it (#1276).
 */
/** Whether a loop below `node`, outside nested functions, tries and armless switches, returns. */
function containsLoopReturn(node: Node): boolean {
  return nodesOfKinds(node, LOOP_KINDS)
    .filter((d) => d.compilerNode !== node.compilerNode && !insideOpaqueNonLoop(d, node))
    .some((l) => loopReturns(l));
}

function containsExitOrLoopReturn(node: Node): boolean {
  if (containsDirectExit(node)) return true;
  const loops = nodesOfKinds(node, LOOP_KINDS).filter(
    (d) => d.compilerNode !== node.compilerNode && !insideOpaqueNonLoop(d, node),
  );
  return loops.some((l) => loopReturns(l));
}

/** Whether a node lies inside a nested function, a try, or a switch with no arms, below `root`. */
function insideOpaqueNonLoop(n: Node, root: Node): boolean {
  for (
    let p = n.getParent();
    p !== undefined && p.compilerNode !== root.compilerNode;
    p = p.getParent()
  ) {
    if (
      isFunctionLikeNode(p) ||
      (Node.isSwitchStatement(p) && opaqueSwitch(p)) ||
      Node.isTryStatement(p)
    )
      return true;
  }
  return false;
}

const exitCache = new WeakMap<object, boolean>();
const readNamesCache = new WeakMap<object, string[]>();
const switchArmsCache = new WeakMap<object, SwitchArm[] | null>();
const assignmentTargetsCache = new WeakMap<object, Node[]>();
const closureLocalsCache = new WeakMap<object, Set<string>>();
const identifiersCache = new WeakMap<object, readonly Identifier[]>();
const targetIndexCache = new WeakMap<
  object,
  { readonly byName: ReadonlyMap<string, readonly Node[]>; readonly patterns: readonly Node[] }
>();

/** A file's assignment targets: its plain names by name, and its destructurings (#1361). */
function targetIndexOf(sf: Node): {
  readonly byName: ReadonlyMap<string, readonly Node[]>;
  readonly patterns: readonly Node[];
} {
  const cached = targetIndexCache.get(sf.compilerNode);
  if (cached !== undefined) return cached;
  const byName = new Map<string, Node[]>();
  const patterns: Node[] = [];
  for (const t of assignmentTargets(sf)) {
    if (Node.isIdentifier(t)) {
      const list = byName.get(t.getText());
      if (list === undefined) byName.set(t.getText(), [t]);
      else list.push(t);
    } else if (Node.isArrayLiteralExpression(t) || Node.isObjectLiteralExpression(t))
      patterns.push(t);
  }
  const index = { byName, patterns };
  targetIndexCache.set(sf.compilerNode, index);
  return index;
}

/** Whether `node` is under `scope` in their tree: its range is inside the scope's (ranges nest). */
function holds(scope: Node, node: Node): boolean {
  return (
    node.compilerNode !== scope.compilerNode &&
    scope.compilerNode.pos <= node.compilerNode.pos &&
    node.compilerNode.end <= scope.compilerNode.end
  );
}

const receiverKeywordsCache = new WeakMap<
  object,
  { readonly thises: readonly Node[]; readonly supers: readonly Node[] }
>();

/**
 * The `this` and `super` keywords under a closure, read from the compiler's nodes and memoized per
 * node (#1361): ts-morph's getDescendantsOfKind made every token of the closure to find them.
 */
function receiverKeywordsIn(fn: Node): {
  readonly thises: readonly Node[];
  readonly supers: readonly Node[];
} {
  const cached = receiverKeywordsCache.get(fn.compilerNode);
  if (cached !== undefined) return cached;
  const sf = fn.getSourceFile();
  const thises: Node[] = [];
  const supers: Node[] = [];
  forEachCompilerDescendant(fn.compilerNode, (d) => {
    if (d.kind === SyntaxKind.ThisKeyword) thises.push(wrappedNode(sf, d));
    else if (d.kind === SyntaxKind.SuperKeyword) supers.push(wrappedNode(sf, d));
  });
  const found = { thises, supers };
  receiverKeywordsCache.set(fn.compilerNode, found);
  return found;
}

/**
 * The identifiers under a closure, read from the compiler's nodes and memoized per node (#1361): each
 * scope around the closure asks again, and so does its own lift.
 */
function identifiersIn(fn: Node): readonly Identifier[] {
  const cached = identifiersCache.get(fn.compilerNode);
  if (cached !== undefined) return cached;
  const sf = fn.getSourceFile();
  const ids: Identifier[] = [];
  forEachCompilerDescendant(fn.compilerNode, (d) => {
    if (d.kind === SyntaxKind.Identifier) ids.push(wrappedNode(sf, d) as Identifier);
  });
  identifiersCache.set(fn.compilerNode, ids);
  return ids;
}

function insideOpaque(ret: Node, root: Node, loweredTries = false): boolean {
  for (
    let p = ret.getParent();
    p !== undefined && p.compilerNode !== root.compilerNode;
    p = p.getParent()
  ) {
    if (
      // Any function: a method's or an accessor's return is its own (#1292), as a function's is.
      isFunctionLikeNode(p) ||
      Node.isClassStaticBlockDeclaration(p) ||
      Node.isForStatement(p) ||
      Node.isForOfStatement(p) ||
      Node.isForInStatement(p) ||
      Node.isWhileStatement(p) ||
      Node.isDoStatement(p) ||
      (Node.isSwitchStatement(p) && opaqueSwitch(p)) ||
      (Node.isTryStatement(p) && !(loweredTries && tryShape(p) !== undefined))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Names `var` declares inside nested blocks of a body (not at its top level, and not inside a
 * nested function or class): the names hoisting binds at the body's start.
 */
function nestedVarNames(body: Node, onlyInLoops = false): string[] {
  const names: string[] = [];
  const topLevel = new Set<ts.Node>(
    (Node.isBlock(body) || Node.isSourceFile(body) ? body.getStatements() : []).map(
      (st) => st.compilerNode,
    ),
  );
  const sf = body.getSourceFile();
  const add = (list: VariableDeclarationList): void => {
    for (const decl of list.getDeclarations())
      for (const n of patternNames(decl.getNameNode())) if (!names.includes(n)) names.push(n);
  };
  // Walked on the compiler's nodes, into only the nodes a statement can be under, wrapping only the
  // statements it keeps: wrapping every child and token was most of a hoist (validator's
  // `csCzCheck`, 2.6 s of its emit's lifts). A try's own lowering carries the names its blocks
  // declare out of them (#1276). A `var` is a statement, and none is inside an expression but in a
  // function or class, which are skipped: an expression is not walked (#1370: a comma expression of
  // thousands of operands, nested that deep, overflowed the stack).
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, (child) => {
      if (
        child.kind === SyntaxKind.VariableStatement &&
        !topLevel.has(child) &&
        ((child as ts.VariableStatement).declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
        (inLoop || !onlyInLoops)
      )
        add((wrappedNode(sf, child) as VariableStatement).getDeclarationList());
      const loop = LOOP_KINDS.has(child.kind);
      // A loop header's `var` inside another loop (#1370): the outer loop carries it, so a read
      // after that loop sees it. One outside any loop is bound by its own loop's lowering.
      if (
        loop &&
        child.kind !== SyntaxKind.WhileStatement &&
        child.kind !== SyntaxKind.DoStatement &&
        inLoop
      ) {
        const init = (child as ts.ForStatement | ts.ForInStatement | ts.ForOfStatement).initializer;
        if (
          init !== undefined &&
          ts.isVariableDeclarationList(init) &&
          (init.flags & ts.NodeFlags.BlockScoped) === 0
        )
          add(wrappedNode(sf, init) as VariableDeclarationList);
      }
      if (!STATEMENT_HOLDERS.has(child.kind)) return;
      const was = inLoop;
      if (loop) inLoop = true;
      visit(child);
      inLoop = was;
    });
  };
  let inLoop = false;
  visit(body.compilerNode);
  return names;
}

/**
 * The nodes a statement can be under without a function, a class, a try or an expression between
 * them (nestedVarNames): a block, a statement with a statement in it, a switch's clauses and a
 * namespace.
 */
const STATEMENT_HOLDERS: ReadonlySet<SyntaxKind> = new Set([
  ...LOOP_KINDS,
  SyntaxKind.Block,
  SyntaxKind.IfStatement,
  SyntaxKind.LabeledStatement,
  SyntaxKind.WithStatement,
  SyntaxKind.SwitchStatement,
  SyntaxKind.CaseBlock,
  SyntaxKind.CaseClause,
  SyntaxKind.DefaultClause,
  SyntaxKind.ModuleDeclaration,
  SyntaxKind.ModuleBlock,
]);

/**
 * The names a `var` declares in the blocks of a try statement of `body` that has a statement other
 * than a block between it and `body` (a loop, a branch, a label), outside nested functions.
 */
function nestedTryVarNames(body: Node): string[] {
  const names: string[] = [];
  const own = (n: Node): boolean => !isInsideNestedFunction(n, body);
  for (const t of descendantsOfKind(body, SyntaxKind.TryStatement)) {
    if (!own(t)) continue;
    let nested = false;
    for (
      let p: Node | undefined = t.getParent();
      p !== undefined && p.compilerNode !== body.compilerNode;
      p = p.getParent()
    )
      if (!Node.isBlock(p)) nested = true;
    if (!nested) continue;
    for (const list of descendantsOfKind(t, SyntaxKind.VariableDeclarationList)) {
      if (!own(list) || list.getDeclarationKind() !== "var") continue;
      for (const d of list.getDeclarations())
        for (const n of patternNames(d.getNameNode())) if (!names.includes(n)) names.push(n);
    }
  }
  return names;
}

/** Whether a node is a comma expression, `a, b`. */
function isCommaExpression(n: Node): n is import("ts-morph").BinaryExpression {
  return Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.CommaToken;
}

/** A class member that is a type only: it computes nothing (#1330). */
function isTypeOnlyMember(m: Node): boolean {
  if (Node.isIndexSignatureDeclaration(m)) return true;
  if (Node.isPropertyDeclaration(m)) return m.hasDeclareKeyword() || m.isAbstract();
  if (Node.isMethodDeclaration(m)) return m.isAbstract() || m.getBody() === undefined;
  return m.getKind() === SyntaxKind.SemicolonClassElement;
}

/**
 * A field initializer as a method body: `{ return (e); }`, `{ return undefined; }` for none, and the
 * arrow's own body for `(() => { body })()` or `(() => e)()`, as the TypeScript lowering writes one.
 */
function initializerBody(init: Node | undefined): string {
  if (init === undefined) return "{ return undefined; }";
  let call: Node = init;
  while (Node.isParenthesizedExpression(call)) call = call.getExpression();
  if (Node.isCallExpression(call) && call.getArguments().length === 0) {
    let callee: Node = call.getExpression();
    while (Node.isParenthesizedExpression(callee)) callee = callee.getExpression();
    if (Node.isArrowFunction(callee) && callee.getParameters().length === 0 && !callee.isAsync()) {
      const body = callee.getBody();
      return Node.isBlock(body) ? body.getText() : `{ return (${body.getText()}); }`;
    }
  }
  return `{ return (${init.getText()}); }`;
}

/** A static block's body, and the arrow's own body when it is only `(() => { body })();`. */
function staticBody(m: import("ts-morph").ClassStaticBlockDeclaration): string {
  const body = m.getBody() as import("ts-morph").Block;
  const statements = body.getStatements();
  const only = statements.length === 1 ? statements[0] : undefined;
  if (only !== undefined && Node.isExpressionStatement(only)) {
    const inner = initializerBody(only.getExpression());
    if (!inner.startsWith("{ return (")) return inner;
  }
  return body.getText();
}
