// SPDX-License-Identifier: Apache-2.0
/**
 * Findings over a registry (#1693, docs/FINDINGS.md phase 1): checking a finding's evidence before
 * it is stored, and the audit of a root, which findings its closure contains and by what chain of
 * links it reaches each.
 *
 * The closure is the one `yakcc emit` collects (`collectClosure`): an audit reports what an emit of
 * the same root would contain, through the same choice of implementation for each link.
 */
import type { SpecYak } from "@yakcc/contracts";
import {
  type CClosureRun,
  type CounterexampleEvidence,
  type DisagreementEvidence,
  type FindingRecord,
  type FindingRef,
  type FlowWitness,
  type GraphClosure,
  type GraphFlowEvidence,
  type ProbeEvidence,
  type SmtResultEvidence,
  type Triggerable,
  checkFlowWitness,
  describeRun,
  emitClosure,
  emitTypeScript,
  findingId,
  flowWitness,
  liftAtom,
  parseFinding,
  runCClosure,
  runMatches,
  triggerableIn,
} from "@yakcc/duc";
import type { FindingRow, FindingStatus, ImprovementRecord, Registry } from "@yakcc/registry";
import { l2Counterexamples } from "@yakcc/shave";
import { type GraphRootRef, collectClosure } from "./emit-root.js";
import { type RootL2, verifyRootL2 } from "./l2-roots.js";

/** What checking a finding gave: the status to store it with, or why it is refused. */
export type FindingCheck =
  | {
      readonly id: string;
      readonly status: FindingStatus;
      /** What checked it and what it saw, for the record. */
      readonly checkedBy: string;
      /** The probe's run; for a counterexample, the subject's result; none for an SMT result. */
      readonly run?: CClosureRun | CounterexampleRun;
    }
  | { readonly id: string; readonly refused: string };

/**
 * A check's outcome inside this module: a `FindingCheck`, or the evidence ran and its claim does not
 * hold on what it ran on. Through `checkFinding` that is a refusal; through `checkFix` it is the fix.
 */
export type Checked = FindingCheck | { readonly id: string; readonly holdsNot: string };

const asFindingCheck = (c: Checked): FindingCheck =>
  "holdsNot" in c ? { id: c.id, refused: c.holdsNot } : c;

/** Who checks: the tool and the check's version. */
export const FINDING_CHECKER = "yakcc finding check@1";

/** What the subject returned on a counterexample's arguments, as text (at most 48 characters). */
export interface CounterexampleRun {
  readonly result: string;
}

/**
 * A sandbox for TypeScript or JavaScript with no host globals (the caller's; the CLI's runs
 * `@yakcc/mcp-registry/behavior`): load `name` from `code` and call it on `args`, in the tagged-value
 * codec, giving the result as JSON, or the failure.
 */
export type FindingSandbox = (
  code: string,
  name: string,
  args: readonly unknown[],
) =>
  | {
      readonly ok: true;
      /** The result, read back; undefined when it was too long to keep. */
      readonly value: unknown;
      /** The encoded result's JSON, or its sha256 when long: equal for equal results. */
      readonly key: string;
    }
  | { readonly ok: false; readonly error: string };

export interface CheckOptions {
  /** Needed for counterexample evidence: without one, such a finding is refused. */
  readonly sandbox?: FindingSandbox;
}

/**
 * A finding's evidence, re-run (FINDINGS.md, Receiver checks, cheapest first). Any failure refuses
 * it; a finding that passes is `reproduced`.
 *
 * - **probe:** its subject and its probe are stored; the probe's closure contains the subject; the
 *   probe, run over the C memory model, gives the stated verdict.
 * - **counterexample:** its subject is stored; the subject's contract has the postcondition named;
 *   the contract's preconditions hold on the arguments; the subject's closure, emitted as
 *   `yakcc emit --target ts` emits it and run in the sandbox, returns a result on which that
 *   postcondition is false. The conditions are lifted and emitted as atoms are, so what runs is the
 *   strict subset.
 */
export async function checkFinding(
  registry: Registry,
  finding: FindingRecord,
  options: CheckOptions = {},
): Promise<FindingCheck> {
  const id = findingId(finding);
  const refuse = (refused: string): FindingCheck => ({ id, refused });
  const evidence = finding.evidence;
  if ("contract" in finding.subject) {
    if (evidence.form !== "disagreement")
      return refuse("a contract subject is shown by disagreement evidence only");
    return checkDisagreement(
      registry,
      finding.subject.contract,
      evidence,
      options.sandbox,
      id,
      refuse,
    );
  }
  const subject = finding.subject.implementation;
  if ((await registry.getDucImplementation(subject.specHash, subject.graphRoot)) === null)
    return refuse(`its subject ${short(subject.graphRoot)} is not in this registry`);
  if (evidence.form === "disagreement")
    return refuse("disagreement evidence is for a contract subject");
  if (evidence.form === "counterexample")
    return asFindingCheck(
      await checkCounterexample(
        registry,
        subject,
        subject.specHash,
        evidence,
        options.sandbox,
        id,
        refuse,
      ),
    );
  if (evidence.form === "smt_result")
    return checkSmtResult(registry, subject, evidence, id, refuse);
  if (evidence.form === "graph_flow")
    return checkGraphFlow(registry, subject, evidence, finding.trigger.params, id, refuse);
  return checkProbe(registry, subject, evidence, id, refuse);
}

/**
 * A flow in the graph (DEC-FINDINGS-PHASE2-001 §2): the root's closure collected as `yakcc emit`
 * collects it, the witness re-derived in it edge by edge (checkFlowWitness), from a value the program
 * does not control to the subject's parameter, which the trigger names.
 */
