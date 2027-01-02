// SPDX-License-Identifier: Apache-2.0
// @decision DEC-DUC-TRUST-MODEL-001 (#1284, #1287): the receiving store's checks for a shared
// submission of DUC implementations. A submission is one closed batch; each implementation in it is
// checked in the order the decision gives, cheapest first, and a check runs only when every check
// before it passed:
//   1 decode (size-capped)  2 well-formedness  3 integrity  4 no external code  5 closure
//   6 capabilities  7 types  8 conformance  9 corroboration
// Passing 1-7 admits the pair (spec, identity) as `claimed`; 8 raises it to `conforming`, 9 to
// `corroborated`. A graph that fails its own evidence (8) is refused. A disagreement with another
// stored implementation (9) is recorded against both, and the pair stays `conforming`.
//
// Capabilities (6): a primitive's capability label `c` is admitted by a contract effect that is `c`
// or starts with `c:` (case-insensitive, e.g. "network:api.example.com"). A nondeterministic result
// is admitted by the effect "nondeterministic". A pure contract (no effects) admits neither.

import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { brotliDecompressSync } from "node:zlib";
import {
  type ContractTypes,
  type DeclarationsRecord,
  type SpecYak,
  declarationsRefusal,
  specHash,
  validateSpecYak,
} from "@yakcc/contracts";
import {
  type BaseSet,
  type CSignature,
  C_LIBRARY,
  type DucGraph,
  ECMASCRIPT,
  NODE,
  type StaticDef,
  type StoredLink,
  WEB,
  byMeaning,
  checkSubmission,
  checkVectors,
  contractSignature,
  declaredNamesOf,
  emitTypeScript,
  graphIdentity,
  graphRoot,
  inferTypes,
  isWellFormed,
  libraryReaching,
  linkRaised,
  nondeterministicObservations,
  parseType,
  platformModule,
  primitiveReport,
  printLineForm,
  requireSpecifiers,
  rulesFormatOf,
  underFormatRules,
  unpackGraph,
} from "@yakcc/duc";
import { __yakccTry, __yakccTryAsync, __yakccTryAsyncGen, __yakccTryGen } from "@yakcc/duc/runtime";
import { staticsFromJson } from "./c-unit.js";

/** One input vector and the output the contract requires for it. Values are JSON. */

// The closure check's reasons. Two of them say what the store lacks, not what is wrong with the
// graph: a contract the graph links to that it holds no implementation of, or the graph's base set.
const NOT_CLOSED = "the graph is not closed";
const HOLES = "unlinked or not on the target";
const ABSENT_CONTRACTS = "links to contracts absent";
const UNKNOWN_BASE_SET = "the base set";
const UNKNOWN_BASE_SET_END = "is not one this store knows";

/**
 * Whether a refusal is about the store rather than the graph: closure refused only because the
 * store holds no implementation of a contract the graph links to, or does not know its base set;
 * or decode refused only because the graph's format version is newer than the store reads.
 * The same graph can pass once the store has them (its dependency accepted, the base set added),
 * and nothing about the graph changes meanwhile, since a graph's root commits to the contracts it
 * links to, not to their implementations. A sender keeps such a graph queued and offers it again.
 */
export function refusedForWhatTheStoreLacks(refusal: {
  readonly check: string;
  readonly reason: string;
}): boolean {
  // A graph format newer than the store reads (`unpackGraph`'s "graph format 5 is not one this
  // reads (4)"): a store not yet updated, not a wrong graph (DEC-DUC-FORMAT-001, version 5).
  if (refusal.check === "decode")
    return /graph format \d+ is not one this reads/.test(refusal.reason);
  if (refusal.check !== "closure") return false;
  const r = refusal.reason;
  if (r.startsWith(`${UNKNOWN_BASE_SET} `) && r.endsWith(` ${UNKNOWN_BASE_SET_END}`)) return true;
  return r.startsWith(`${NOT_CLOSED} (${ABSENT_CONTRACTS}: `) && !r.includes(HOLES);
}

/** The names a module provides each of its statements, whatever it declares (#1290). */
const MODULE_OWN = new Set(["require", "exports", "module"]);

/**
 * Whether a refusal is at closure only for names a statement's module record provides (`require`,
 * `exports`, `module`): the record was not checked with the graph (#2306), which a sender can
 * mend by sending them together. A sender offers such a graph once more, not for good.
 */
export function refusedForItsModuleNames(refusal: {
  readonly check: string;
  readonly reason: string;
}): boolean {
  if (refusal.check !== "closure") return false;
  const m = new RegExp(`^${NOT_CLOSED} \\(${HOLES}: ([^;)]*)\\)$`).exec(refusal.reason);
  return m !== null && (m[1] as string).split(", ").every((h) => MODULE_OWN.has(h));
}

export interface ConformanceVector {
  readonly inputs: readonly unknown[];
  readonly output: unknown;
  /**
   * How `inputs` and `output` are written, when not as the graph's own values (#1652): `c`, a raised
   * C, C++ or Rust function's vector against its natively compiled original, as the C front end
   * writes it (an integer in decimal, a float by its bits, a pointer as a seeded buffer, the
   * result with each buffer's hash). A receiver replays only the encodings it reads; the rest leave
   * the implementation unchecked (DEC-DUC-RECEIVE-EVIDENCE-ENCODING-001).
   */
  readonly encoding?: "c";
  /** For the `c` encoding: the function's C signature, as the C front end gives it (its kinds). */
  readonly signature?: CSignature;
}

/** One implementation in a shared submission (DEC-DUC-TRUST-MODEL-001 §1). */
export interface SharedImplementation {
  /** The contract the implementation claims. */
  readonly spec: SpecYak;
  /** The contract's hash, as the submitter computed it. */
  readonly specHash: string;
  readonly formatVersion: number;
  /** The packed structure: brotli-compressed compact encoding. */
  readonly structure: Uint8Array;
  /** The graph identity, as the submitter computed it. */
  readonly identity: string;
  /**
   * The graph's root, as the submitter computed it (#1306): the identity, the links and the format
   * version, committed to. A block's root is computed from it, so the graph cannot be swapped.
   */
  readonly root: string;
  readonly lifterVersion?: number;
  readonly links: readonly StoredLink[];
  readonly evidence: readonly ConformanceVector[];
  /** The target base set the graph's primitives are drawn from. */
  readonly baseSet: { readonly target: string; readonly version: number };
  /**
   * Why the graph, shaved from sloppy-mode source, means something its strict emit does not
   * (#2348), when it does. A receiver keeps it, and its emit refuses the graph: a mark only ever
   * adds a refusal, so it is taken from any sender.
   */
  readonly sloppy?: string;
  /**
   * The id of the module record this graph is a top-level definition of, when no record lists it as
   * a statement: a root's or a callee's own graph, lifted from its typed source, is not its
   * statement's graph (#2306). With that record in the submission, the graph is checked and run as
   * the module's statements are: it reads the names the module provides (its `exports`, `module`,
   * declared and imported names, and `require` where the record resolves every specifier), and
   * nothing else.
   */
  readonly module?: string;
  /**
   * The contract's declarations record (DEC-CONTRACT-DECLARATIONS-001): the declared signature and
   * the type declarations it names. Outside every identity; a receiver checks it against the
   * contract (`declarationsRefusal`) and refuses the implementation when it does not hold.
   */
  readonly declarations?: DeclarationsRecord;
}

