// SPDX-License-Identifier: Apache-2.0
/**
 * Findings (#1693, docs/FINDINGS.md phase 1, with the `probe` evidence form pulled forward): a
 * record that a sub-graph does a wrong thing, with evidence a receiver re-runs. This module is the
 * record's format and identity, and the run a probe's evidence is checked by: a stored C closure
 * run over the C memory model (the memory leaves trap on any access outside a live region, so an
 * out-of-bounds store or load is observed exactly and the same way on every machine).
 *
 * A finding is named by the hash of what is checked (subject, claim, trigger, evidence), never by
 * its reader text (`class`, `summary`): rewording a description is not a new finding. Nothing here
 * feeds an atom's identity.
 */
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type CLibrary, C_LIBRARY, linkRaised } from "./c-evidence.js";
import { canonicalJson } from "./canonical.js";
import type { GraphClosure } from "./emit-closure.js";
import { emitTypeScript } from "./emit-ts.js";
import type { FlowSource, FlowStep, FlowWitness } from "./flow-witness.js";
import { CMemoryTrap } from "./raise-c.js";
import type { RaiseResult } from "./raise.js";
import type { NodeId, ValueId } from "./types.js";

/** An implementation in a registry: its contract and its graph root. */
export interface FindingRef {
  readonly specHash: string;
  readonly graphRoot: string;
}

export const FINDING_CLAIM_KINDS = [
  "violates-contract",
  "undefined-corner",
  "violates-property",
  "misbehaves",
] as const;
export type FindingClaimKind = (typeof FINDING_CLAIM_KINDS)[number];

/** What a probe's run is expected to do: trap on a store or a load, or return a value. */
export type ProbeVerdict = { readonly trap: "store" | "load" } | { readonly returns: string };

/**
 * A probe (FINDINGS.md, Evidence): a stored root whose closure contains the subject, called with
 * the arguments given; its run over the C memory model gives the verdict.
 */
export interface ProbeEvidence {
  readonly form: "probe";
  readonly probe: FindingRef;
  /** The probe's name in its closure: the function called. */
  readonly entry: string;
  /** Each argument, an integer in decimal. */
  readonly args: readonly string[];
  readonly verdict: ProbeVerdict;
}

/**
 * A counterexample (FINDINGS.md, Evidence; #1693 phase 2): arguments on which the subject's
 * contract's preconditions hold and the subject returns a result on which one of its
 * postconditions is false. Only with the claim `violates-contract`.
 */
export interface CounterexampleEvidence {
  readonly form: "counterexample";
  /** The postcondition broken: its index in the subject's contract, from 0. */
  readonly postcondition: number;
  /**
   * Each argument as JSON, in the tagged-value codec (`{ "$type": "NaN" }`, `{ "$bigint": "1" }`,
   * `{ "$bytes": [..] }`, ...).
   */
  readonly args: readonly unknown[];
}

/**
 * A disagreement (DEC-FINDINGS-PHASE2-001, 3): two stored implementations of the subject contract
 * and arguments meeting its preconditions on which their results differ. Only with a contract
 * subject and the claim `undefined-corner`: the contract leaves that input open.
 */
export interface DisagreementEvidence {
  readonly form: "disagreement";
  readonly implementations: readonly [FindingRef, FindingRef];
  /** One argument for each of the contract's inputs, in the tagged-value codec. */
  readonly args: readonly unknown[];
}

/**
 * An SMT result (DEC-FINDINGS-PHASE2-001, 1): verify-l2, run on the subject's linked graph with the
 * contracts of the roots it links as callees, disproves the obligation that a call keeps its
 * callee's precondition. Only with the claim `undefined-corner`: a call outside its callee's
 * contract has no determined result. A receiver refuses an encoder other than its own.
 */
export interface SmtResultEvidence {
  readonly form: "smt_result";
  /** `call_<symbol>_<n>_pre_<k>`. */
  readonly obligation: string;
  /** The verifier and version that decided it: `verify-l2/<n>`. */
  readonly encoder: string;
  /** One argument for each of the subject contract's inputs, in the tagged-value codec. */
  readonly args: readonly unknown[];
}

/** The policies a `graph_flow` is checked against (DEC-FINDINGS-PHASE2-001, 2). */
export const GRAPH_FLOW_POLICIES = ["uncontrolled-reaches-parameter"] as const;