async function checkGraphFlow(
  registry: Registry,
  subject: FindingRef,
  evidence: GraphFlowEvidence,
  params: readonly number[] | undefined,
  id: string,
  refuse: (refused: string) => FindingCheck,
): Promise<FindingCheck> {
  const { root, witness } = evidence;
  if (params === undefined || !params.includes(witness.param))
    return refuse(`its trigger does not name the parameter the witness reaches, ${witness.param}`);
  if ((await registry.getDucImplementation(root.specHash, root.graphRoot)) === null)
    return refuse(`its root ${short(root.graphRoot)} is not in this registry`);
  let closure: GraphClosure;
  try {
    closure = await collectClosure(registry, [root]);
  } catch (e) {
    return refuse(`its root's closure could not be collected: ${(e as Error).message}`);
  }
  const top = closure.atoms.find((a) => a.graphRoot === root.graphRoot);
  const target = closure.atoms.find((a) => a.graphRoot === subject.graphRoot);
  if (top === undefined) return refuse("its root is not in its own closure");
  if (target === undefined)
    return refuse(`its root's closure does not contain its subject ${short(subject.graphRoot)}`);
  const why = checkFlowWitness(closure, top.name, target.name, witness);
  if (why !== undefined) return refuse(`its witness does not hold: ${why}`);
  const from =
    witness.source.kind === "parameter"
      ? `${top.name}'s parameter ${witness.source.index}`
      : `what a reading system call returns in ${witness.source.atom}`;
  return {
    id,
    status: "reproduced",
    checkedBy: `${from} reaches parameter ${witness.param} of ${target.name}: ${witness.steps.length} value edges re-derived, none through memory`,
  };
}

/**
 * An SMT result (DEC-FINDINGS-PHASE2-001 §1): verify-l2 run again on the subject's linked graph,
 * against the subject's contract, with the callees derived from the stored links as shave derives
 * them. Nothing the finding names is trusted: only the obligation, which must come out disproven,
 * and the encoder, which must be this verifier's.
 */
async function checkSmtResult(
  registry: Registry,
  subject: FindingRef,
  evidence: SmtResultEvidence,
  id: string,
  refuse: (refused: string) => FindingCheck,
): Promise<FindingCheck> {
  let results: RootL2[];
  try {
    results = await verifyRootL2(registry, subject.graphRoot);
  } catch (e) {
    return refuse(`verify-l2 could not run on its subject: ${(e as Error).message}`);
  }
  const mine = results.find((r) => r.specHash === subject.specHash);
  if (mine === undefined)
    return refuse(
      "verify-l2 has nothing to check on its subject: its contract states no conditions, or it links no callee with conditions",
    );
  if (mine.encoder !== evidence.encoder)
    return refuse(`its encoder is ${evidence.encoder}; this verifier is ${mine.encoder}`);
  const hit = mine.breaks.find((b) => b.obligation === evidence.obligation);
  if (hit === undefined)
    return refuse(`verify-l2 does not disprove ${evidence.obligation} on its subject`);
  return {
    id,
    status: "reproduced",
    checkedBy: `verify-l2 disproves ${evidence.obligation} (${hit.condition}) with ${JSON.stringify(hit.args)}`,
  };
}

async function checkProbe(
  registry: Registry,
  subject: FindingRef,
  evidence: ProbeEvidence,
  id: string,
  refuse: (refused: string) => FindingCheck,
): Promise<FindingCheck> {
  const { probe, entry, args, verdict } = evidence;
  if ((await registry.getDucImplementation(probe.specHash, probe.graphRoot)) === null)
    return refuse(`its probe ${short(probe.graphRoot)} is not in this registry`);
  let closure: GraphClosure;
  try {
    closure = await collectClosure(registry, [probe]);
  } catch (e) {
    return refuse(`its probe's closure could not be collected: ${(e as Error).message}`);
  }
  if (!closure.atoms.some((a) => a.graphRoot === subject.graphRoot))
    return refuse(`its probe's closure does not contain its subject ${short(subject.graphRoot)}`);
  const run = runCClosure(
    closure,
    entry,
    args.map((a) => (Number.isSafeInteger(Number(a)) ? Number(a) : BigInt(a))),
  );
  if ("unrunnable" in run) return refuse(`its probe could not be run: ${run.unrunnable}`);
  if (!runMatches(run, verdict))
    return refuse(
      `its probe does not give its verdict (${JSON.stringify(verdict)}): it ${describeRun(run)}`,
    );
  return { id, status: "reproduced", checkedBy: `${FINDING_CHECKER}: ${describeRun(run)}`, run };
}

/**
 * `contractHash` is the contract whose conditions are checked: the subject's own, or, for a fix, the
 * contract of the finding's subject, which the fix keeps (checkFix).
 */
export async function checkCounterexample(
  registry: Registry,
  subject: FindingRef,
  contractHash: string,
  evidence: CounterexampleEvidence,
  sandbox: FindingSandbox | undefined,
  id: string,
  refuse: (refused: string) => FindingCheck,
): Promise<Checked> {
  const bytes = await registry.getDucContract(contractHash);
  if (bytes === null) return refuse(`its subject's contract ${short(contractHash)} is not stored`);
  let contract: SpecYak;
  try {
    contract = JSON.parse(new TextDecoder().decode(bytes)) as SpecYak;
  } catch (e) {
    return refuse(`its subject's contract is not JSON: ${(e as Error).message}`);
  }
  const post = contract.postconditions?.[evidence.postcondition];
  if (post === undefined)
    return refuse(
      `its subject's contract has no postcondition ${evidence.postcondition} (it has ${contract.postconditions?.length ?? 0})`,
    );
  const names = (contract.inputs ?? []).map((p) => p.name);
  if (evidence.args.length !== names.length)
    return refuse(
      `it gives ${evidence.args.length} arguments; the contract takes ${names.length} (${names.join(", ")})`,
    );
  if (sandbox === undefined) return refuse("counterexample evidence needs a sandbox to run in");
  // The postcondition as a function of the contract's inputs and `result`, lifted and emitted as an
  // atom is: a condition outside the strict subset is refused.
  let postFn: string;
  try {
    postFn = condition(post, [...names, "result"], "__yk_post");
  } catch (e) {
    return refuse(`a condition of its subject's contract does not lift: ${(e as Error).message}`);
  }
  const unmet = preconditionsUnmet(contract, names, evidence.args, sandbox, "its subject's");
  if (unmet !== undefined) return refuse(unmet);
  let source: { code: string; name: string };
  try {
    source = closureTypeScript(await collectClosure(registry, [subject]));
  } catch (e) {
    return refuse(`its subject's closure could not be emitted: ${(e as Error).message}`);
  }
  const ran = sandbox(
    [
      source.code,
      postFn,
      // The result as text for the record, at most 48 characters, and whether the postcondition holds.
      `function __yk_cx(...a) { const result = ${source.name}(...a); let text; try { text = typeof result === "bigint" ? \`\${result}n\` : JSON.stringify(result) ?? String(result); } catch (e) { text = String(result); } return [__yk_post(...a, result) === true, text.slice(0, 48)]; }`,
    ].join("\n"),
    "__yk_cx",
    evidence.args,
  );
  if (!ran.ok) return refuse(`its subject gives no result on its arguments: ${ran.error}`);
  const [holds, result] = Array.isArray(ran.value) ? ran.value : [undefined, undefined];
  if (typeof holds !== "boolean" || typeof result !== "string")
    return refuse("its subject's run gave no verdict");
  if (holds)
    return {
      id,
      holdsNot: `its subject returns ${result}, on which postcondition ${evidence.postcondition} holds`,
    };
  return {
    id,
    status: "reproduced",
    checkedBy: `${FINDING_CHECKER}: returned ${result}; postcondition ${evidence.postcondition} (${post}) is false`,
    run: { result },
  };
}