/** What the receiving store already holds. */
export interface ReceiverStore {
  /** Contracts the store holds an implementation of. */
  readonly contracts: ReadonlySet<string>;
  /** The stored implementations of a contract, with their evidence. */
  implementationsOf(spec: string): readonly StoredImplementation[];
}

export interface StoredImplementation {
  readonly identity: string;
  readonly graph: DucGraph;
  readonly evidence: readonly ConformanceVector[];
}

export type CheckName =
  | "decode"
  | "well-formed"
  | "integrity"
  | "external-code"
  | "closure"
  | "capabilities"
  | "types"
  | "conformance"
  | "corroboration";

export type TrustLevel = "claimed" | "conforming" | "corroborated";

/** A stored implementation and the checked one compute different outputs for an input. */
export interface Disagreement {
  readonly with: string;
  readonly inputs: readonly unknown[];
  readonly ours: unknown;
  readonly theirs: unknown;
}

export interface ImplementationVerdict {
  readonly specHash: string;
  readonly identity: string;
  /** The trust level reached, when the implementation was not refused. */
  readonly level?: TrustLevel;
  /** The first check the implementation failed, and why. */
  readonly refused?: { readonly check: CheckName; readonly reason: string };
  /**
   * Why the evidence could not be run, when it could not: a name the receiver's context cannot
   * provide (a link to an atom that declares a value rather than computing one, or a platform
   * primitive outside the language's built-ins). The pair then stays `claimed`.
   */
  readonly unchecked?: string;
  readonly disagreements: readonly Disagreement[];
}

export interface SubmissionVerdict {
  /**
   * True when every implementation in the batch was admitted (reached at least `claimed`), and no
   * module's evidence failed.
   */
  readonly accepted: boolean;
  readonly implementations: readonly ImplementationVerdict[];
  /** One per module that has evidence of its own. */
  readonly modules: readonly ModuleVerdict[];
}

/** One statement of a module, in the module's order (#1290). */
export interface ModuleStatement {
  readonly specHash: string;
  readonly identity: string;
  /**
   * "function": a function the module defines under `declares[0]` (none when anonymous).
   * "statement": module statements whose graph observes `declares`, in the graph's order.
   */
  readonly kind: "function" | "statement";
  readonly declares: readonly string[];
  /**
   * A split module's statement (#1958): the module-level names it may read (read wide: a shadowed
   * one counts), and whether running it can have an effect the module's evaluation observes
   * (`none` only when provably not). For emit to keep only what a root reaches.
   */
  readonly reads?: readonly string[];
  readonly effect?: "none" | "some";
  /** The modules it runs by `require`, by specifier: its effects are theirs (#1958). */
  readonly runs?: readonly string[];
  /**
   * Module-level objects whose properties it sets, and nothing else (#1958): the module's own
   * literal objects, or `module.exports`. Kept exactly when what it writes is.
   */
  readonly writes?: readonly string[];
  /**
   * Every name it binds is a value the shave computed (DEC-SHAVE-STATIC-DATA-001): it may run as
   * the file loads rather than at a function's first read of it.
   */
  readonly inert?: boolean;
}

/**
 * A module as the ordered list of its statements (#1290): outside identity, like links. A free
 * name a statement reads is the module's when a statement of the module declares it; `exports` and
 * `module` are the module's own objects; and `require` of a specifier in `requires` is the exports
 * of that module of the submission.
 */
export interface ModuleRecord {
  readonly id: string;
  /**
   * `c-unit`: a raised C, C++ or Rust unit's record (DEC-DUC-C-UNIT-RECORD-001, `c-unit.ts`), with
   * its statics and initializers; not a JavaScript module. Absent: a JavaScript module.
   */
  readonly kind?: "c-unit";
  readonly statics?: Readonly<Record<string, Record<string, unknown>>>;
  readonly initializers?: readonly string[];
  readonly statements: readonly ModuleStatement[];
  /** A relative `require` specifier the statements use, to the id of the module it names. */
  readonly requires?: Readonly<Record<string, string>>;
  /**
   * ESM imports (#1882), in the order the module declares them, which is the order ESM runs the
   * modules in: each local name, the module's id and the name it exports (`default`, or `*` for
   * its namespace). An imported name is the module's, read live from the exporting module.
   */
  readonly imports?: readonly {
    readonly local: string;
    readonly module: string;
    readonly name: string;
  }[];
  /** ESM exports: each exported name, to the local binding it reads or a re-export of another. */
  readonly exports?: Readonly<
    Record<string, string | { readonly module: string; readonly name: string }>
  >;
  /** The modules `export * from` re-exports, in order. */
  readonly exportStar?: readonly string[];
  /**
   * Every module an ES module requests (imports, re-exports and `import "./x.js"`), each at its
   * first request in source order: the order ECMAScript runs them in (#1882). Absent when the shave
   * could not resolve one of them.
   */
  readonly requests?: readonly string[];
  /**
   * A TypeScript module's imports its compiler drops (#2348), which are in neither `imports` nor
   * `requests`: each module and the names, and whether the package's `tsconfig`, its compiled file
   * or the compiler's default (`assumed`) decided it. Informational: nothing here is read.
   */
  readonly importElision?: {
    readonly basis: "tsconfig" | "compiled" | "assumed";
    readonly dropped: readonly { readonly module: string; readonly names: readonly string[] }[];
  };
  /**
   * Evidence for the module as a whole: each vector calls an exported member (`module.exports`
   * itself when `member` is absent) once the module's statements have run.
   */
  readonly evidence?: readonly (ConformanceVector & { readonly member?: string })[];
}

/** The verdict on a module's own evidence. */
export interface ModuleVerdict {
  readonly id: string;
  /** True when every vector of the module's evidence gives its output. */
  readonly conforming: boolean;
  /** The first vector that does not. */
  readonly reason?: string;
  /** Why the module could not run here (its evidence is then unchecked, not wrong). */
  readonly unchecked?: string;
}