/**
 * A flow in the graph (DEC-FINDINGS-PHASE2-001, 2): in the closure of `root`, a value the program
 * does not control (the root's parameter, what a reading system call returns) reaches the subject's
 * parameter, shown by a witness of value edges the receiver re-derives (flowWitness). Only with the
 * claim `violates-property`.
 */
export interface GraphFlowEvidence {
  readonly form: "graph_flow";
  readonly policy: (typeof GRAPH_FLOW_POLICIES)[number];
  /** The program the flow is in: the root whose closure the witness is read in. */
  readonly root: FindingRef;
  readonly witness: FlowWitness;
}

export type FindingEvidence =
  | ProbeEvidence
  | CounterexampleEvidence
  | DisagreementEvidence
  | SmtResultEvidence
  | GraphFlowEvidence;

/** What a finding is about: one implementation, or a contract (by its spec hash). */
export type FindingSubject =
  | { readonly implementation: FindingRef }
  | { readonly contract: string };

export interface FindingRecord {
  /** The atoms needed for the fault: one implementation, or a contract that leaves an input open. */
  readonly subject: FindingSubject;
  readonly claim: { readonly kind: FindingClaimKind; readonly statement: string };
  /**
   * Which inputs of the subject must be controlled, and by what kind of value; `params`, when given,
   * are the subject's parameters (by index, from 0) those inputs arrive through, which is what an
   * audit asks a program's uncontrolled values to reach (`triggerable`).
   */
  readonly trigger: {
    readonly inputs: readonly string[];
    readonly by: string;
    readonly params?: readonly number[];
  };
  readonly evidence: FindingEvidence;
  /** For people and filters; outside the identity. */
  readonly class?: {
    readonly cwe?: string;
    readonly impact?: string;
    readonly severity?: string;
    /** Public identifiers of the same fault (a CVE id). */
    readonly aliases?: readonly string[];
  };
  /** One paragraph for a person; outside the identity. */
  readonly summary?: string;
}

/** A finding record that is not well formed, with the reason. */
export class FindingFormatError extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;
const INTEGER = /^-?\d+$/;
const IMPACTS = [
  "wrong-result",
  "crash",
  "read-out-of-bounds",
  "write-out-of-bounds",
  "capability-gain",
  "information-flow",
  "resource-exhaustion",
  "timing",
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function only(where: string, v: Record<string, unknown>, keys: readonly string[]): void {
  for (const k of Object.keys(v))
    if (!keys.includes(k))
      throw new FindingFormatError(`${where} has a member ${k} the format does not have`);
}

function ref(where: string, v: unknown): FindingRef {
  if (!isObject(v)) throw new FindingFormatError(`${where} is not an object`);
  only(where, v, ["specHash", "graphRoot"]);
  const { specHash, graphRoot } = v;
  if (typeof specHash !== "string" || !HEX64.test(specHash))
    throw new FindingFormatError(`${where}.specHash is not 64 lowercase hex digits`);
  if (typeof graphRoot !== "string" || !HEX64.test(graphRoot))
    throw new FindingFormatError(`${where}.graphRoot is not 64 lowercase hex digits`);
  return { specHash, graphRoot };
}

function text(where: string, v: unknown): string {
  if (typeof v !== "string" || v.trim() === "")
    throw new FindingFormatError(`${where} is not a non-empty string`);
  return v;
}

function probeEvidence(evidence: Record<string, unknown>): ProbeEvidence {
  only("evidence", evidence, ["form", "probe", "entry", "args", "verdict"]);
  const probe = ref("evidence.probe", evidence.probe);
  const entry = text("evidence.entry", evidence.entry);
  if (!/^[A-Za-z_$][\w$]*$/.test(entry))
    throw new FindingFormatError("evidence.entry is not a name");
  if (
    !Array.isArray(evidence.args) ||
    !evidence.args.every((a) => typeof a === "string" && INTEGER.test(a))
  )
    throw new FindingFormatError("evidence.args is not a list of decimal integers");
  const verdict = evidence.verdict;
  if (!isObject(verdict)) throw new FindingFormatError("evidence.verdict is not an object");
  let v: ProbeVerdict;
  if ("trap" in verdict) {
    only("evidence.verdict", verdict, ["trap"]);
    if (verdict.trap !== "store" && verdict.trap !== "load")
      throw new FindingFormatError("evidence.verdict.trap is not store or load");
    v = { trap: verdict.trap };
  } else if ("returns" in verdict) {
    only("evidence.verdict", verdict, ["returns"]);
    if (typeof verdict.returns !== "string" || !INTEGER.test(verdict.returns))
      throw new FindingFormatError("evidence.verdict.returns is not a decimal integer");
    v = { returns: verdict.returns };
  } else throw new FindingFormatError("evidence.verdict is neither a trap nor a return");
  return { form: "probe", probe, entry, args: evidence.args as string[], verdict: v };
}

function counterexampleEvidence(evidence: Record<string, unknown>): CounterexampleEvidence {
  only("evidence", evidence, ["form", "postcondition", "args"]);
  const i = evidence.postcondition;
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0)
    throw new FindingFormatError("evidence.postcondition is not an index from 0");
  if (!Array.isArray(evidence.args)) throw new FindingFormatError("evidence.args is not a list");
  return { form: "counterexample", postcondition: i, args: evidence.args as unknown[] };
}