/**
 * Why the arguments do not meet the contract's preconditions, or undefined when they do. Each
 * precondition is lifted and emitted as an atom is, and run in the sandbox.
 */
function preconditionsUnmet(
  contract: SpecYak,
  names: readonly string[],
  args: readonly unknown[],
  sandbox: FindingSandbox,
  whose: string,
): string | undefined {
  let pres: string[];
  try {
    pres = (contract.preconditions ?? []).map((p, i) => condition(p, names, `__yk_pre${i}`));
  } catch (e) {
    return `a condition of ${whose} contract does not lift: ${(e as Error).message}`;
  }
  const preCall = pres.map((_, i) => `__yk_pre${i}(...a) === true`).join(" && ") || "true";
  const held = sandbox(
    [...pres, `function __yk_pres(...a) { return ${preCall}; }`].join("\n"),
    "__yk_pres",
    args,
  );
  if (!held.ok) return `${whose} preconditions could not be evaluated: ${held.error}`;
  if (held.value !== true) return `its arguments do not meet ${whose} contract's preconditions`;
  return undefined;
}

async function checkDisagreement(
  registry: Registry,
  contractHash: string,
  evidence: DisagreementEvidence,
  sandbox: FindingSandbox | undefined,
  id: string,
  refuse: (refused: string) => FindingCheck,
): Promise<FindingCheck> {
  for (const impl of evidence.implementations)
    if ((await registry.getDucImplementation(impl.specHash, impl.graphRoot)) === null)
      return refuse(`its implementation ${short(impl.graphRoot)} is not in this registry`);
  const bytes = await registry.getDucContract(contractHash);
  if (bytes === null) return refuse(`its contract ${short(contractHash)} is not stored`);
  let contract: SpecYak;
  try {
    contract = JSON.parse(new TextDecoder().decode(bytes)) as SpecYak;
  } catch (e) {
    return refuse(`its contract is not JSON: ${(e as Error).message}`);
  }
  const names = (contract.inputs ?? []).map((p) => p.name);
  if (evidence.args.length !== names.length)
    return refuse(
      `it gives ${evidence.args.length} arguments; the contract takes ${names.length} (${names.join(", ")})`,
    );
  if (sandbox === undefined) return refuse("disagreement evidence needs a sandbox to run in");
  const unmet = preconditionsUnmet(contract, names, evidence.args, sandbox, "the");
  if (unmet !== undefined) return refuse(unmet);
  // Each implementation's result, compared by the codec's key: the encoded result's JSON, or its
  // hash when long. Values the codec writes alike (0 and -0) are not a disagreement.
  const keys: string[] = [];
  for (const impl of evidence.implementations) {
    let source: { code: string; name: string };
    try {
      source = closureTypeScript(await collectClosure(registry, [impl]));
    } catch (e) {
      return refuse(
        `implementation ${short(impl.graphRoot)} could not be emitted: ${(e as Error).message}`,
      );
    }
    const ran = sandbox(
      [source.code, `function __yk_dx(...a) { return ${source.name}(...a); }`].join("\n"),
      "__yk_dx",
      evidence.args,
    );
    if (!ran.ok)
      return refuse(`implementation ${short(impl.graphRoot)} gives no result: ${ran.error}`);
    keys.push(ran.key);
  }
  const [a, b] = keys as [string, string];
  if (a === b) return refuse(`both implementations return ${a.slice(0, 48)}`);
  const result = `${short(evidence.implementations[0].graphRoot)} returned ${a.slice(0, 48)}, ${short(evidence.implementations[1].graphRoot)} returned ${b.slice(0, 48)}`;
  return {
    id,
    status: "reproduced",
    checkedBy: `${FINDING_CHECKER}: ${result}; both meet the contract's preconditions`,
    run: { result },
  };
}

/** A contract's condition as an emitted function `name(names...)` returning the expression. */
function condition(source: string, names: readonly string[], name: string): string {
  return emitTypeScript(
    liftAtom(`function ${name}(${names.join(", ")}) { return (${source}); }`),
    undefined,
    {
      name,
    },
  )
    .split("\n")
    .filter((l) => !l.startsWith("import "))
    .join("\n");
}

/**
 * A closure as `yakcc emit --target ts` emits it, as one source, with the function it exports. The
 * file's leading comment lines go: they name how its modules load, which a sandbox's no-imports
 * check reads as a call.
 */