export interface ReceiverOptions {
  /** The modules the batch's implementations are statements of (#1290). */
  readonly modules?: readonly ModuleRecord[];
  /** The base sets the receiver knows, by target (default: ECMAScript and Node). */
  readonly baseSets?: readonly BaseSet[];
  /**
   * A fixed cap on a structure's decompressed size, in bytes. Without it the cap is
   * `structureCap`: proportional to the compressed size (DEC-DUC-TRUST-MODEL-001 check 1).
   */
  readonly maxStructureBytes?: number;
  /** The time a single vector may run, in milliseconds (default 1000). */
  readonly vectorTimeoutMs?: number;
}

class Refusal extends Error {
  constructor(
    readonly check: CheckName,
    reason: string,
  ) {
    super(reason);
  }
}

/** A label the lifter gives a construct it summarizes by its text: `Kind#<16 hex>`. */
const OPAQUE = /^[A-Za-z]+#[0-9a-f]{16}$/;

/** Names that run text as code, refused however they are reached (linked or not). */
const CODE_FROM_TEXT = new Set(["eval", "Function"]);

function externalCode(g: DucGraph): string[] {
  const found: string[] = [];
  for (const n of g.nodes) {
    if (n.closure !== undefined) found.push(...externalCode(n.closure));
    else if ((n.kind === "op" || n.kind === "loop") && OPAQUE.test(n.label ?? "")) {
      found.push(n.label ?? "");
    } else if (n.diamond !== undefined && CODE_FROM_TEXT.has(n.diamond.symbol)) {
      found.push(n.diamond.symbol);
    }
  }
  return found;
}

/** The linked references of a graph and its closures: symbol to the contract it is linked to. */
function linksOf(g: DucGraph, into = new Map<string, string>()): Map<string, string> {
  for (const n of g.nodes) {
    if (n.closure !== undefined) linksOf(n.closure, into);
    const d = n.diamond;
    if (d !== undefined && d.reason !== "platform-primitive" && d.spec !== undefined) {
      into.set(d.symbol, d.spec);
    }
  }
  return into;
}

/**
 * Names a module provides its statements (#1290): what its statements declare, its `exports` and
 * `module`, and `require` when every specifier the graph requires is a module of the submission or
 * one the target's platform provides.
 */
/**
 * The names a module record provides a graph checked in its context (#1290, #2306): `exports` and
 * `module`, the names its statements declare and its imports bind, and `require` when every
 * specifier the graph calls it with resolves.
 */
export function moduleProvides(record: ModuleRecord, graph: DucGraph, base: BaseSet): Set<string> {
  const names = new Set<string>(["exports", "module"]);
  for (const st of record.statements) for (const d of st.declares) names.add(d);
  for (const i of record.imports ?? []) names.add(i.local);
  const specs = requireSpecifiers(graph);
  const resolvable = (x: string | null): boolean =>
    x !== null && (record.requires?.[x] !== undefined || platformModule(base, x) !== undefined);
  if (specs.length > 0 && specs.every(resolvable)) names.add("require");
  return names;
}

function admits(effects: readonly string[], capability: string): boolean {
  const c = capability.toLowerCase();
  return effects.some((e) => {
    const x = e.toLowerCase();
    return x === c || x.startsWith(`${c}:`);
  });
}

/** A structure may decompress to this many times its compressed size (a bomb runs at 1000×). */
export const STRUCTURE_EXPANSION = 16;
/** Whatever its compressed size, a structure may decompress to this much. */
export const STRUCTURE_FLOOR_BYTES = 4 * 1024 * 1024;
/** And never to more than this. */
export const STRUCTURE_CEILING_BYTES = 256 * 1024 * 1024;

/**
 * The cap on a structure's decompressed size, before it is parsed: a bomb is a large expansion,
 * so the cap is proportional to what was sent, `max(4 MiB, 16 × compressed)`, at most 256 MiB.
 * A fixed 4 MiB refused honestly large graphs: llhttp's state machine is 58 MB, 7× its 8.4 MB
 * compressed (#1652). DEC-DUC-TRUST-MODEL-001, check 1.
 */
export function structureCap(compressedBytes: number): number {
  return Math.min(
    STRUCTURE_CEILING_BYTES,
    Math.max(STRUCTURE_FLOOR_BYTES, STRUCTURE_EXPANSION * compressedBytes),
  );
}

/** Checks 1-4 for one implementation: the decoded graph, or a refusal. */
function decodeAndInspect(impl: SharedImplementation, fixedCap: number | undefined): DucGraph {
  // 1. Decode, with the decompressed size capped before the structure is parsed.
  let graph: DucGraph;
  const maxBytes = fixedCap ?? structureCap(impl.structure.length);
  try {
    brotliDecompressSync(impl.structure, { maxOutputLength: maxBytes });
  } catch (e) {
    throw new Refusal(
      "decode",
      `the structure does not decompress within ${maxBytes} bytes: ${String(e)}`,
    );
  }
  try {
    graph = unpackGraph({
      formatVersion: impl.formatVersion,
      structure: impl.structure,
      links: impl.links,
    });
  } catch (e) {
    throw new Refusal("decode", `the structure does not decode: ${(e as Error).message}`);
  }
  // 2. Well-formedness: single assignment, conservation, acyclicity, and nesting the line form reads.
  const wf = isWellFormed(graph);
  if (!wf.wellFormed) {
    throw new Refusal(
      "well-formed",
      `the graph is not well-formed: ${wf.violations.map((v) => v.kind).join(", ")}`,
    );
  }
  try {
    printLineForm(graph);
  } catch (e) {
    throw new Refusal("well-formed", `the graph's regions do not nest: ${(e as Error).message}`);
  }
  // 3. Integrity: the keys are recomputed from the content.
  const identity = graphIdentity(graph);
  if (identity !== impl.identity) {
    throw new Refusal("integrity", `the graph's identity is ${identity}, not ${impl.identity}`);
  }
  // The root commits to the links and the format version too (#1306): a link swapped under the same
  // structure, or a structure claimed in another format, does not hash to the root it came with.
  const root = graphRoot(identity, impl.links, impl.formatVersion);
  if (root !== impl.root) {
    throw new Refusal("integrity", `the graph's root is ${root}, not ${impl.root}`);
  }
  const spec = specHash(impl.spec);
  if (spec !== impl.specHash) {
    throw new Refusal("integrity", `the contract's hash is ${spec}, not ${impl.specHash}`);
  }
  // The source's names (DEC-CONTRACT-SOURCE-NAMES-001) are written into emitted code: a contract
  // carries only plain identifiers, each keyed by an emitter's value name, or it is refused.
  if (impl.spec.names !== undefined) {
    try {
      validateSpecYak(impl.spec);
    } catch (e) {
      throw new Refusal("integrity", `the contract's names: ${(e as Error).message}`);
    }
  }
  // The operations are those the contract's types choose (#1310): choosing again gives the same graph.
  // A graph stored at an earlier format is chosen again under that format's canonical rules (#2896).
  const chosen = underFormatRules(rulesFormatOf(graph), () =>
    graphIdentity(byMeaning(graph, contractSignature(impl.spec))),
  );
  if (chosen !== identity) {
    throw new Refusal(
      "integrity",
      `the graph's operations are not those its contract's types choose (chosen again, its identity is ${chosen})`,
    );
  }
  // 4. No external code: no construct whose meaning is its source text.
  const external = externalCode(graph);
  if (external.length > 0) {
    throw new Refusal(
      "external-code",
      `the graph holds code given as text, or constructs summarized by their text: ${external.join(", ")}`,
    );
  }
  return graph;
}