function smtResultEvidence(evidence: Record<string, unknown>): SmtResultEvidence {
  only("evidence", evidence, ["form", "obligation", "encoder", "args"]);
  const obligation = text("evidence.obligation", evidence.obligation);
  if (!/^call_[A-Za-z_$][\w$]*_\d+_pre_\d+$/.test(obligation))
    throw new FindingFormatError("evidence.obligation is not call_<symbol>_<n>_pre_<k>");
  const encoder = text("evidence.encoder", evidence.encoder);
  if (!/^verify-l2\/\d+$/.test(encoder))
    throw new FindingFormatError("evidence.encoder is not verify-l2/<n>");
  if (!Array.isArray(evidence.args)) throw new FindingFormatError("evidence.args is not a list");
  return { form: "smt_result", obligation, encoder, args: evidence.args as unknown[] };
}

const VALUE_ID = /^[A-Za-z_][\w:.-]*$/;

function flowSteps(where: string, steps: unknown, depth: number): FlowStep[] {
  if (!Array.isArray(steps)) throw new FindingFormatError(`${where} is not a list`);
  if (depth > 16) throw new FindingFormatError(`${where} nests too deep`);
  return steps.map((raw, i): FlowStep => {
    const at = `${where}[${i}]`;
    if (!isObject(raw)) throw new FindingFormatError(`${at} is not an object`);
    // A node's or a value's id, as the graph writes it.
    const id = <T extends NodeId | ValueId>(k: string): T => {
      const v = raw[k];
      if (typeof v !== "string" || !VALUE_ID.test(v))
        throw new FindingFormatError(`${at}.${k} is not an id`);
      return v as unknown as T;
    };
    const index = (k: string): number => {
      const v = raw[k];
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0)
        throw new FindingFormatError(`${at}.${k} is not an index from 0`);
      return v;
    };
    const atom = text(`${at}.atom`, raw.atom);
    if (raw.kind === "op") {
      only(at, raw, ["kind", "atom", "node", "from", "to"]);
      return { kind: "op", atom, node: id("node"), from: id("from"), to: id("to") };
    }
    if (raw.kind === "call") {
      only(at, raw, ["kind", "atom", "node", "arg"]);
      return { kind: "call", atom, node: id("node"), arg: index("arg") };
    }
    if (raw.kind === "return") {
      only(at, raw, ["kind", "atom", "node", "from"]);
      return { kind: "return", atom, node: id("node"), from: id("from") };
    }
    if (raw.kind === "through") {
      only(at, raw, ["kind", "atom", "node", "arg", "inner"]);
      return {
        kind: "through",
        atom,
        node: id("node"),
        arg: index("arg"),
        inner: flowSteps(`${at}.inner`, raw.inner, depth + 1),
      };
    }
    throw new FindingFormatError(`${at}.kind is not op, call, return or through`);
  });
}