export function closureTypeScript(closure: GraphClosure): { code: string; name: string } {
  const source = emitClosure(closure, "ts")
    .filter((f) => f.path.endsWith(".ts") && !f.path.endsWith(".d.ts"))
    .map((f) =>
      typeof f.contents === "string" ? f.contents : new TextDecoder().decode(f.contents),
    )
    .join("\n");
  const lines = source.split("\n");
  let start = 0;
  while (start < lines.length && /^\s*\/\//.test(lines[start] as string)) start++;
  const name = closure.exports[0];
  if (name === undefined) throw new Error("the closure exports nothing");
  return { code: lines.slice(start).join("\n"), name };
}

/** What filing findings from verify-l2 did: each finding stored, and each counterexample refused. */
export interface L2Filing {
  readonly filed: readonly {
    readonly id: string;
    readonly name: string;
    readonly checkedBy: string;
  }[];
  readonly kept: number;
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
}

/**
 * Findings filed from verify-l2 (#1693 phase 2): for each block with a disproven obligation kept at
 * or after `since`, verify-l2 is run again on its source, and each postcondition it disproves with
 * a confirmed counterexample becomes a `violates-contract` finding with counterexample evidence
 * against the block's implementation. Each is checked as `yakcc finding submit` checks it, and
 * stored if it reproduces; one already stored is kept.
 */
export async function fileL2Findings(
  registry: Registry,
  options: CheckOptions & { readonly since?: number } = {},
): Promise<L2Filing> {
  const filed: { id: string; name: string; checkedBy: string }[] = [];
  const refused: { name: string; reason: string }[] = [];
  let kept = 0;
  if (typeof registry.storeFinding !== "function") return { filed, kept, refused };
  for (const d of (await registry.listL2Disproven?.(options.since)) ?? []) {
    const block = await registry.getBlock(d.merkleRoot);
    if (block === null) continue;
    let spec: SpecYak;
    try {
      spec = JSON.parse(new TextDecoder().decode(block.specCanonicalBytes)) as SpecYak;
    } catch {
      continue;
    }
    const name = spec.name;
    let found: Awaited<ReturnType<typeof l2Counterexamples>>;
    try {
      found = await l2Counterexamples(block.implSource, spec);
    } catch (e) {
      refused.push({ name, reason: `verify-l2: ${(e as Error).message}` });
      continue;
    }
    const inputs = (spec.inputs ?? []).map((p) => p.name);
    for (const cx of found) {
      const finding: FindingRecord = {
        subject: { implementation: { specHash: d.specHash, graphRoot: d.graphRoot } },
        claim: {
          kind: "violates-contract",
          statement: `${name} breaks its postcondition ${cx.postcondition}: ${cx.condition}`,
        },
        trigger: {
          inputs: inputs.length > 0 ? inputs : ["no input"],
          by: "the arguments verify-l2 found",
          ...(inputs.length > 0 ? { params: inputs.map((_, i) => i) } : {}),
        },
        evidence: { form: "counterexample", postcondition: cx.postcondition, args: cx.args },
        class: { impact: "wrong-result" },
        summary:
          "Filed from verify-l2: a counterexample the solver found and running the atom confirmed.",
      };
      const check = await checkFinding(registry, finding, options);
      if ("refused" in check) {
        refused.push({ name, reason: check.refused });
        continue;
      }
      if ((await registry.getFinding?.(check.id)) != null) {
        kept++;
        continue;
      }
      await registry.storeFinding(findingRow(finding, check));
      filed.push({ id: check.id, name, checkedBy: check.checkedBy });
    }
  }
  // Named roots (DEC-FINDINGS-PHASE2-001 §1): each call verify-l2 found can break its callee's
  // precondition, run on the root's linked graph, is an `undefined-corner` finding with
  // `smt_result` evidence against the root's implementation of the contract it was checked against.
  for (const d of (await registry.listL2RootDisproven?.(options.since)) ?? []) {
    const bytes = await registry.getDucContract(d.specHash);
    if (bytes === null) continue;
    let spec: SpecYak;
    try {
      spec = JSON.parse(new TextDecoder().decode(bytes)) as SpecYak;
    } catch {
      continue;
    }
    const name = spec.name;
    let results: RootL2[];
    try {
      results = await verifyRootL2(registry, d.graphRoot);
    } catch (e) {
      refused.push({ name, reason: `verify-l2: ${(e as Error).message}` });
      continue;
    }
    const mine = results.find((r) => r.specHash === d.specHash);
    const inputs = (spec.inputs ?? []).map((p) => p.name);
    for (const b of mine?.breaks ?? []) {
      const m = /^call_(.+)_\d+_pre_(\d+)$/.exec(b.obligation);
      const finding: FindingRecord = {
        subject: { implementation: { specHash: d.specHash, graphRoot: d.graphRoot } },
        claim: {
          kind: "undefined-corner",
          statement: `${name} can call ${m?.[1] ?? "a callee"} outside its precondition ${m?.[2] ?? "?"}: ${b.condition}`,
        },
        trigger: {
          inputs: inputs.length > 0 ? inputs : ["no input"],
          by: "the arguments verify-l2 found",
          ...(inputs.length > 0 ? { params: inputs.map((_, i) => i) } : {}),
        },
        evidence: {
          form: "smt_result",
          obligation: b.obligation,
          encoder: mine?.encoder ?? "",
          args: b.args,
        },
        class: { impact: "wrong-result" },
        summary:
          "Filed from verify-l2 on a named root: a call the solver found can break its callee's precondition.",
      };
      const check = await checkFinding(registry, finding, options);
      if ("refused" in check) {
        refused.push({ name, reason: check.refused });
        continue;
      }
      if ((await registry.getFinding?.(check.id)) != null) {
        kept++;
        continue;
      }
      await registry.storeFinding(findingRow(finding, check));
      filed.push({ id: check.id, name, checkedBy: check.checkedBy });
    }
  }
  return { filed, kept, refused };
}

/** At most this many of a link's disagreements are tried, each on every postcondition of each side. */
export const DISAGREEMENTS_TRIED = 4;

/**
 * Findings filed from a disagreement (#1693 phase 2, corroboration): two roots a near equivalence
 * link says disagree on some inputs. On each such input, each side whose result breaks one of its
 * own contract's postconditions is the subject of a `violates-contract` finding with counterexample
 * evidence, checked as `yakcc finding submit` checks it and stored if it reproduces. When the two
 * are implementations of one contract, the disagreement is also an `undefined-corner` finding
 * against that contract, with disagreement evidence. Two roots of different contracts that differ
 * are two needs, not a contract left open.
 */
export async function fileDisagreementFindings(
  registry: Registry,
  link: {
    readonly a: string;
    readonly b: string;
    readonly counterexamples: readonly { readonly input: unknown }[];
  },
  options: CheckOptions = {},
): Promise<Pick<L2Filing, "filed" | "kept">> {
  const filed: { id: string; name: string; checkedBy: string }[] = [];
  let kept = 0;
  if (typeof registry.storeFinding !== "function") return { filed, kept };
  const inputs = link.counterexamples
    .map((c) => c.input)
    .filter((i): i is unknown[] => Array.isArray(i))
    .slice(0, DISAGREEMENTS_TRIED);
  if (inputs.length === 0) return { filed, kept };
  for (const [side, other] of [
    [link.a, link.b],
    [link.b, link.a],
  ] as const) {
    for (const impl of await registry.findDucImplementationsByRoot(side)) {
      const bytes = await registry.getDucContract(impl.specHash);
      if (bytes === null) continue;
      let spec: SpecYak;
      try {
        spec = JSON.parse(new TextDecoder().decode(bytes)) as SpecYak;
      } catch {
        continue;
      }
      const names = (spec.inputs ?? []).map((p) => p.name);
      for (const args of inputs) {
        if (args.length !== names.length) continue;
        for (const [i, condition] of (spec.postconditions ?? []).entries()) {
          const finding: FindingRecord = {
            subject: { implementation: { specHash: impl.specHash, graphRoot: side } },
            claim: {
              kind: "violates-contract",
              statement: `${spec.name} breaks its postcondition ${i}: ${condition}`,
            },
            trigger: {
              inputs: names.length > 0 ? names : ["no input"],
              by: `an input on which it and ${other.slice(0, 12)} disagree`,
              ...(names.length > 0 ? { params: names.map((_, k) => k) } : {}),
            },
            evidence: { form: "counterexample", postcondition: i, args },
            class: { impact: "wrong-result" },
            summary:
              "Filed from corroboration: a near-equivalent implementation gave a different result on this input.",
          };
          const check = await checkFinding(registry, finding, options);
          if ("refused" in check) continue;
          if ((await registry.getFinding?.(check.id)) != null) {
            kept++;
            continue;
          }
          await registry.storeFinding(findingRow(finding, check));
          filed.push({ id: check.id, name: spec.name, checkedBy: check.checkedBy });
        }
      }
    }
  }
  // Two implementations of one contract that differ on an input it allows: the contract leaves
  // that input open (DEC-FINDINGS-PHASE2-001, 3), whether or not a side also broke a postcondition.
  const specsOf = async (root: string) =>
    new Set((await registry.findDucImplementationsByRoot(root)).map((i) => i.specHash));
  const theirs = await specsOf(link.b);
  for (const contract of await specsOf(link.a)) {
    if (!theirs.has(contract)) continue;
    const bytes = await registry.getDucContract(contract);
    if (bytes === null) continue;
    let spec: SpecYak;
    try {
      spec = JSON.parse(new TextDecoder().decode(bytes)) as SpecYak;
    } catch {
      continue;
    }
    const names = (spec.inputs ?? []).map((p) => p.name);
    for (const args of inputs) {
      if (args.length !== names.length) continue;
      const finding: FindingRecord = {
        subject: { contract },
        claim: {
          kind: "undefined-corner",
          statement: `${spec.name}'s contract leaves an input open: two implementations of it differ there`,
        },
        trigger: {
          inputs: names.length > 0 ? names : ["no input"],
          by: "an input on which two implementations of the contract disagree",
          ...(names.length > 0 ? { params: names.map((_, k) => k) } : {}),
        },
        evidence: {
          form: "disagreement",
          implementations: [
            { specHash: contract, graphRoot: link.a },
            { specHash: contract, graphRoot: link.b },
          ],
          args,
        },
        class: { impact: "wrong-result" },
        summary:
          "Filed from corroboration: two implementations of the same contract return different results on an input it allows.",
      };
      const check = await checkFinding(registry, finding, options);
      if ("refused" in check) continue;
      if ((await registry.getFinding?.(check.id)) != null) {
        kept++;
        continue;
      }
      await registry.storeFinding(findingRow(finding, check));
      filed.push({ id: check.id, name: spec.name, checkedBy: check.checkedBy });
    }
  }
  return { filed, kept };
}

/** A finding carried to the roots a re-shave replaced its roots with, or why it was not. */
export type Carried =
  | {
      readonly from: string;
      readonly id: string;
      readonly status: FindingStatus;
      readonly checkedBy: string;
      readonly kept: boolean;
    }
  | { readonly from: string; readonly refused: string };

/**
 * The findings on roots a re-shave replaced (`superseded`, old root to new), carried to the new
 * roots (#2882): every implementation the record names (its subject, a probe, a flow's root) that
 * was replaced is named by its successor, with the successor's contract, and the record is checked
 * again as `yakcc finding submit` checks it. Stored only where it reproduces; nothing is copied
 * unchecked, and the finding on the old root stays where it is.
 */
export async function carryFindings(
  registry: Registry,
  superseded: readonly { readonly oldRoot: string; readonly newRoot: string }[],
  options: CheckOptions = {},
): Promise<readonly Carried[]> {
  if (superseded.length === 0 || registry.findingsAbout === undefined) return [];
  const next = new Map<string, string>();
  for (const s of superseded) if (s.oldRoot !== s.newRoot) next.set(s.oldRoot, s.newRoot);
  for (const [from, to] of await calleeSuccessors(registry, next))
    if (!next.has(from)) next.set(from, to);
  const later = (await registry.successorsOf?.([...next.values()])) ?? new Map<string, string>();
  const successor = (root: string): string | undefined => {
    const n = next.get(root);
    return n === undefined ? undefined : (later.get(n) ?? n);
  };
  const out: Carried[] = [];
  for (const row of await registry.findingsAbout([...next.keys()])) {
    let record: FindingRecord;
    try {
      record = parseFinding(JSON.parse(row.record));
    } catch (e) {
      out.push({ from: row.id, refused: `its record does not parse: ${(e as Error).message}` });
      continue;
    }
    const carried = await withSuccessors(registry, record, successor);
    if ("refused" in carried) {
      out.push({ from: row.id, refused: carried.refused });
      continue;
    }
    const check = await checkFinding(registry, carried.record, options);
    if ("refused" in check) {
      out.push({ from: row.id, refused: `does not reproduce on the new roots: ${check.refused}` });
      continue;
    }
    const had = (await registry.getFinding?.(check.id)) ?? null;
    if (had === null) await registry.storeFinding?.(findingRow(carried.record, check));
    out.push({
      from: row.id,
      id: check.id,
      status: check.status,
      checkedBy: check.checkedBy,
      kept: had !== null,
    });
  }
  return out;
}

/**
 * The successors of the functions replaced roots call, where a finding is about one (#2882): a
 * finding's subject is often not a catalogued root but a function one calls (zlib's inflate, under
 * the probe that calls it). Two ways to name its successor, from the closures of the roots this
 * shave replaced:
 * - by name: the function a replaced root's old closure reached under the subject's name, and its
 *   new closure reaches under that name, one in each (an edit to the callee gives it a new graph
 *   and often a new contract, and so its callers new roots);
 * - by contract: a call is linked to a contract, so after a re-shave the old and the new roots'
 *   closures alike resolve the subject's contract to its newest implementation (a format change
 *   keeps the contract and changes the graph); where the new closures resolve it to one other
 *   graph, that one.
 * None where the two disagree or either names several. Which graph only chooses what the finding
 * is checked against: it is stored only where it reproduces there. Closures are collected only
 * where the registry holds a finding.
 */
async function calleeSuccessors(
  registry: Registry,
  replaced: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, string>> {
  const subjects = ((await registry.findingSubjects?.()) ?? []).filter(
    (s) => !replaced.has(s.graphRoot),
  );
  if (subjects.length === 0) return new Map();
  const subjectRoots = new Set(subjects.map((s) => s.graphRoot));
  type Atom = { readonly name: string; readonly specHash: string; readonly graphRoot: string };
  const closures = new Map<string, readonly Atom[]>();
  const closureOf = async (graphRoot: string): Promise<readonly Atom[]> => {
    const had = closures.get(graphRoot);
    if (had !== undefined) return had;
    let atoms: Atom[] = [];
    const specHash = (await registry.findDucImplementationsByRoot(graphRoot))[0]?.specHash;
    if (specHash !== undefined)
      try {
        atoms = (await collectClosure(registry, [{ specHash, graphRoot }])).atoms.flatMap((a) =>
          a.specHash !== undefined && a.graphRoot !== undefined && a.graphRoot !== graphRoot
            ? [{ name: a.name, specHash: a.specHash, graphRoot: a.graphRoot }]
            : [],
        );
      } catch {
        // (A closure that does not collect names no successor.)
      }
    closures.set(graphRoot, atoms);
    return atoms;
  };
  const found = new Map<string, string | null>();
  const offer = (from: string, to: string | undefined): void => {
    if (to === undefined || to === from) return;
    const had = found.get(from);
    found.set(from, had === undefined || had === to ? to : null);
  };
  const only = (atoms: readonly Atom[], keep: (a: Atom) => boolean): string | undefined => {
    const roots = new Set(atoms.filter(keep).map((a) => a.graphRoot));
    const [one] = roots;
    return roots.size === 1 ? one : undefined;
  };
  for (const [oldRoot, newRoot] of replaced) {
    const before = await closureOf(oldRoot);
    for (const a of before)
      if (subjectRoots.has(a.graphRoot) && only(before, (b) => b.name === a.name) === a.graphRoot)
        offer(
          a.graphRoot,
          only(await closureOf(newRoot), (b) => b.name === a.name),
        );
  }
  const open = new Map<string, Set<string>>();
  for (const s of subjects)
    if ((await registry.listDucImplementations(s.specHash)).length > 1)
      open.set(s.specHash, (open.get(s.specHash) ?? new Set()).add(s.graphRoot));
  if (open.size > 0) {
    const after = (
      await Promise.all([...new Set(replaced.values())].map((r) => closureOf(r)))
    ).flat();
    for (const [spec, froms] of open) {
      const to = only(after, (a) => a.specHash === spec);
      for (const from of froms) offer(from, to);
    }
  }
  return new Map(
    [...found].flatMap(([from, to]) => (to === null ? [] : [[from, to] as [string, string]])),
  );
}

/**
 * A finding record with every implementation it names that has a successor named by that
 * successor: the same contract where the successor implements it, otherwise the successor's one
 * contract. Refused where the successor implements several and none is the old one.
 */
async function withSuccessors(
  registry: Registry,
  record: FindingRecord,
  successor: (root: string) => string | undefined,
): Promise<{ readonly record: FindingRecord } | { readonly refused: string }> {
  const refs = new Map<string, FindingRef>();
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) for (const x of v) visit(x);
    else if (v !== null && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.specHash === "string" && typeof o.graphRoot === "string") {
        refs.set(`${o.specHash}:${o.graphRoot}`, { specHash: o.specHash, graphRoot: o.graphRoot });
        return;
      }
      for (const x of Object.values(o)) visit(x);
    }
  };
  visit(record);
  const to = new Map<string, FindingRef>();
  for (const [key, ref] of refs) {
    const root = successor(ref.graphRoot);
    if (root === undefined) continue;
    const specs = (await registry.findDucImplementationsByRoot(root)).map((r) => r.specHash);
    const spec = specs.includes(ref.specHash)
      ? ref.specHash
      : new Set(specs).size === 1
        ? specs[0]
        : undefined;
    if (spec === undefined)
      return {
        refused: `${short(root)}, which replaced ${short(ref.graphRoot)}, implements ${new Set(specs).size === 0 ? "no stored contract" : "several contracts, none of them the old one"}`,
      };
    to.set(key, { specHash: spec, graphRoot: root });
  }
  if (to.size === 0) return { refused: "it names no replaced root" };
  const rewrite = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rewrite);
    if (v !== null && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.specHash === "string" && typeof o.graphRoot === "string")
        return to.get(`${o.specHash}:${o.graphRoot}`) ?? o;
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, rewrite(x)]));
    }
    return v;
  };
  return { record: parseFinding(rewrite(record)) };
}