/** Checks 6 and 7 for one implementation. */
function checkCapabilitiesAndTypes(
  impl: SharedImplementation,
  graph: DucGraph,
  base: BaseSet,
): void {
  // 6. Capabilities and nondeterminism against the contract's declared effects.
  const effects = impl.spec.effects;
  for (const use of primitiveReport(graph, base).uses) {
    for (const c of use.capabilities) {
      if (!admits(effects, c)) {
        throw new Refusal(
          "capabilities",
          `${use.symbol} grants "${c}", which the contract's effects do not declare`,
        );
      }
    }
  }
  // A platform module carries its labels: what it grants, and whether it is nondeterministic.
  let moduleNondeterministic: string | undefined;
  for (const spec of requireSpecifiers(graph)) {
    const labels = spec !== null ? platformModule(base, spec) : undefined;
    if (labels === undefined) continue;
    if (labels.capability !== undefined && !admits(effects, labels.capability)) {
      throw new Refusal(
        "capabilities",
        `require("${spec}") grants "${labels.capability}", which the contract's effects do not declare`,
      );
    }
    if (labels.nondeterministic) moduleNondeterministic ??= `require("${spec}")`;
  }
  if (moduleNondeterministic !== undefined && !admits(effects, "nondeterministic")) {
    throw new Refusal(
      "capabilities",
      `${moduleNondeterministic} is nondeterministic, and the contract does not declare it`,
    );
  }
  const nondeterministic = nondeterministicObservations(graph, base);
  if (nondeterministic.length > 0 && !admits(effects, "nondeterministic")) {
    throw new Refusal(
      "capabilities",
      `the result depends on ${nondeterministic[0]?.source}, which is nondeterministic, and the contract does not declare it`,
    );
  }
  // 7. Types: inference seeded with the contract's inputs must fit its output.
  const output = impl.spec.outputs[0]?.type;
  const report = inferTypes(graph, {
    inputs: impl.spec.inputs.map((p) => parseType(p.type)),
    ...(output !== undefined ? { output: parseType(output) } : {}),
  });
  if (report.mismatches.length > 0) {
    throw new Refusal("types", report.mismatches.join("; "));
  }
}

/**
 * Each graph's TypeScript, as `c` replays lower it: a closure through musl's allocator is some 80
 * graphs, shared by many functions of a unit, and lowering them again for each replay was most of
 * a mirror's time (#1652).
 */
const EMITTED = new WeakMap<DucGraph, string>();

/**
 * A raised function's `c` evidence, replayed on the receiver (#1652,
 * DEC-DUC-RECEIVE-EVIDENCE-ENCODING-001): the graph and every graph its links reach, each lowered
 * to TypeScript under the name its caller links it by, run over the C memory model with musl's
 * library (C_LIBRARY) as the shave ran them, and each vector compared as the shave compared it
 * (`checkVectors`). A graph reading a static the receiver does not hold (only the library's are),
 * or calling a name nothing links, leaves it unchecked; a vector it does not reproduce refuses it.
 */