function graphFlowEvidence(evidence: Record<string, unknown>): GraphFlowEvidence {
  only("evidence", evidence, ["form", "policy", "root", "witness"]);
  const policy = evidence.policy;
  if (!GRAPH_FLOW_POLICIES.includes(policy as (typeof GRAPH_FLOW_POLICIES)[number]))
    throw new FindingFormatError(`evidence.policy is not one of ${GRAPH_FLOW_POLICIES.join(", ")}`);
  const root = ref("evidence.root", evidence.root);
  const w = evidence.witness;
  if (!isObject(w)) throw new FindingFormatError("evidence.witness is not an object");
  only("evidence.witness", w, ["source", "steps", "param"]);
  const src = w.source;
  if (!isObject(src)) throw new FindingFormatError("evidence.witness.source is not an object");
  let source: FlowSource;
  if (src.kind === "parameter") {
    only("evidence.witness.source", src, ["kind", "index"]);
    if (typeof src.index !== "number" || !Number.isInteger(src.index) || src.index < 0)
      throw new FindingFormatError("evidence.witness.source.index is not an index from 0");
    source = { kind: "parameter", index: src.index };
  } else if (src.kind === "syscall") {
    only("evidence.witness.source", src, ["kind", "atom", "node"]);
    const node = src.node;
    if (typeof node !== "string" || !VALUE_ID.test(node))
      throw new FindingFormatError("evidence.witness.source.node is not an id");
    source = {
      kind: "syscall",
      atom: text("evidence.witness.source.atom", src.atom),
      node: node as unknown as NodeId,
    };
  } else throw new FindingFormatError("evidence.witness.source.kind is not parameter or syscall");
  const param = w.param;
  if (typeof param !== "number" || !Number.isInteger(param) || param < 0)
    throw new FindingFormatError("evidence.witness.param is not an index from 0");
  const steps = flowSteps("evidence.witness.steps", w.steps, 0);
  return {
    form: "graph_flow",
    policy: policy as GraphFlowEvidence["policy"],
    root,
    witness: { source, steps, param },
  };
}

function disagreementEvidence(
  evidence: Record<string, unknown>,
  contract: string,
): DisagreementEvidence {
  only("evidence", evidence, ["form", "implementations", "args"]);
  const impls = evidence.implementations;
  if (!Array.isArray(impls) || impls.length !== 2)
    throw new FindingFormatError("evidence.implementations is not a pair");
  const a = ref("evidence.implementations[0]", impls[0]);
  const b = ref("evidence.implementations[1]", impls[1]);
  if (a.specHash !== contract || b.specHash !== contract)
    throw new FindingFormatError("evidence.implementations are not both of the subject contract");
  if (a.graphRoot === b.graphRoot)
    throw new FindingFormatError("evidence.implementations are the same implementation");
  if (!Array.isArray(evidence.args)) throw new FindingFormatError("evidence.args is not a list");
  return { form: "disagreement", implementations: [a, b], args: evidence.args as unknown[] };
}

/**
 * A finding record from its JSON (`finding.json` with the evidence manifest as `evidence`): each
 * member checked, any member the format does not have refused, so what is hashed is what is read.
 */