/** A checked finding as the registry stores it. */
export function findingRow(finding: FindingRecord, check: FindingCheck): FindingRow {
  if ("refused" in check) throw new Error(`a refused finding is not stored: ${check.refused}`);
  return {
    id: check.id,
    record: JSON.stringify(finding),
    status: check.status,
    checkedBy: check.checkedBy,
    subjects: subjectsOf(finding),
  };
}

/**
 * The implementations a stored finding is indexed by: its subject (and a probe other than it); for
 * a contract, the implementations its evidence ran.
 */
function subjectsOf(finding: FindingRecord): FindingRow["subjects"] {
  const subject = finding.subject;
  const evidence = finding.evidence;
  if ("contract" in subject)
    return evidence.form === "disagreement"
      ? evidence.implementations.map((r) => ({ ...r, role: "subject" as const }))
      : [];
  return [
    { ...subject.implementation, role: "subject" },
    ...(evidence.form === "probe" && evidence.probe.graphRoot !== subject.implementation.graphRoot
      ? [{ ...evidence.probe, role: "probe" as const }]
      : []),
  ];
}

/** One finding an audited root's closure contains. */
export interface AuditHit {
  readonly finding: FindingRow;
  readonly record: FindingRecord;
  /** The subject as the closure names it. */
  readonly subject: { readonly name: string; readonly graphRoot: string };
  /** The chain of links from the audited root down to the subject, each atom by name and root. */
  readonly chain: readonly { readonly name: string; readonly graphRoot: string }[];
  /**
   * Whether a value the root does not control (its parameters, what the system hands in, a
   * reference outside the closure) may reach the parameters the finding's trigger names
   * (triggerableIn). `unknown` when the trigger names none.
   */
  readonly triggerable: Triggerable;
  /**
   * When `triggerable` is `yes`, a witness that a value the root does not control does reach one
   * of those parameters (flowWitness, DEC-FINDINGS-PHASE2-001 §2): value edges a receiver re-derives,
   * none through memory. Absent when none was found, which leaves `yes` an upper bound.
   */
  readonly shown?: FlowWitness;
  /**
   * The stored fixes of the finding (#1694 phase 3): improvements of its subject whose `fix` claim
   * names it. With one, the finding is `resolved`: it still stands against the subject, and the
   * fix's root (`by`) is what to take instead.
   */
  readonly fixes: readonly ImprovementRecord[];
}