function replayC(
  impl: SharedImplementation,
  graph: DucGraph,
  resolve: (spec: string) => DucGraph | undefined,
  unit?: ModuleRecord,
): { refused: string } | { unchecked?: string } {
  const signature = impl.evidence[0]?.signature;
  if (signature === undefined) return { unchecked: "the c evidence carries no C signature" };
  const tsOf = (g: DucGraph): string => {
    let ts = EMITTED.get(g);
    if (ts === undefined) {
      ts = emitTypeScript(g, undefined, { name: "f" })
        .split("\n")
        .filter((line) => !/^import\s/.test(line))
        .join("\n");
      EMITTED.set(g, ts);
    }
    return ts;
  };
  const linksOf = (g: DucGraph): { symbol: string; spec: string }[] =>
    g.nodes.flatMap((n) =>
      n.diamond?.spec !== undefined ? [{ symbol: n.diamond.symbol, spec: n.diamond.spec }] : [],
    );
  const functions: { name: string; typescript: string; links: string[] }[] = [];
  const named = new Set<string>();
  // The statics it may read: the library's, and its unit's (DEC-DUC-C-UNIT-RECORD-001).
  const unitStatics =
    unit?.statics !== undefined ? staticsFromJson(unit.statics) : new Map<string, StaticDef>();
  const statics = new Set([...Object.keys(C_LIBRARY.statics), ...unitStatics.keys()]);
  let unchecked: string | undefined;
  const add = (name: string, g: DucGraph, spec: string): void => {
    if (named.has(name)) return;
    named.add(name);
    const typescript = tsOf(g);
    for (const m of typescript.matchAll(/__ykStatic\("([^"]+)"\)/g))
      if (!statics.has(m[1] as string))
        unchecked ??= `it reads the static ${m[1]}, whose data the registry does not hold`;
    functions.push({ name, typescript, links: [] });
    for (const l of linksOf(g)) {
      // (A call of itself is the same function under its own name.)
      const callee = l.spec === spec ? g : resolve(l.spec);
      if (callee === undefined) {
        unchecked ??= `it calls ${l.symbol}, which the receiver does not hold`;
        continue;
      }
      add(l.symbol, callee, l.spec);
    }
  };
  add(SUBJECT, graph, impl.specHash);
  // The functions the unit's statics point to (a table of handlers, zlib's `configuration_table`):
  // reached through memory, not links, they are linked too.
  const pointed = new Set<string>();
  for (const d of unitStatics.values())
    for (const item of d.init) if ("fn" in item) pointed.add(item.fn);
  for (const name of [...pointed].sort()) {
    if (named.has(name)) continue;
    const st = unit?.statements.find((x) => x.declares.includes(name));
    const g = st !== undefined ? resolve(st.specHash) : undefined;
    if (g === undefined || st === undefined) {
      // (One of musl's: the library gives it.)
      if (!Object.hasOwn(C_LIBRARY.atoms, name))
        unchecked ??= `its unit's static points to ${name}, which the receiver does not hold`;
      continue;
    }
    add(name, g, st.specHash);
  }
  // The unit's startup: each initializer, from the unit's record, by its name.
  const initializers: string[] = [];
  for (const name of unit?.initializers ?? []) {
    const st = unit?.statements.find((x) => x.declares.includes(name));
    const g = st !== undefined ? resolve(st.specHash) : undefined;
    if (g === undefined || st === undefined) {
      unchecked ??= `its unit's initializer ${name} is not held`;
      continue;
    }
    add(name, g, st.specHash);
    initializers.push(name);
  }
  if (unchecked !== undefined) return { unchecked };
  let check: ReturnType<typeof checkVectors>;
  try {
    const linked = linkRaised(
      {
        language: "c",
        functions,
        statics: unitStatics,
        initializers,
        externals: [],
        refused: [],
      } as unknown as Parameters<typeof linkRaised>[0],
      libraryReaching([
        ...functions.map((f) => f.typescript),
        ...[...pointed].map((n) => `${n}()`),
      ]),
    );
    check = checkVectors(linked, {
      name: SUBJECT,
      signature,
      vectors: impl.evidence.map((v) => ({
        args: v.inputs as string[],
        result: v.output as string,
      })),
      unreturned: 0,
    });
  } catch (e) {
    return { unchecked: `its c evidence could not be replayed: ${(e as Error).message}` };
  }
  const missing = check.failures.find((f) => /no atom or leaf for/.test(f));
  if (missing !== undefined) return { unchecked: missing.slice(0, 160) };
  if (check.failures.length > 0)
    return { refused: `it does not reproduce its c evidence: ${check.failures[0]?.slice(0, 160)}` };
  return check.reproduced.length > 0 ? {} : { unchecked: "no c vector ran on the C memory model" };
}

const SUBJECT = "__yakccSubject";
let subjects = 0;

/** One vector's run: its value, what it threw, or the name the context could not provide. */
export interface RunResult {
  readonly value?: unknown;
  readonly threw?: string;
  readonly unrunnable?: string;
}

/** The TypeScript lowering of a graph as a script: imports and `export` dropped, types stripped. */
function scriptOf(graph: DucGraph, name: string): string {
  const code = emitTypeScript(graph, undefined, { name });
  const lines = code.split("\n").filter((line) => !/^import\s/.test(line));
  const outs = moduleOutputs(graph, lines);
  if (outs === undefined) return stripTypeScriptTypes(lines.join("\n").replace(/^export\s+/m, ""));
  // A module statement is a function here too: lowering it must not run it (#1292). It returns
  // its one declared value, or the list of them.
  const body = lines.filter((line) => !/^export\b/.test(line)).join("\n");
  const result = outs.length === 1 ? (outs[0] as string) : `[${outs.join(", ")}]`;
  return stripTypeScriptTypes(`function ${name}() {\n${body}\nreturn ${result};\n}`);
}

/**
 * The names a module statement's emitted module form gives its declared values, in order; undefined
 * when the graph emitted as a function (#1290, #1292).
 */
function moduleOutputs(graph: DucGraph, lines: readonly string[]): string[] | undefined {
  const names = declaredNamesOf(graph);
  if (names === undefined || lines.some((line) => /^export (async )?function\*? /.test(line)))
    return undefined;
  return names.map((n) => (n === "default" ? "__yakccExportDefault" : n));
}

/**
 * A graph as a function the receiver runs: lowered to TypeScript, types stripped, in a new context
 * that holds the language's built-ins and the DUC runtime, nothing of the host. Each linked
 * reference is defined in the same context, from the implementation `resolve` gives for its
 * contract, and so on for theirs.
 */
export function lowerForConformance(
  graph: DucGraph,
  timeoutMs = 1000,
  resolve: (spec: string) => DucGraph | undefined = () => undefined,
  moduleContext?: vm.Context,
): (inputs: readonly unknown[]) => Promise<RunResult> {
  // In a module's context, the module defines what its statements read (#1290).
  const context =
    moduleContext ??
    vm.createContext({ __yakccTry, __yakccTryAsync, __yakccTryGen, __yakccTryAsyncGen });
  const defined = new Set<string>();
  const define = (g: DucGraph): void => {
    for (const [symbol, spec] of linksOf(g)) {
      if (defined.has(symbol)) continue;
      defined.add(symbol);
      const linked = resolve(spec);
      // Only a graph that computes something runs as a function; one that only declares a value
      // (a module statement) is not a definition the context can hold.
      const computes =
        linked !== undefined &&
        (linked.obs.length > 0 || linked.nodes.some((n) => n.kind === "param-source"));
      if (!computes) continue;
      vm.runInContext(scriptOf(linked, symbol), context, { timeout: timeoutMs });
      define(linked);
    }
  };
  if (moduleContext === undefined) define(graph);
  // Each lowering has its own name: a module's context holds several.
  const subject = `${SUBJECT}${subjects++}`;
  vm.runInContext(scriptOf(graph, subject), context, { timeout: timeoutMs });
  const call = vm.runInContext(
    `(inputsJson) => ${subject}(...JSON.parse(inputsJson))`,
    context,
  ) as (json: string) => unknown;
  const runner = vm.createContext({ call });
  return async (inputs) => {
    try {
      runner.x = JSON.stringify(inputs);
      let value = vm.runInContext("call(x)", runner, { timeout: timeoutMs }) as unknown;
      if (value !== null && typeof (value as { then?: unknown }).then === "function") {
        let timer: NodeJS.Timeout | undefined;
        value = await Promise.race([
          value as Promise<unknown>,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`timed out after ${timeoutMs} ms`)),
              timeoutMs,
            );
          }),
        ]).finally(() => clearTimeout(timer));
      }
      // Vectors are JSON: the value is compared as JSON (functions and undefined members drop).
      const json = value === undefined ? undefined : JSON.stringify(value);
      return { value: json === undefined ? undefined : (JSON.parse(json) as unknown) };
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      const message = (e as { message?: unknown } | null)?.message;
      const text = typeof message === "string" ? message : String(e);
      if (name === "ReferenceError") return { unrunnable: text };
      return { threw: text };
    }
  };
}