export function parseFinding(json: unknown): FindingRecord {
  if (!isObject(json)) throw new FindingFormatError("a finding is a JSON object");
  only("the finding", json, ["subject", "claim", "trigger", "evidence", "class", "summary"]);
  const subject = json.subject;
  if (!isObject(subject)) throw new FindingFormatError("subject is not an object");
  let subj: FindingSubject;
  if ("implementation" in subject) {
    only("subject", subject, ["implementation"]);
    subj = { implementation: ref("subject.implementation", subject.implementation) };
  } else if ("contract" in subject) {
    only("subject", subject, ["contract"]);
    if (typeof subject.contract !== "string" || !HEX64.test(subject.contract))
      throw new FindingFormatError("subject.contract is not 64 lowercase hex digits");
    subj = { contract: subject.contract };
  } else
    throw new FindingFormatError(
      "subject names no implementation and no contract: the identity and witness forms are not built yet (#1693)",
    );

  const claim = json.claim;
  if (!isObject(claim)) throw new FindingFormatError("claim is not an object");
  only("claim", claim, ["kind", "statement"]);
  if (!(FINDING_CLAIM_KINDS as readonly unknown[]).includes(claim.kind))
    throw new FindingFormatError(`claim.kind is not one of ${FINDING_CLAIM_KINDS.join(", ")}`);
  const statement = text("claim.statement", claim.statement);

  const trigger = json.trigger;
  if (!isObject(trigger)) throw new FindingFormatError("trigger is not an object");
  only("trigger", trigger, ["inputs", "by", "params"]);
  if (!Array.isArray(trigger.inputs) || trigger.inputs.length === 0)
    throw new FindingFormatError("trigger.inputs is not a non-empty list");
  const inputs = trigger.inputs.map((x, i) => text(`trigger.inputs[${i}]`, x));
  const by = text("trigger.by", trigger.by);
  let params: number[] | undefined;
  if (trigger.params !== undefined) {
    if (
      !Array.isArray(trigger.params) ||
      trigger.params.length === 0 ||
      trigger.params.some((x) => !Number.isInteger(x) || (x as number) < 0) ||
      new Set(trigger.params).size !== trigger.params.length
    )
      throw new FindingFormatError(
        "trigger.params is not a non-empty list of distinct parameter indexes",
      );
    params = trigger.params as number[];
  }

  const evidence = json.evidence;
  if (!isObject(evidence)) throw new FindingFormatError("evidence is not an object");
  let ev: FindingEvidence;
  if (evidence.form === "disagreement") {
    if (!("contract" in subj))
      throw new FindingFormatError("disagreement evidence is for a contract subject");
    if (claim.kind !== "undefined-corner")
      throw new FindingFormatError("disagreement evidence is for the claim undefined-corner");
    ev = disagreementEvidence(evidence, subj.contract);
  } else if ("contract" in subj)
    throw new FindingFormatError("a contract subject is shown by disagreement evidence only");
  else if (evidence.form === "probe") ev = probeEvidence(evidence);
  else if (evidence.form === "counterexample") {
    if (claim.kind !== "violates-contract")
      throw new FindingFormatError("counterexample evidence is for the claim violates-contract");
    ev = counterexampleEvidence(evidence);
  } else if (evidence.form === "graph_flow") {
    if (claim.kind !== "violates-property")
      throw new FindingFormatError("graph_flow evidence is for the claim violates-property");
    ev = graphFlowEvidence(evidence);
  } else if (evidence.form === "smt_result") {
    if (claim.kind !== "undefined-corner")
      throw new FindingFormatError("smt_result evidence is for the claim undefined-corner");
    ev = smtResultEvidence(evidence);
  } else
    throw new FindingFormatError(
      `evidence.form ${JSON.stringify(evidence.form)} is not built: probe, counterexample, disagreement, smt_result and graph_flow are (#1693)`,
    );

  let klass: FindingRecord["class"];
  if (json.class !== undefined) {
    const c = json.class;
    if (!isObject(c)) throw new FindingFormatError("class is not an object");
    only("class", c, ["cwe", "impact", "severity", "aliases"]);
    if (c.cwe !== undefined && (typeof c.cwe !== "string" || !/^CWE-\d+$/.test(c.cwe)))
      throw new FindingFormatError("class.cwe is not CWE-<n>");
    if (c.impact !== undefined && !IMPACTS.includes(c.impact as string))
      throw new FindingFormatError(`class.impact is not one of ${IMPACTS.join(", ")}`);
    if (c.severity !== undefined) text("class.severity", c.severity);
    if (
      c.aliases !== undefined &&
      (!Array.isArray(c.aliases) || !c.aliases.every((a) => typeof a === "string" && a !== ""))
    )
      throw new FindingFormatError("class.aliases is not a list of names");
    klass = c as FindingRecord["class"];
  }
  const summary = json.summary === undefined ? undefined : text("summary", json.summary);

  return {
    subject: subj,
    claim: { kind: claim.kind as FindingClaimKind, statement },
    trigger: { inputs, by, ...(params !== undefined ? { params } : {}) },
    evidence: ev,
    ...(klass !== undefined ? { class: klass } : {}),
    ...(summary !== undefined ? { summary } : {}),
  };
}

const hash = (s: string): string => bytesToHex(blake3(new TextEncoder().encode(s)));

/** The hash of a finding's evidence (its manifest, canonical JSON). */
export function evidenceRoot(evidence: FindingEvidence): string {
  return hash(canonicalJson(evidence));
}

/**
 * A finding's id (FINDINGS.md): BLAKE3 of the canonical JSON of its subject, claim, trigger and
 * evidence root. `class` and `summary` are outside it.
 */
export function findingId(f: FindingRecord): string {
  return hash(
    canonicalJson({
      subject: f.subject,
      claim: f.claim,
      trigger: f.trigger,
      evidence_root: evidenceRoot(f.evidence),
    }),
  );
}

/**
 * musl's library (C_LIBRARY) as far as the given sources and its startup reach: linking all of it
 * transpiles every atom it has.
 */