export interface Audit {
  readonly root: GraphRootRef;
  /** How many atoms the closure has. */
  readonly atoms: number;
  readonly hits: readonly AuditHit[];
  /**
   * The references the closure does not resolve (collectClosure's holes): a finding in what they
   * would link is not seen, and each is a value from outside for `triggerable`.
   */
  readonly holes: readonly { readonly symbol: string; readonly kind: string }[];
}

/**
 * The audit of a root (FINDINGS.md, Seeing the findings in a project): the findings whose subject
 * is in the root's closure, each with the chain of links from the root to it. In this phase a hit
 * is *present*: the closure follows only the references the root's atoms make, so what is present
 * is what its calls reach; telling the two apart needs an analysis of which branches run.
 */
export async function auditRoot(
  registry: Registry,
  given: GraphRootRef,
  options: { readonly substitutions?: ReadonlyMap<string, string> } = {},
): Promise<Audit> {
  const open: { symbol: string; kind: string }[] = [];
  // With substitutions (`yakcc audit --improved`), the closure the improved root collects: a root
  // that is itself replaced is audited as its replacement.
  const replaced = options.substitutions?.get(given.graphRoot);
  const root: GraphRootRef =
    replaced !== undefined
      ? {
          specHash:
            (await registry.findDucImplementationsByRoot(replaced))[0]?.specHash ?? given.specHash,
          graphRoot: replaced,
        }
      : given;
  const closure = await collectClosure(registry, [given], {
    onHoles: (hs) => {
      for (const h of hs) open.push({ symbol: h.symbol, kind: h.kind });
    },
    ...(options.substitutions !== undefined ? { substitutions: options.substitutions } : {}),
  });
  // The root itself, too: a function read from its module (#1651) is in its closure as its module's
  // atom, under the module's root, and a finding against the function is a finding against the root.
  const roots = [
    root.graphRoot,
    ...closure.atoms.flatMap((a) => (a.graphRoot !== undefined ? [a.graphRoot] : [])),
  ];
  // Every contract the root's graph implements is the root's (its own, its stated one, another
  // atom's for the same graph): a finding against any of them is a finding against the root, which
  // of them the root was named by notwithstanding.
  const rootSpecs = new Set([
    root.specHash,
    ...(await registry.findDucImplementationsByRoot(root.graphRoot)).map((r) => r.specHash),
  ]);
  const specs = [
    ...rootSpecs,
    ...closure.atoms.flatMap((a) => (a.specHash !== undefined ? [a.specHash] : [])),
  ];
  // An implementation's findings by its root; a contract's in any implementation of it.
  const rows = [
    ...new Map(
      [
        ...((await registry.findingsAbout?.(roots)) ?? []),
        ...((await registry.findingsAboutContracts?.(specs)) ?? []),
      ].map((r) => [r.id, r]),
    ).values(),
  ];
  const hits: AuditHit[] = [];
  if (rows.length === 0) return { root, atoms: closure.atoms.length, hits, holes: open };
  const top = closure.atoms.find((a) => a.graphRoot === root.graphRoot);
  const chainTo = chainsFrom(closure, root.graphRoot);
  const rootName = async (): Promise<string> =>
    ((await registry.listRootNames?.()) ?? []).find((r) => r.graphRoot === root.graphRoot)?.name ??
    `root_${root.graphRoot.slice(0, 12)}`;
  for (const finding of rows) {
    const record = JSON.parse(finding.record) as FindingRecord;
    const subject = record.subject;
    const target =
      "contract" in subject
        ? (closure.atoms.find((a) => a.specHash === subject.contract) ??
          (rootSpecs.has(subject.contract) ? top : undefined))
        : closure.atoms.find((a) => a.graphRoot === subject.implementation.graphRoot);
    if (target === undefined) {
      // The root itself, held in its closure by its module's atom: the subject is the root, and
      // the parameters its trigger names are the root's own, which its caller gives.
      const isRoot =
        top === undefined &&
        ("contract" in subject
          ? rootSpecs.has(subject.contract)
          : subject.implementation.graphRoot === root.graphRoot);
      if (!isRoot) continue;
      const name = await rootName();
      const params = record.trigger.params;
      const first = params?.[0];
      hits.push({
        finding,
        record,
        subject: { name, graphRoot: root.graphRoot },
        chain: [{ name, graphRoot: root.graphRoot }],
        triggerable:
          first === undefined
            ? { verdict: "unknown", why: "the finding's trigger names no parameters" }
            : { verdict: "yes", by: { kind: "parameter", index: first } },
        fixes:
          "implementation" in subject ? await fixesOf(registry, finding.id, root.graphRoot) : [],
      });
      continue;
    }
    const want = target.graphRoot ?? "";
    const chain = chainTo(target.name);
    const params = record.trigger.params;
    const triggerable: Triggerable =
      params === undefined
        ? { verdict: "unknown", why: "the finding's trigger names no parameters" }
        : top === undefined
          ? { verdict: "unknown", why: "the root is not in its closure" }
          : triggerableIn(closure, top.name, target.name, params);
    let shown: FlowWitness | undefined;
    if (triggerable.verdict === "yes" && top !== undefined)
      for (const p of params ?? []) {
        shown = flowWitness(closure, top.name, target.name, p);
        if (shown !== undefined) break;
      }
    hits.push({
      finding,
      record,
      subject: { name: target.name, graphRoot: want },
      chain,
      triggerable,
      ...(shown !== undefined ? { shown } : {}),
      fixes: "implementation" in subject ? await fixesOf(registry, finding.id, want) : [],
    });
  }
  return { root, atoms: closure.atoms.length, hits, holes: open };
}