/** A module statement's observed values, run in the module's context: its declared names' values. */
function runStatement(graph: DucGraph, context: vm.Context, timeoutMs: number): unknown[] {
  const name = `__yakccStatement${subjects++}`;
  vm.runInContext(scriptOf(graph, name), context, { timeout: timeoutMs });
  const value = vm.runInContext(`${name}()`, context, { timeout: timeoutMs }) as unknown;
  const names = declaredNamesOf(graph);
  if (names === undefined) return graph.obs.length === 1 ? [value] : [];
  return names.length === 1 ? [value] : (value as unknown[]);
}

type ModuleState = { context: vm.Context } | { unrunnable: string };

/**
 * A module run in its own context (#1290): its own `exports`, `module` and `require`; its functions
 * defined first (a function declaration is hoisted), then its statements in order, each statement's
 * results bound to the names it declares. A module that cannot run says why.
 */
function moduleRunner(
  records: readonly ModuleRecord[],
  graphOf: (st: ModuleStatement) => DucGraph | undefined,
  timeoutMs: number,
): ((id: string) => ModuleState) & {
  /** What a module that has run exports under a name (ESM, #1882). */
  exported: (id: string, name: string, seen: Set<string>) => unknown;
} {
  const states = new Map<string, ModuleState>();
  // Modules still running their statements: an import read from one is read before it is bound.
  const running = new Set<string>();
  /** What a module exports under a name (#1882): its binding, a re-export's, or its namespace. */
  const exportedBinding = (id: string, name: string, seen: Set<string>): unknown => {
    const state = states.get(id);
    const record = records.find((r) => r.id === id);
    if (state === undefined || "unrunnable" in state || record === undefined)
      throw new ReferenceError(`the module ${id} is not available`);
    if (running.has(id))
      throw new ReferenceError(`the module ${id} is read before it has run (an import cycle)`);
    const ctx = state.context as Record<string, unknown>;
    // A CommonJS module (no ESM exports): its module.exports, as an ESM import of it reads.
    if (record.exports === undefined && record.exportStar === undefined) {
      const exportsObject = (ctx.module as { exports: Record<string, unknown> }).exports;
      if (name === "default" || name === "*") return exportsObject;
      return exportsObject[name];
    }
    if (name === "*") {
      const ns = Object.create(null) as Record<string, unknown>;
      for (const n of exportedNames(id, new Set()))
        Object.defineProperty(ns, n, {
          get: () => exportedBinding(id, n, new Set()),
          enumerable: true,
        });
      return Object.freeze(ns);
    }
    const own = record.exports?.[name];
    if (typeof own === "string") return ctx[own];
    if (own !== undefined) return exportedBinding(own.module, own.name, seen);
    if (name !== "default" && !seen.has(id)) {
      seen.add(id);
      for (const star of record.exportStar ?? [])
        if (exportedNames(star, new Set()).includes(name)) return exportedBinding(star, name, seen);
    }
    throw new ReferenceError(`the module ${id} does not export ${name}`);
  };
  /** The names a module exports, its `export *` re-exports' included (not their `default`). */
  const exportedNames = (id: string, seen: Set<string>): string[] => {
    const record = records.find((r) => r.id === id);
    if (record === undefined || seen.has(id)) return [];
    seen.add(id);
    const names = new Set(Object.keys(record.exports ?? {}));
    for (const star of record.exportStar ?? [])
      for (const n of exportedNames(star, seen)) if (n !== "default") names.add(n);
    return [...names];
  };
  const run = (id: string): ModuleState => {
    const known = states.get(id);
    if (known !== undefined) return known;
    const record = records.find((r) => r.id === id);
    if (record === undefined) return { unrunnable: `the module ${id} is not in the submission` };
    const context = vm.createContext({
      __yakccTry,
      __yakccTryAsync,
      __yakccTryGen,
      __yakccTryAsyncGen,
    });
    const moduleObject = { exports: {} as Record<string, unknown> };
    context.module = moduleObject;
    context.exports = moduleObject.exports;
    context.require = (spec: string): unknown => {
      const target = record.requires?.[spec];
      if (target === undefined)
        throw new ReferenceError(`require("${spec}") is not in the submission`);
      const state = run(target);
      if ("unrunnable" in state) throw new ReferenceError(state.unrunnable);
      return (state.context.module as { exports: unknown }).exports;
    };
    // Set before running: a cycle sees the module's exports as they are so far, as in CommonJS.
    const state: ModuleState = { context };
    states.set(id, state);
    running.add(id);
    try {
      // ESM (#1882): the imported modules run first, in the order they are imported; each imported
      // name reads the exporting module's binding when it is read (a live binding).
      for (const i of record.imports ?? []) {
        const target = run(i.module);
        if ("unrunnable" in target) throw new ReferenceError(target.unrunnable);
        Object.defineProperty(context, i.local, {
          get: () => exportedBinding(i.module, i.name, new Set()),
          enumerable: true,
          configurable: false,
        });
      }
      for (const st of record.statements) {
        if (st.kind !== "function" || st.declares[0] === undefined) continue;
        const g = graphOf(st);
        if (g === undefined) throw new ReferenceError(`statement ${st.identity} is not available`);
        vm.runInContext(scriptOf(g, st.declares[0]), context, { timeout: timeoutMs });
      }
      for (const st of record.statements) {
        if (st.kind !== "statement") continue;
        const g = graphOf(st);
        if (g === undefined) throw new ReferenceError(`statement ${st.identity} is not available`);
        const values = runStatement(g, context, timeoutMs);
        st.declares.forEach((name, k) => {
          context[name] = values[k];
        });
      }
      running.delete(id);
    } catch (e) {
      running.delete(id);
      const message = (e as { message?: unknown } | null)?.message;
      const failed: ModuleState = {
        unrunnable: `the module ${id} does not run: ${typeof message === "string" ? message : String(e)}`,
      };
      states.set(id, failed);
      return failed;
    }
    return state;
  };
  return Object.assign(run, { exported: exportedBinding });
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b) && (a === undefined) === (b === undefined);
}

/**
 * The receiving store's verdict on a shared submission (DEC-DUC-TRUST-MODEL-001, #1287): for each
 * implementation, the trust level it reaches, or the first check it fails.
 */