export function libraryReaching(sources: readonly string[]): CLibrary {
  const atoms = C_LIBRARY.atoms;
  const reach = new Set<string>();
  const todo = [...C_LIBRARY.init];
  for (const src of sources)
    for (const m of src.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) todo.push(m[1] as string);
  while (todo.length > 0) {
    const name = todo.pop() as string;
    if (reach.has(name) || !Object.hasOwn(atoms, name)) continue;
    reach.add(name);
    for (const m of (atoms[name]?.source ?? "").matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g))
      todo.push(m[1] as string);
  }
  return {
    ...C_LIBRARY,
    atoms: Object.fromEntries(Object.entries(atoms).filter(([n]) => reach.has(n))),
  };
}

/** A closure's run over the C memory model. */
export type CClosureRun =
  | { readonly returned: string }
  | { readonly trapped: "store" | "load" | "memory"; readonly message: string }
  | { readonly threw: string }
  /** It could not be run as it is: the reason. Never a verdict. */
  | { readonly unrunnable: string };

/**
 * A stored closure of raised C (or C++ or Rust) atoms, each lowered to TypeScript and linked by
 * name over one C memory with musl's library (`linkRaised`), its statics defined, the library's
 * startup run; then `entry` called with `args`. A closure that is not plain functions (a module
 * atom), or whose links do not all name a function of the closure, the library or the leaves, is
 * unrunnable: it is never run with a name standing in for another.
 */
export function runCClosure(
  closure: GraphClosure,
  entry: string,
  args: readonly (number | bigint)[] = [],
): CClosureRun {
  const functions: { name: string; typescript: string; links: string[] }[] = [];
  const byName = new Map<string, string>();
  for (const a of closure.atoms) {
    if (a.module !== undefined) return { unrunnable: `${a.name} is a module, not a C function` };
    const had = byName.get(a.name);
    if (had !== undefined && had !== a.graphRoot)
      return { unrunnable: `two atoms of the closure are named ${a.name}` };
    if (had !== undefined) continue;
    byName.set(a.name, a.graphRoot ?? a.name);
    let typescript: string;
    try {
      typescript = emitTypeScript(a.graph, undefined, { name: "f" })
        .split("\n")
        .filter((line) => !/^import\s/.test(line))
        .join("\n");
    } catch (e) {
      return { unrunnable: `${a.name} does not lower to TypeScript: ${(e as Error).message}` };
    }
    functions.push({ name: a.name, typescript, links: [] });
  }
  if (!byName.has(entry)) return { unrunnable: `the closure has no function ${entry}` };
  const library = libraryReaching(functions.map((f) => f.typescript));
  // (Each link names a function by its symbol: it must be one of the closure's, or the library's.)
  for (const a of closure.atoms)
    for (const n of a.graph.nodes) {
      const d = n.diamond;
      if (d?.spec === undefined) continue;
      if (!byName.has(d.symbol) && !Object.hasOwn(library.atoms, d.symbol))
        return { unrunnable: `${a.name} calls ${d.symbol}, which the closure does not hold` };
    }
  let linked: ReturnType<typeof linkRaised>;
  try {
    linked = linkRaised(
      {
        language: "c",
        functions,
        statics: new Map(closure.statics ?? []),
        initializers: [],
        externals: [],
        refused: [],
      } as unknown as RaiseResult,
      library,
    );
  } catch (e) {
    return { unrunnable: `the closure could not be linked: ${(e as Error).message}` };
  }
  try {
    const v = linked.call(entry, ...args);
    return { returned: typeof v === "boolean" ? (v ? "1" : "0") : String(v) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/^no atom or leaf for /.test(message)) return { unrunnable: message };
    if (e instanceof CMemoryTrap) {
      const m = /^memory trap: (store|load) /.exec(message);
      return { trapped: (m?.[1] as "store" | "load" | undefined) ?? "memory", message };
    }
    return { threw: message };
  }
}

/** Whether a run is the verdict a probe states. */
export function runMatches(run: CClosureRun, verdict: ProbeVerdict): boolean {
  if ("trap" in verdict) return "trapped" in run && run.trapped === verdict.trap;
  return "returned" in run && run.returned === verdict.returns;
}

/** A run, for a person. */
export function describeRun(run: CClosureRun): string {
  if ("returned" in run) return `returned ${run.returned}`;
  if ("trapped" in run) return `trapped: ${run.message}`;
  if ("threw" in run) return `threw: ${run.threw}`;
  return `unrunnable: ${run.unrunnable}`;
}