/**
 * The chain of links from a closure's root down to an atom, each atom by name and root: the
 * shortest, breadth first, by the names the atoms' links call (the closure names a function by its
 * symbol). An atom the root does not reach by its calls is its own chain.
 */
export function chainsFrom(
  closure: GraphClosure,
  rootGraphRoot: string,
): (name: string) => { name: string; graphRoot: string }[] {
  const byName = new Map(closure.atoms.map((a) => [a.name, a]));
  const top = closure.atoms.find((a) => a.graphRoot === rootGraphRoot);
  const from = new Map<string, string | null>();
  const queue: string[] = [];
  if (top !== undefined) {
    from.set(top.name, null);
    queue.push(top.name);
  }
  while (queue.length > 0) {
    const name = queue.shift() as string;
    for (const n of byName.get(name)?.graph.nodes ?? []) {
      const callee = n.diamond?.spec !== undefined ? n.diamond.symbol : undefined;
      if (callee === undefined || from.has(callee) || !byName.has(callee)) continue;
      from.set(callee, name);
      queue.push(callee);
    }
  }
  return (name) => {
    const chain: { name: string; graphRoot: string }[] = [];
    for (let at: string | null | undefined = name; at != null; at = from.get(at)) {
      chain.unshift({ name: at, graphRoot: byName.get(at)?.graphRoot ?? "" });
      if (!from.has(at)) break;
    }
    return chain;
  };
}