export async function checkSharedSubmission(
  batch: readonly SharedImplementation[],
  store: ReceiverStore,
  options: ReceiverOptions = {},
): Promise<SubmissionVerdict> {
  const baseSets = options.baseSets ?? [ECMASCRIPT, NODE, WEB];
  const maxBytes = options.maxStructureBytes;
  const timeoutMs = options.vectorTimeoutMs ?? 1000;
  const refused = new Map<number, { check: CheckName; reason: string }>();
  const graphs = new Map<number, DucGraph>();

  // Checks 1-4, per implementation.
  batch.forEach((impl, i) => {
    try {
      const graph = decodeAndInspect(impl, maxBytes);
      // Its declarations record, when it carries one, gives its contract's signature
      // (DEC-CONTRACT-DECLARATIONS-001): a record that does not is refused, with the graph.
      const declared =
        impl.declarations !== undefined
          ? declarationsRefusal(impl.declarations, impl.spec as unknown as ContractTypes)
          : undefined;
      if (declared !== undefined) throw new Refusal("types", `declarations record: ${declared}`);
      graphs.set(i, graph);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      refused.set(i, { check: e.check, reason: e.message });
    }
  });

  // Check 5, over the batch: links close within the batch's admitted contracts and the store, and
  // a module's statements read what the module provides.
  const keyOf = (x: { specHash: string; identity: string }): string =>
    `${x.specHash}|${x.identity}`;
  const moduleOf = new Map<string, ModuleRecord>();
  // A raised unit's record is not a JavaScript module: its statics serve the `c` replay
  // (DEC-DUC-C-UNIT-RECORD-001), and the module checks do not apply to it.
  const unitOf = new Map<string, ModuleRecord>();
  // A JavaScript module's record by its id, for a graph that names the module it is a definition
  // of (#2306).
  const moduleById = new Map<string, ModuleRecord>();
  for (const m of options.modules ?? []) {
    for (const st of m.statements) (m.kind === "c-unit" ? unitOf : moduleOf).set(keyOf(st), m);
    if (m.kind !== "c-unit") moduleById.set(m.id, m);
  }
  // The record whose names an implementation reads: the one listing it as a statement, else the one
  // it names as its module.
  const recordOf = (impl: SharedImplementation): ModuleRecord | undefined =>
    moduleOf.get(keyOf(impl)) ??
    (impl.module !== undefined ? moduleById.get(impl.module) : undefined);
  const admitted = [...graphs.keys()];
  const baseOf = (i: number): BaseSet | undefined => {
    const want = batch[i]?.baseSet;
    return baseSets.find((b) => b.target === want?.target && b.version === want?.version);
  };
  for (const i of admitted) {
    const base = baseOf(i);
    const impl = batch[i] as SharedImplementation;
    if (base === undefined) {
      refused.set(i, {
        check: "closure",
        reason: `${UNKNOWN_BASE_SET} ${impl.baseSet.target}@${impl.baseSet.version} ${UNKNOWN_BASE_SET_END}`,
      });
      continue;
    }
    const report = checkSubmission(
      admitted
        .filter((j) => !refused.has(j) || j === i)
        .map((j) => ({ spec: batch[j]?.specHash as string, graph: graphs.get(j) as DucGraph })),
      store.contracts,
      base,
    );
    const own = report.atoms.find((a) => a.identity === impl.identity && a.spec === impl.specHash);
    // A name the implementation's module provides is not a hole (#1290), whether it is one of the
    // module's statements or a definition that names the module (#2306).
    const record = recordOf(impl);
    const graph = graphs.get(i) as DucGraph;
    // A module statement's `module` and `exports` are its own, as the emitter reads them
    // (emit-root's MODULE_OWN, #1290), whether or not a record lists the statement: a package's
    // root `module.exports = …` is stored apart from its module's atom (#1812).
    const provided =
      record !== undefined
        ? moduleProvides(record, graph, base)
        : new Set<string>(declaredNamesOf(graph) !== undefined ? ["module", "exports"] : []);
    const holes = (own?.holes ?? []).filter((h) => !provided.has(h));
    if (own !== undefined && (holes.length > 0 || own.unresolved.length > 0)) {
      const parts = [
        holes.length > 0 ? `${HOLES}: ${holes.join(", ")}` : "",
        own.unresolved.length > 0 ? `${ABSENT_CONTRACTS}: ${own.unresolved.join(", ")}` : "",
      ].filter((p) => p !== "");
      refused.set(i, { check: "closure", reason: `${NOT_CLOSED} (${parts.join("; ")})` });
    }
  }

  // A linked contract runs as an admitted implementation of it in the batch, or a stored one.
  const resolve = (spec: string): DucGraph | undefined => {
    for (const [j, g] of graphs) if (!refused.has(j) && batch[j]?.specHash === spec) return g;
    return store.implementationsOf(spec)[0]?.graph;
  };
  // A module statement's graph: an admitted one of the batch, or a stored one.
  const graphOf = (st: ModuleStatement): DucGraph | undefined => {
    for (const [j, g] of graphs)
      if (!refused.has(j) && keyOf(batch[j] as SharedImplementation) === keyOf(st)) return g;
    return store.implementationsOf(st.specHash).find((o) => o.identity === st.identity)?.graph;
  };
  const runModule = moduleRunner(options.modules ?? [], graphOf, timeoutMs);
  const verdicts: ImplementationVerdict[] = [];
  for (const [i, impl] of batch.entries()) {
    const graph = graphs.get(i);
    const already = refused.get(i);
    if (graph === undefined || already !== undefined) {
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        refused: already ?? { check: "decode", reason: "not decoded" },
        disagreements: [],
      });
      continue;
    }
    try {
      // Checks 6 and 7.
      checkCapabilitiesAndTypes(impl, graph, baseOf(i) as BaseSet);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        refused: { check: e.check, reason: e.message },
        disagreements: [],
      });
      continue;
    }
    // Check 8: the submitter's evidence, run on the receiver's own lowering. A module's statement
    // runs in its module's context, and so does a definition that names its module (#2306).
    const record = recordOf(impl);
    const moduleState = record !== undefined ? runModule(record.id) : undefined;
    if (moduleState !== undefined && "unrunnable" in moduleState && impl.evidence.length > 0) {
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        level: "claimed",
        unchecked: moduleState.unrunnable,
        disagreements: [],
      });
      continue;
    }
    // Evidence in an encoding this receiver does not replay (a raised function's vectors against its
    // native original) is not read as the graph's own values: the implementation stays a claim.
    // @decision DEC-DUC-RECEIVE-EVIDENCE-ENCODING-001 (#1652): a vector carries its encoding; one
    // the receiver cannot run is not a disagreement. Reading `"0"` as the string where the graph
    // gives 0 refused correct zlib functions on `federation mirror`.
    const foreign = impl.evidence.find((v) => v.encoding !== undefined);
    if (foreign?.encoding === "c") {
      const c = replayC(impl, graph, resolve, unitOf.get(keyOf(impl)));
      if ("refused" in c) {
        verdicts.push({
          specHash: impl.specHash,
          identity: impl.identity,
          refused: { check: "conformance", reason: c.refused },
          disagreements: [],
        });
      } else {
        verdicts.push({
          specHash: impl.specHash,
          identity: impl.identity,
          level: c.unchecked === undefined ? "conforming" : "claimed",
          ...(c.unchecked !== undefined ? { unchecked: c.unchecked } : {}),
          disagreements: [],
        });
      }
      continue;
    }
    if (foreign !== undefined) {
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        level: "claimed",
        unchecked: `the evidence is in the ${foreign.encoding} front end's encoding, which this receiver does not replay`,
        disagreements: [],
      });
      continue;
    }
    // Nothing to run (no evidence of its own, none of another implementation of its contract that
    // this receiver reads): a claim, as lowering and running nothing would give, without the cost
    // of lowering it (a mirror's batch holds many such graphs, musl's allocator among them).
    if (
      impl.evidence.length === 0 &&
      store
        .implementationsOf(impl.specHash)
        .filter((o) => o.identity !== impl.identity)
        .every((o) => o.evidence.every((v) => v.encoding !== undefined))
    ) {
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        level: "claimed",
        disagreements: [],
      });
      continue;
    }
    let run: ReturnType<typeof lowerForConformance>;
    try {
      run = lowerForConformance(
        graph,
        timeoutMs,
        resolve,
        moduleState !== undefined && "context" in moduleState ? moduleState.context : undefined,
      );
    } catch {
      // A graph the receiver cannot lower stays a claim: there is nothing to run its evidence on.
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        level: "claimed",
        disagreements: [],
      });
      continue;
    }
    let failure: string | undefined;
    let unchecked: string | undefined;
    for (const v of impl.evidence) {
      const got = await run(v.inputs);
      if (got.unrunnable !== undefined) {
        unchecked = got.unrunnable;
        break;
      }
      if (got.threw !== undefined || !same(got.value, v.output)) {
        failure = `for ${JSON.stringify(v.inputs)} it gives ${got.threw !== undefined ? `a throw (${got.threw})` : JSON.stringify(got.value)}, and the evidence says ${JSON.stringify(v.output)}`;
        break;
      }
    }
    if (failure !== undefined) {
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        refused: { check: "conformance", reason: failure },
        disagreements: [],
      });
      continue;
    }
    if (unchecked !== undefined) {
      verdicts.push({
        specHash: impl.specHash,
        identity: impl.identity,
        level: "claimed",
        unchecked,
        disagreements: [],
      });
      continue;
    }
    const conforming = impl.evidence.length > 0;
    // Check 9: the store's vectors for the contract, and agreement with its other implementations.
    const others = store
      .implementationsOf(impl.specHash)
      .filter((o) => o.identity !== impl.identity);
    const disagreements: Disagreement[] = [];
    let ran = 0;
    for (const other of others) {
      let theirs: ReturnType<typeof lowerForConformance> | undefined;
      try {
        theirs = lowerForConformance(other.graph, timeoutMs, resolve);
      } catch {
        theirs = undefined;
      }
      // Their evidence on this graph; this graph's evidence on theirs.
      const vectors = [...other.evidence, ...impl.evidence].filter((v) => v.encoding === undefined);
      for (const v of vectors) {
        const ours = await run(v.inputs);
        const expected: RunResult =
          theirs !== undefined ? await theirs(v.inputs) : { value: v.output };
        // A vector either side cannot run says nothing about agreement.
        if (ours.unrunnable !== undefined || expected.unrunnable !== undefined) continue;
        ran++;
        if (ours.threw !== expected.threw || !same(ours.value, expected.value)) {
          disagreements.push({
            with: other.identity,
            inputs: v.inputs,
            ours: ours.threw !== undefined ? { threw: ours.threw } : ours.value,
            theirs: expected.threw !== undefined ? { threw: expected.threw } : expected.value,
          });
        }
      }
    }
    const level: TrustLevel =
      conforming && ran > 0 && disagreements.length === 0
        ? "corroborated"
        : conforming
          ? "conforming"
          : "claimed";
    verdicts.push({ specHash: impl.specHash, identity: impl.identity, level, disagreements });
  }
  // A module's own evidence, against its exports once its statements have run (#1290).
  const moduleVerdicts: ModuleVerdict[] = [];
  for (const m of options.modules ?? []) {
    if (m.evidence === undefined || m.evidence.length === 0) continue;
    const state = runModule(m.id);
    if ("unrunnable" in state) {
      moduleVerdicts.push({ id: m.id, conforming: false, unchecked: state.unrunnable });
      continue;
    }
    let reason: string | undefined;
    // An ESM module's member is what it exports under that name (#1882); a CommonJS module's is
    // a member of its module.exports.
    const esm = m.exports !== undefined || m.exportStar !== undefined;
    for (const v of m.evidence) {
      const target = esm
        ? "__yakccExported"
        : `module.exports${v.member !== undefined ? `[${JSON.stringify(v.member)}]` : ""}`;
      let got: RunResult;
      try {
        if (esm)
          state.context.__yakccExported = runModule.exported(
            m.id,
            v.member ?? "default",
            new Set(),
          );
        state.context.__yakccInputs = JSON.stringify(v.inputs);
        const value = vm.runInContext(`${target}(...JSON.parse(__yakccInputs))`, state.context, {
          timeout: timeoutMs,
        }) as unknown;
        const json = value === undefined ? undefined : JSON.stringify(value);
        got = { value: json === undefined ? undefined : (JSON.parse(json) as unknown) };
      } catch (e) {
        const message = (e as { message?: unknown } | null)?.message;
        got = { threw: typeof message === "string" ? message : String(e) };
      }
      if (got.threw !== undefined || !same(got.value, v.output)) {
        reason = `${esm ? `export ${v.member ?? "default"}` : target}(${JSON.stringify(v.inputs).slice(1, -1)}) gives ${got.threw !== undefined ? `a throw (${got.threw})` : JSON.stringify(got.value)}, and the evidence says ${JSON.stringify(v.output)}`;
        break;
      }
    }
    moduleVerdicts.push(
      reason === undefined
        ? { id: m.id, conforming: true }
        : { id: m.id, conforming: false, reason },
    );
  }
  return {
    accepted:
      verdicts.every((v) => v.refused === undefined) &&
      moduleVerdicts.every((m) => m.conforming || m.unchecked !== undefined),
    implementations: verdicts,
    modules: moduleVerdicts,
  };
}