/** The improvements available in a root's closure: each atom's, with the chain down to it. */
export interface ImprovementsIn {
  readonly root: GraphRootRef;
  /** How many atoms the closure has. */
  readonly atoms: number;
  readonly hits: readonly {
    /** The atom improved upon, as the closure names it. */
    readonly atom: { readonly name: string; readonly graphRoot: string };
    readonly chain: readonly { readonly name: string; readonly graphRoot: string }[];
    readonly improvements: readonly ImprovementRecord[];
  }[];
  /** The references the closure does not resolve: an improvement in what they would link is not seen. */
  readonly holes: readonly { readonly symbol: string; readonly kind: string }[];
}

/**
 * Every improvement registered for an atom of a root's closure (IMPROVEMENTS.md "Seeing and taking
 * improvements", #1694): what swapping a sub-graph could take, each with the chain of links from the
 * root down to the atom it replaces. The root's own come first; a closure with holes is listed as
 * far as it goes.
 */
export async function improvementsIn(
  registry: Registry,
  root: GraphRootRef,
): Promise<ImprovementsIn> {
  const open: { symbol: string; kind: string }[] = [];
  const closure = await collectClosure(registry, [root], {
    onHoles: (hs) => {
      for (const h of hs) open.push({ symbol: h.symbol, kind: h.kind });
    },
  });
  const chainTo = chainsFrom(closure, root.graphRoot);
  const hits: ImprovementsIn["hits"][number][] = [];
  const seen = new Set<string>();
  // The root's own, first: it may be in its closure only as its module's atom (#1651).
  if (!closure.atoms.some((a) => a.graphRoot === root.graphRoot)) {
    seen.add(root.graphRoot);
    const own = (await registry.listImprovementsOf?.(root.graphRoot)) ?? [];
    if (own.length > 0) {
      const name =
        ((await registry.listRootNames?.()) ?? []).find((r) => r.graphRoot === root.graphRoot)
          ?.name ?? `root_${root.graphRoot.slice(0, 12)}`;
      hits.push({
        atom: { name, graphRoot: root.graphRoot },
        chain: [{ name, graphRoot: root.graphRoot }],
        improvements: own,
      });
    }
  }
  for (const a of closure.atoms) {
    const graphRoot = a.graphRoot;
    if (graphRoot === undefined || seen.has(graphRoot)) continue;
    seen.add(graphRoot);
    const improvements = (await registry.listImprovementsOf?.(graphRoot)) ?? [];
    if (improvements.length === 0) continue;
    hits.push({ atom: { name: a.name, graphRoot }, chain: chainTo(a.name), improvements });
  }
  hits.sort(
    (x, y) =>
      Number(y.atom.graphRoot === root.graphRoot) - Number(x.atom.graphRoot === root.graphRoot) ||
      x.chain.length - y.chain.length,
  );
  return { root, atoms: closure.atoms.length, hits, holes: open };
}

/** The stored fixes of a finding: improvements of its subject whose `fix` claim names it. */
export async function fixesOf(
  registry: Pick<Registry, "listImprovementsOf">,
  findingIdHex: string,
  subjectRoot: string,
): Promise<readonly ImprovementRecord[]> {
  return ((await registry.listImprovementsOf?.(subjectRoot)) ?? []).filter(
    (r) =>
      r.kinds.includes("fix") &&
      (r.claims.fix as { finding?: unknown } | undefined)?.finding === findingIdHex,
  );
}

const short = (hex: string): string => hex.slice(0, 12);
