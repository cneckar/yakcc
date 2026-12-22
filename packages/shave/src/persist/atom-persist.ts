// SPDX-License-Identifier: Apache-2.0
// @decision DEC-ATOM-PERSIST-001
// title: persistNovelGlueAtom persists novel atoms to the registry as BlockTripletRows
// status: decided
// rationale:
//   - Persistence is opt-in via ShaveRegistryView.storeBlock (optional method):
//     when storeBlock is absent the entry is left untouched and no error is raised.
//     This lets read-only registry views (e.g. the test mock with only findByCanonicalAstHash)
//     be used without modification.
//   - Only NovelGlueEntries with an intentCard persist; PointerEntries reference
//     existing blocks in the registry and do not produce new rows.
//   - Entries without an intentCard are skipped. For NovelGlueEntries this
//     should not occur in practice: WI-031 (commit `8dfb44b`, 2026-05-01)
//     calls extractIntent per novel-glue entry for multi-leaf trees (see
//     DEC-UNIVERSALIZE-MULTI-LEAF-INTENT-001). The intentCard field remains
//     optional on NovelGlueEntry for forward-compat with PointerEntry /
//     ForeignLeafEntry kinds that carry no intent slot.
//   - WI-016: Property-test corpus is extracted via extractCorpus() before buildTriplet().
//     The CorpusResult is passed to buildTriplet() as the canonical artifact source.
//     The bootstrap placeholder (empty bytes) is no longer the silent default.
//   - Corpus extraction source preference: upstream-test (a) > documented-usage (b) > ai-derived (c).
//     cacheDir is forwarded from PersistOptions when provided, enabling source (c).
//   - Effect declaration is empty (atoms are pure-by-default at this stage;
//     effect inference is a future pass).
//   - The signature takes Registry (full interface) not ShaveRegistryView because
//     persistence requires storeBlock, which isn't in the read-only view. Callers
//     that have a full Registry pass it directly.

import {
  type BlockMerkleRoot,
  type CanonicalAstHash,
  type SpecYak,
  proofRoot,
  specHash,
} from "@yakcc/contracts";
import {
  KNOWN_PRIMITIVES,
  type PackedGraph,
  byMeaning,
  contractSignature,
  ducBlockRoot,
  inferTypes,
  liftAtom,
  linkReferences,
  packGraph,
  packGraphAsync,
  retrievalSignature,
  rootedGraph,
  sourceNamesOf,
} from "@yakcc/duc";
import type { BlockTripletRow, DucImplementationRow, L2VerdictRow } from "@yakcc/registry";
import type { Registry } from "@yakcc/registry";
import { runMutationTesting } from "@yakcc/variance";
import type { MutationResult } from "@yakcc/variance";
import { extractCorpus } from "../corpus/index.js";
import type { CorpusAtomSpec, CorpusExtractionOptions, CorpusSource } from "../corpus/index.js";
import type { IntentCard } from "../intent/types.js";
import { type SloppyContext, sloppyReason } from "../names/sloppy.js";
import type { NovelGlueEntry } from "../universalize/types.js";
import {
  type DucGateMode,
  type ModuleBindingInfo,
  atomDefinedNames,
  ducGateModeFromEnv,
  enforceDucGate,
} from "./duc-gate.js";
import { mutableOuterOf } from "./module-bindings.js";
import { platformOf } from "./platform-of.js";
import { specFromIntent } from "./spec-from-intent.js";
import { buildTriplet } from "./triplet.js";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/**
 * Options for persistNovelGlueAtom() and maybePersistNovelGlueAtom().
 */
export interface PersistOptions {
  /**
   * When the atom's file runs sloppy (CommonJS with no `"use strict"`): the file's bindings. An
   * atom that does something whose meaning differs by mode is stored marked with why, and the
   * emit, which is strict, refuses it (#2348).
   */
  readonly sloppyContext?: SloppyContext;
  /**
   * Root cache directory for corpus extraction source (c) — AI-derived synthesis.
   * When provided, the AI-derived cache path is attempted after (a) and (b).
   * When omitted, source (c) is skipped (sources (a) and (b) are always available).
   */
  readonly cacheDir?: string | undefined;

  /**
   * Corpus extraction options forwarded to extractCorpus().
   * Use to disable individual sources (e.g. for testing).
   */
  readonly corpusOptions?: CorpusExtractionOptions | undefined;

  /**
   * Absolute path to the source file being processed.
   *
   * When provided, the props-file corpus extractor looks for a sibling
   * `<stem>.props.ts` file (replacing the `.ts` extension). If found and it
   * contains matching `prop_<atom>_*` exports, the props-file content is used
   * as the corpus artifact (highest priority, WI-V2-07-L8).
   *
   * Forwarded from shave()'s `sourcePath` parameter. Omitting this disables
   * the props-file source for this atom.
   */
  readonly sourceFilePath?: string | undefined;

  // @decision DEC-REGISTRY-PARENT-BLOCK-004
  // title: parentBlockRoot is the canonical lineage field on PersistOptions
  // status: decided (WI-017)
  // rationale:
  //   The parent_block_root column on the blocks table (added in WI-014-04) is
  //   the single authority for recursion-tree lineage. To avoid a sidecar table or
  //   in-memory map, lineage is injected via PersistOptions.parentBlockRoot and
  //   written directly into BlockTripletRow.parentBlockRoot on each persist call.
  //   No re-derivation of the parent merkle root is performed here — callers supply
  //   the literal BlockMerkleRoot returned by a prior persistNovelGlueAtom call.
  //   This preserves content-address purity: the parent reference is row metadata,
  //   not part of the child block's content address computation.
  /**
   * BlockMerkleRoot of the recursion-tree parent from which this atom was shaved.
   *
   * - `null` (or omitted) → this block is the root of its recursion tree.
   * - non-null → the caller supplies the LITERAL merkle root returned by a prior
   *   persistNovelGlueAtom call for the parent atom.
   *
   * The value is written directly to BlockTripletRow.parentBlockRoot. It is NOT
   * part of the block's content address — it is registry row metadata only.
   */
  readonly parentBlockRoot?: BlockMerkleRoot | null | undefined;

  /**
   * Source-file provenance context forwarded from ShaveOptions.sourceContext.
   *
   * When provided, the persisted BlockTripletRow carries sourcePkg, sourceFile,
   * and sourceOffset so the registry can record where the atom was shaved from.
   * When absent (undefined), the row is stored with null provenance — correct for
   * interactive shaves and non-bootstrap runners.
   *
   * Forwarded from ShaveOptions.sourceContext via shave() → maybePersistNovelGlueAtom
   * → persistNovelGlueAtom without modification.
   *
   * @decision DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001
   * @scope WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P1
   */
  readonly sourceContext?:
    | {
        readonly sourcePkg: string;
        readonly sourceFile: string;
        readonly sourceOffset: number | null;
      }
    | undefined;

  // @decision DEC-MUTATE-PERSIST-001
  // title: skipMutationGate bypasses the mutation-testing gate in PersistOptions
  // status: decided (WI-776)
  // rationale:
  //   The mutation-testing gate runs fast-check assertions against mutated impls
  //   using node:vm. In dev workflows and test suites, the gate can be bypassed
  //   via this option. The CLI default is to enforce (false). Bootstrap path
  //   enforces the gate but writes failures to bootstrap/report.json rather than
  //   aborting (handled by the bootstrap orchestrator, not by this function).
  //   When skipMutationGate is true (or process.env.YAKCC_SKIP_MUTATION_GATE=1),
  //   storeBlock is called unconditionally.
  /**
   * When true, skip the mutation-testing gate for this atom.
   *
   * Default: false (gate is enforced). Set to true for development or test
   * workflows. Can also be bypassed by setting YAKCC_SKIP_MUTATION_GATE=1.
   */
  readonly skipMutationGate?: boolean | undefined;
  /**
   * Per-obligation time bound for the L2 verifier (#1421), in milliseconds. Default
   * `L2_TIMEOUT_MS`. An obligation not decided in time is recorded as `timeout`.
   */
  readonly l2TimeoutMs?: number | undefined;

  /**
   * Minimum fraction of non-equivalent mutants that must be killed by the
   * corpus property tests for the atom to be admitted.
   *
   * Default: 0.80. Range [0, 1].
   */
  readonly mutationKillRateThreshold?: number | undefined;

  // @decision DEC-DUC-CONSERVATION-GATE-001
  /**
   * DUC conservation-gate mode. `warn` (default) records unknown-support and
   * warns on unexplained free references but still admits the atom; `reject`
   * throws {@link DucGateRejection} on such an atom. When omitted, resolved from
   * `YAKCC_DUC_GATE` (default warn). The gate always runs and always records
   * `ducUsupp` provenance regardless of mode.
   */
  readonly ducGateMode?: DucGateMode | undefined;

  // @decision DEC-DUC-COMPOSITION-EDGE-001 (WI-EXPLAIN-01, GH #1170)
  /**
   * The recursion forest's internal-symbol set — the names of every sibling/child
   * atom in the same shave. A `free-identifier` reference matching one of these is
   * an internal composition edge, not an external unknown: the gate records it as
   * `composition` and excludes it from `unexplained` (so it never trips reject
   * mode). Metadata-only — the atom's bytes and content address are untouched.
   *
   * Computed once per forest via `collectInternalSymbols(...)` and forwarded here.
   * When omitted, no free-identifier is treated as internal (pre-#1170 behavior).
   */
  readonly internalSymbols?: ReadonlySet<string> | undefined;

  // @decision DEC-DUC-MODULE-CAPTURE-001 (WI-EXPLAIN, GH #1171)
  /**
   * The enclosing module's top-level bindings, classified `pure` (a literal const
   * never mutated) or `mutable`. An atom's free reference to a `pure` binding is a
   * recorded capture and does not trip reject mode. Computed once per module via
   * `moduleBindingsOf(moduleSource)`. When omitted, no capture is recognised.
   */
  readonly moduleBindings?: ReadonlyMap<string, ModuleBindingInfo> | undefined;

  /**
   * The names bound in the scopes enclosing this fragment within its module (#1297), from
   * `enclosingBindingsOf(moduleSource, entry.sourceRange)`. A fragment sliced from a function body
   * reads its parameters and locals; each such read is recorded, not unexplained.
   */
  readonly enclosingBindings?: ReadonlySet<string> | undefined;

  /**
   * The contract of each name an atom of the same plan declares (#1279, #1656), from
   * `planDeclarations(plan)`. A free reference to one of them is linked to that contract before the
   * block is stored, so the block is keyed on its linked graph's root. When omitted, nothing is
   * linked.
   */
  readonly declared?: ReadonlyMap<string, string> | undefined;

  /**
   * JavaScript for the functions of the atom's module that it may call (#1652,
   * DEC-MUTATE-CONTEXT-001), from `mutationContextFor(moduleFunctionsOf(moduleSource), source)`.
   * The mutation gate evaluates it, unmutated, with each mutant. When omitted, the atom runs alone.
   */
  readonly mutationContext?: string | undefined;

  // @decision DEC-SHAVE-RAISED-ATOMS-001 (#1652)
  /**
   * The front end an atom was raised by (`c`, `c++`, `rust`): its TypeScript is a translation the
   * front end checks against the natively compiled original, not code a person wrote with tests.
   * The generic mutation gate, which runs a mutant alone in a VM, cannot run such an atom (it calls
   * the C memory model's runtime), so it is skipped, and the atom's derivation records that. A
   * Python atom (`python`) calls no runtime, so the gate runs on it as on any TypeScript atom.
   */
  readonly raisedFrom?: "c" | "c++" | "rust" | "python" | undefined;

  /**
   * Conformance evidence for the atom's implementation (#1652 item 4): vectors its original was
   * run on, as `ConformanceVector[]` JSON, and the trust level they earn it. Stored on the DUC
   * implementation (`evidence`, `trust_level`), not in the block's identity.
   */
  readonly ducEvidence?:
    | { readonly evidence: string; readonly trustLevel: "claimed" | "conforming" }
    | undefined;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Persist a NovelGlueEntry as a block triplet row in the registry.
 *
 * Returns the BlockMerkleRoot of the persisted block, or undefined if the
 * entry was skipped (no intentCard).
 *
 * Skips persistence without error when:
 *   - entry.intentCard is undefined (deep leaf in a multi-leaf tree).
 *
 * @param entry      - The NovelGlueEntry from the slicer. Must carry an intentCard
 *                     for persistence; entries without one are skipped.
 * @param registry   - Full Registry interface (requires storeBlock). For callers
 *                     with a read-only view, use the opt-in path in shave() instead.
 * @param options    - Optional persistence options (cacheDir for corpus source c).
 */
export async function persistNovelGlueAtom(
  entry: NovelGlueEntry,
  registry: Registry,
  options?: PersistOptions,
): Promise<BlockMerkleRoot | undefined> {
  const prepared = await prepareNovelGlueAtom(entry, registry, options);
  return prepared?.commit();
}

/** An atom made ready to store: its row and graph built and checked, nothing written yet. */
export interface PreparedAtom {
  /** Write the block and its graph; returns the block's root. */
  commit(): Promise<BlockMerkleRoot>;
}

/**
 * persistNovelGlueAtom's work but the writes (#1652): everything it checks throws here, before any
 * write, and `commit` writes what persistNovelGlueAtom would. A caller storing many atoms prepares the
 * next while the previous one's graph compresses, and commits them in order, so the rows are the same.
 */
export async function prepareNovelGlueAtom(
  entry: NovelGlueEntry,
  registry: Registry,
  options?: PersistOptions,
): Promise<PreparedAtom | undefined> {
  // Skip atoms without an intent card — this is the defensive safety net for
  // non-NovelGlue entry kinds (PointerEntry, ForeignLeafEntry) that have no
  // intentCard slot. Per WI-031 (DEC-UNIVERSALIZE-MULTI-LEAF-INTENT-001),
  // novel-glue entries in multi-leaf trees DO carry per-leaf cards; this branch
  // is not expected to fire for them in the normal pipeline.
  const intentCard: IntentCard | undefined = entry.intentCard;
  if (intentCard === undefined) {
    return undefined;
  }

  // WI-016: Extract the property-test corpus before building the triplet.
  // The corpus result carries the artifact bytes that become the "property_tests"
  // entry in the ProofManifest, making the BlockMerkleRoot content-dependent on
  // the actual test corpus (not empty bytes).
  //
  // WI-V2-07-L8: derive propsFilePath from sourceFilePath when provided.
  // The props-file extractor (highest-priority source) will check for matching
  // prop_<atom>_* exports in the sibling *.props.ts before falling through
  // to upstream-test source-(a).
  const propsFilePath = options?.sourceFilePath?.replace(/\.ts$/, ".props.ts");
  const atomSpec: CorpusAtomSpec = {
    source: entry.source,
    intentCard,
    cacheDir: options?.cacheDir,
    propsFilePath,
  };
  const corpusResult = await extractCorpus(atomSpec, options?.corpusOptions);

  // Build the full block triplet with the extracted corpus.
  const triplet = buildTriplet(intentCard, entry.source, entry.canonicalAstHash, corpusResult);

  // Construct the BlockTripletRow for registry storage.
  // parentBlockRoot is row metadata (lineage), not part of the content address —
  // per DEC-REGISTRY-PARENT-BLOCK-004. It defaults to null for root atoms.
  //
  // DEC-V1-FEDERATION-WIRE-ARTIFACTS-002: artifacts is the SAME Map that buildTriplet
  // passed to blockMerkleRoot() — forwarded here unchanged, no copy or re-derivation.
  //
  // DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001: sourceContext fields are forwarded
  // from PersistOptions.sourceContext when provided by the bootstrap walker.
  // When absent (undefined), all three provenance fields default to null — correct
  // for interactive shaves and non-bootstrap runners. INSERT OR IGNORE in storeBlock
  // ensures first-observed-wins: a second store with null does not clobber existing
  // non-null provenance.
  // DUC conservation gate (DEC-DUC-CONSERVATION-GATE-001): lift the atom, compute
  // its unknown-support, and enforce the warn/reject policy. In `reject` mode an
  // atom with an unexplained free reference throws DucGateRejection here, before
  // any registry write; in `warn` mode (default) it is recorded and admitted. The
  // gate never throws for lift failures — those degrade to a recorded liftError.
  const gate = enforceDucGate(
    entry.source,
    intentCard.behavior.slice(0, 60),
    options?.ducGateMode ?? ducGateModeFromEnv(),
    undefined, // warn — default console.warn
    options?.internalSymbols, // sibling/child atom names → composition edges (#1170)
    options?.moduleBindings, // pure module constants → recorded captures (#1171)
    options?.enclosingBindings, // the enclosing function's parameters and locals (#1297)
  );

  // The block's graph (#1279, #1656, DEC-DUC-GRAPH-ROOT-001): its implementation under the contract,
  // linked to the plan's other atoms. A block with a graph is keyed on it,
  // BLAKE3(spec_hash ‖ graph_root ‖ proof_root); a registry view that cannot store the graph, or
  // an atom the lifter refuses, keeps the text root.
  const ducImpl =
    typeof registry.storeDucImplementation === "function"
      ? await ducImplementationOfAsync(
          entry.source,
          triplet.specHash,
          null,
          triplet.spec,
          proofRoot(triplet.manifest, triplet.artifacts),
          mutableOuterOf(options?.moduleBindings),
          options?.declared,
          options?.raisedFrom !== undefined,
        )
      : undefined;
  const blockRoot = (ducImpl?.blockRoot ?? triplet.merkleRoot) as BlockMerkleRoot;

  const sc = options?.sourceContext;
  const row: BlockTripletRow = {
    blockMerkleRoot: blockRoot,
    graphRoot: ducImpl?.graphRoot ?? null,
    specHash: triplet.specHash,
    specCanonicalBytes: triplet.specCanonicalBytes,
    implSource: triplet.impl,
    proofManifestJson: JSON.stringify(triplet.manifest),
    artifacts: triplet.artifacts,
    level: "L0",
    createdAt: Date.now(),
    canonicalAstHash: entry.canonicalAstHash,
    parentBlockRoot: options?.parentBlockRoot ?? null,
    // Provenance fields — null when not supplied by the caller.
    sourcePkg: sc?.sourcePkg ?? null,
    sourceFile: sc?.sourceFile ?? null,
    sourceOffset: sc?.sourceOffset ?? null,
    // DUC unknown-support provenance (DEC-DUC-USUPP-PROVENANCE-001).
    ducUsupp: gate.ducUsupp,
    // DEC-RETRIEVAL-DERIVATION-001 (WI-REUSE B2, #1259): how the corpus artifact was made.
    derivationJson: JSON.stringify(
      options?.raisedFrom === "python"
        ? { derivation: "tool", raisedFrom: "python" }
        : options?.raisedFrom !== undefined
          ? { derivation: "tool", raisedFrom: options.raisedFrom, mutationGate: "skipped" }
          : { derivation: derivationOf(corpusResult.source) },
    ),
  };

  // Mutation-testing gate: verify corpus tests kill a minimum fraction of
  // mutants before admitting the atom to the registry.
  // Bypassed when skipMutationGate is true or YAKCC_SKIP_MUTATION_GATE=1.
  const gateSkipped =
    options?.skipMutationGate === true ||
    (options?.raisedFrom !== undefined && options.raisedFrom !== "python") ||
    process.env.YAKCC_SKIP_MUTATION_GATE === "1";

  // Whether the gate ran and the atom passed it: recorded as a passing run once stored (#1838).
  let gatePassed = false;
  if (!gateSkipped) {
    const corpusTestSource = new TextDecoder().decode(corpusResult.bytes);
    const killRateThreshold = options?.mutationKillRateThreshold ?? 0.8;
    const gateResult: MutationResult = await runMutationTesting(
      {
        implSource: entry.source,
        corpusTestSource,
        canonicalAstHash: entry.canonicalAstHash,
        atomName: intentCard.behavior.slice(0, 60),
        context: options?.mutationContext,
      },
      { killRateThreshold },
    );
    if (!gateResult.skipped && gateResult.killRate < killRateThreshold) {
      const survivorDescs = gateResult.survivors
        .filter((s) => s.reason === "tests_passed")
        .slice(0, 3)
        .map((s) => s.mutant.description)
        .join("; ");
      throw new Error(
        `Mutation gate: atom rejected — kill rate ${(gateResult.killRate * 100).toFixed(0)}% < ${(killRateThreshold * 100).toFixed(0)}% threshold. Surviving mutants: ${survivorDescs || "(none listed)"}. Use --skip-mutation-gate or set YAKCC_SKIP_MUTATION_GATE=1 to bypass.`,
      );
    }
    gatePassed = !gateResult.skipped;
  }

  return {
    async commit() {
      // Persist to registry. storeBlock is idempotent: storing the same
      // blockMerkleRoot twice is a no-op (per Registry contract).
      await registry.storeBlock(row);

      // The graph beside the block (#1279, #1291): the implementation keyed by (specHash, graph root),
      // with the emitted TypeScript as its cache.
      if (ducImpl !== undefined && typeof registry.storeDucImplementation === "function") {
        const sloppy =
          options?.sloppyContext !== undefined
            ? sloppyReason(entry.source, options.sloppyContext)
            : undefined;
        await registry.storeDucImplementation({
          ...ducImpl,
          ...(sloppy !== undefined ? { sloppy } : {}),
          blockMerkleRoot: blockRoot,
          ...(options?.ducEvidence !== undefined
            ? { evidence: options.ducEvidence.evidence, trustLevel: options.ducEvidence.trustLevel }
            : {}),
        });
      }

      // What ran against it and passed (#1838): the mutation gate, and the front end's differential
      // vectors when they earned `conforming`. One row per suite; `selectBlocks` and the manifest read them.
      if (typeof registry.recordTestRun === "function") {
        const at = Date.now();
        if (gatePassed)
          await registry.recordTestRun(blockRoot, { suiteId: "mutation-gate", passed: true, at });
        if (options?.ducEvidence?.trustLevel === "conforming")
          await registry.recordTestRun(blockRoot, { suiteId: "conformance", passed: true, at });
      }

      // The contract's conditions, decided by the SMT verifier (#1421): a verdict kept beside the
      // block, never in it. Only for a contract that states a condition.
      if (typeof registry.recordL2Verdict === "function" && hasConditions(triplet.spec)) {
        const verdict = await l2VerdictOf(entry.source, triplet.spec, options?.l2TimeoutMs);
        if (verdict !== undefined) await registry.recordL2Verdict(blockRoot, verdict);
      }

      return blockRoot;
    },
  };
}

const hasConditions = (spec: {
  readonly preconditions: readonly unknown[];
  readonly postconditions: readonly unknown[];
}): boolean => spec.preconditions.length > 0 || spec.postconditions.length > 0;

/**
 * Runs `verifyL2` on an atom against its contract (#1421) and returns what the registry keeps: the
 * verdict and its record. The verifier and its solver are loaded on first use. A solver error is a
 * bug in the verifier, not a verdict: it is reported and nothing is kept.
 */
async function l2VerdictOf(
  source: string,
  spec: Parameters<typeof import("@yakcc/verify-l2").contractFromSpec>[0],
  timeoutMs = L2_TIMEOUT_MS,
): Promise<L2VerdictRow | undefined> {
  const l2 = await import("@yakcc/verify-l2");
  const contract = l2.contractFromSpec(spec);
  try {
    const report = await l2.verifyL2(source, contract, { timeoutMs });
    const record = l2.encodeL2Record(l2.l2Record(report, contract));
    return { verdict: report.verdict, record, recordHash: l2.l2RecordHash(record), at: Date.now() };
  } catch (e) {
    console.warn(`L2: the verifier failed, no verdict kept: ${e instanceof Error ? e.message : e}`);
    return undefined;
  }
}

/** A postcondition verify-l2 disproved and confirmed by running the atom, with its arguments. */
export interface L2Counterexample {
  /** The postcondition's index in the contract, from 0. */
  readonly postcondition: number;
  readonly condition: string;
  /** One argument for each of the contract's inputs, in the tagged-value codec. */
  readonly args: readonly unknown[];
}

/**
 * verify-l2 run again on an atom (#1693: findings filed from verify-l2): each postcondition it
 * disproves with a counterexample that running the atom confirmed. The stored record keeps the
 * outcome, not the counterexample; the verifier is deterministic, so it is run again. A
 * counterexample with an argument the codec cannot write (`-0`) is left out.
 */
export async function l2Counterexamples(
  source: string,
  spec: Parameters<typeof import("@yakcc/verify-l2").contractFromSpec>[0],
  timeoutMs = L2_TIMEOUT_MS,
): Promise<L2Counterexample[]> {
  const l2 = await import("@yakcc/verify-l2");
  const report = await l2.verifyL2(source, l2.contractFromSpec(spec), { timeoutMs });
  const out: L2Counterexample[] = [];
  for (const o of report.obligations) {
    const m = /^post_(\d+)$/.exec(o.id);
    if (o.kind !== "postcondition" || o.outcome !== "disproven" || o.confirmed !== true || !m)
      continue;
    if (o.counterexample === undefined) continue;
    const args = o.counterexample.map((c) => taggedOf(c.value, c.text));
    if (args.some((a) => a === NOT_WRITABLE)) continue;
    out.push({ postcondition: Number(m[1]), condition: o.condition, args });
  }
  return out;
}

/** A callee a root's graph calls through a link (DEC-FINDINGS-PHASE2-001 §1), by its link key. */
export interface L2RootCallee {
  readonly spec: Parameters<typeof import("@yakcc/verify-l2").contractFromSpec>[0];
  /** Whether that contract is L2-proven for the root the link resolves to. */
  readonly proven: boolean;
  readonly root?: string;
}

/** A call verify-l2 found can break its callee's precondition, with arguments that do. */
export interface L2CallBreak {
  /** `call_<symbol>_<n>_pre_<k>`. */
  readonly obligation: string;
  readonly condition: string;
  /** One argument for each of the root's contract's inputs, in the tagged-value codec. */
  readonly args: readonly unknown[];
}

/**
 * verify-l2 on a named root's linked graph against a contract it implements (DEC-FINDINGS-PHASE2-001
 * §1): each callee's contract assumed at its call, its precondition an obligation there. Returns
 * what the registry keeps (the verdict and its record) and each call that can break its callee's
 * precondition. A solver error is a bug in the verifier, not a verdict: nothing is returned.
 */
export async function l2RootReport(
  graph: import("@yakcc/duc").DucGraph,
  spec: Parameters<typeof import("@yakcc/verify-l2").contractFromSpec>[0],
  callees: Readonly<Record<string, L2RootCallee>>,
  timeoutMs = L2_TIMEOUT_MS,
): Promise<
  | {
      readonly verdict: L2VerdictRow;
      readonly breaks: readonly L2CallBreak[];
      /** The verifier and version that decided it. */
      readonly encoder: string;
    }
  | undefined
> {
  const l2 = await import("@yakcc/verify-l2");
  const contract = l2.contractFromSpec(spec);
  const linked: Record<string, import("@yakcc/verify-l2").Callee> = {};
  for (const [key, c] of Object.entries(callees))
    linked[key] = {
      contract: l2.contractFromSpec(c.spec),
      proven: c.proven,
      ...(c.root !== undefined ? { root: c.root } : {}),
    };
  try {
    const report = await l2.verifyL2(graph, contract, { timeoutMs, callees: linked });
    const record = l2.encodeL2Record(l2.l2Record(report, contract));
    const breaks: L2CallBreak[] = [];
    for (const o of report.obligations) {
      if (!/^call_.+_pre_\d+$/.test(o.id) || o.outcome !== "disproven") continue;
      if (o.counterexample === undefined) continue;
      const args = o.counterexample.map((c) => taggedOf(c.value, c.text));
      if (args.some((a) => a === NOT_WRITABLE)) continue;
      breaks.push({ obligation: o.id, condition: o.condition, args });
    }
    return {
      verdict: {
        verdict: report.verdict,
        record,
        recordHash: l2.l2RecordHash(record),
        at: Date.now(),
      },
      breaks,
      encoder: report.encoder,
    };
  } catch (e) {
    console.warn(`L2: the verifier failed, no verdict kept: ${e instanceof Error ? e.message : e}`);
    return undefined;
  }
}

const NOT_WRITABLE = Symbol("not writable");

/** A counterexample's value in the tagged-value codec. */
function taggedOf(value: unknown, text: string): unknown {
  if (typeof value === "number") {
    if (Number.isNaN(value) || text === "NaN") return { $type: "NaN" };
    if (value === Number.POSITIVE_INFINITY) return { $type: "Infinity" };
    if (value === Number.NEGATIVE_INFINITY) return { $type: "-Infinity" };
    if (Object.is(value, -0) || text === "-0") return NOT_WRITABLE;
    return value;
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => taggedOf(v, String(v)));
    return items.some((v) => v === NOT_WRITABLE) ? NOT_WRITABLE : items;
  }
  return value;
}

/** Per obligation, in milliseconds: a solver that takes longer answers `timeout`, kept as such. */
export const L2_TIMEOUT_MS = 2000;

/**
 * The contract of each name the atoms of a plan declare (#1279): a name declared by more than one
 * atom keeps the first. Atoms without an intent card declare nothing (they are not persisted).
 */
export function planDeclarations(
  atoms: readonly {
    readonly source: string;
    readonly intentCard?: IntentCard | undefined;
    readonly canonicalAstHash: CanonicalAstHash;
  }[],
): Map<string, string> {
  const declared = new Map<string, string>();
  for (const atom of atoms) {
    if (atom.intentCard === undefined) continue;
    let spec: string;
    try {
      spec = specHash(specFromIntent(atom.intentCard, atom.canonicalAstHash, atom.source));
    } catch {
      continue;
    }
    for (const name of atomDefinedNames(atom.source))
      if (!declared.has(name)) declared.set(name, spec);
  }
  return declared;
}

/**
 * The DUC implementation of an atom's source: its packed graph under the contract, with the emitted
 * TypeScript as a cache (undefined when the emitter does not express the graph). Undefined when the
 * source does not lift. Its operations are chosen by meaning from the contract's types (#1310): the
 * graph's identity is the one a receiver gets by choosing again. With the block's proof root, the
 * implementation carries its DUC block root (DEC-DUC-GRAPH-ROOT-001).
 */
export function ducImplementationOf(
  source: string,
  specHash: string,
  blockMerkleRoot: string | null,
  spec?: Pick<SpecYak, "inputs" | "outputs">,
  proof?: string,
  mutableOuter: readonly string[] = [],
  declared?: ReadonlyMap<string, string>,
  /**
   * Check the graph's result against the contract as a receiver does (its types check), and throw
   * where it does not fit: a raised atom the local store admitted was refused on the way out.
   */
  checkTypes = false,
): DucImplementationRow | undefined {
  const lifted = linkedGraphOf(source, spec, mutableOuter, declared, checkTypes);
  if (lifted === undefined) return undefined;
  const packed = packGraph(lifted.linked);
  return rowOf(source, specHash, blockMerkleRoot, proof, lifted, packed);
}

/**
 * ducImplementationOf, with the graph's bytes compressed on the thread pool (#1652): the same row. A
 * shave's largest graphs spend most of their packing compressing.
 */
export async function ducImplementationOfAsync(
  ...args: Parameters<typeof ducImplementationOf>
): Promise<DucImplementationRow | undefined> {
  const [source, specHash, blockMerkleRoot, spec, proof, mutableOuter = [], declared, checkTypes] =
    args;
  const lifted = linkedGraphOf(source, spec, mutableOuter, declared, checkTypes ?? false);
  if (lifted === undefined) return undefined;
  const packed = await packGraphAsync(lifted.linked);
  return rowOf(source, specHash, blockMerkleRoot, proof, lifted, packed);
}

interface LinkedGraph {
  readonly linked: ReturnType<typeof liftAtom>;
  readonly signature: string;
}

/**
 * Unlinked graphs lifted most recently, by what they were lifted from: a root's graph is lifted once
 * for its source names (DEC-CONTRACT-SOURCE-NAMES-001), before its contract's hash is known, and
 * again to link it under that hash. Links are outside the graph, so the second is the first.
 */
const UNLINKED_CACHE = 512;
const unlinked = new Map<string, ReturnType<typeof liftAtom> | undefined>();

/** The atom's graph chosen by meaning, unlinked; undefined when it does not lift. */
function unlinkedGraphOf(
  source: string,
  spec: Pick<SpecYak, "inputs" | "outputs"> | undefined,
  mutableOuter: readonly string[],
  declared: ReadonlyMap<string, string> | undefined,
): ReturnType<typeof liftAtom> | undefined {
  // A name the atom's module declares is that binding, though a platform's global too (#2128: a
  // module's `var self = …`, `var global = …`, read by its function): lifted as the platform's, its
  // read would not link to the module's statement, and the emitted root would read the global.
  const ambient =
    declared !== undefined && KNOWN_PRIMITIVES.some((n) => declared.has(n))
      ? KNOWN_PRIMITIVES.filter((n) => !declared.has(n))
      : undefined;
  const key = JSON.stringify([
    source,
    spec !== undefined ? contractSignature(spec) : null,
    mutableOuter,
    ambient ?? null,
  ]);
  if (unlinked.has(key)) {
    const known = unlinked.get(key);
    unlinked.delete(key);
    unlinked.set(key, known);
    return known;
  }
  let graph: ReturnType<typeof liftAtom> | undefined;
  try {
    graph = liftAtom(
      source,
      ambient !== undefined ? { mutableOuter, ambientGlobals: ambient } : { mutableOuter },
    );
    if (spec !== undefined) graph = byMeaning(graph, contractSignature(spec));
  } catch {
    graph = undefined;
  }
  unlinked.set(key, graph);
  if (unlinked.size > UNLINKED_CACHE) {
    const oldest = unlinked.keys().next().value;
    if (oldest !== undefined) unlinked.delete(oldest);
  }
  return graph;
}

/**
 * The source's names for an atom's values (DEC-CONTRACT-SOURCE-NAMES-001), keyed by the emitter's
 * name for each in its canonical graph: the contract's `names`. Empty when it does not lift. Lifted
 * as ducImplementationOf lifts it with the same arguments (`declared`'s names, not its hashes, are
 * what the lift reads), so the keys are its stored graph's.
 */
export function sourceNamesOfSource(
  source: string,
  spec: Pick<SpecYak, "inputs" | "outputs"> | undefined,
  mutableOuter: readonly string[] = [],
  declared?: ReadonlyMap<string, string>,
): Record<string, string> {
  const graph = unlinkedGraphOf(source, spec, mutableOuter, declared);
  return graph !== undefined ? sourceNamesOf(rootedGraph(graph).canonical) : {};
}

/** The atom's graph chosen by meaning and linked, with its unlinked signature; undefined when it does not lift. */
function linkedGraphOf(
  source: string,
  spec: Pick<SpecYak, "inputs" | "outputs"> | undefined,
  mutableOuter: readonly string[],
  declared: ReadonlyMap<string, string> | undefined,
  checkTypes: boolean,
): LinkedGraph | undefined {
  const graph = unlinkedGraphOf(source, spec, mutableOuter, declared);
  if (graph === undefined) return undefined;
  // The unlinked graph's signature, as a query's graph is unlinked (#1280).
  const signature = retrievalSignature(graph);
  // A free name another atom of the plan declares links to that atom's contract (#1279). A name the
  // atom declares itself that is still free in its graph is its call of itself (a recursive
  // function: the lifter gives an atom's own name as a free identifier): it links to the atom's
  // own contract, so a receiver closes it from the same submission (#1796). Links are outside the
  // identity, so the graph is the same; its root commits to the link.
  let linked = graph;
  if (declared !== undefined && declared.size > 0) {
    linked = linkReferences(graph, (label) =>
      // An ESM import's use is an unlinked reference with its module (#1882); it links as a free
      // name does when the caller declares it (its module's atom, whose record names the import).
      label.reason === "free-identifier" || label.reason === "unlinked-reference"
        ? declared.get(label.symbol)
        : undefined,
    );
  }
  if (checkTypes && spec !== undefined) {
    const { mismatches } = inferTypes(linked, contractSignature(spec));
    if (mismatches.length > 0) throw new Error(`types: ${mismatches.join("; ")}`);
  }
  return { linked, signature };
}

/**
 * A shaved implementation keeps no TypeScript cache (#2143): it was 55% of zlib's registry (7.5 of
 * 13.7 MB, 6.0 MB of it inflate's), and its one reader, `yakcc roots`, emits it from the graph when
 * asked (4.8 s for inflate's 56,480 nodes, under 0.3 s for the next largest).
 */
function rowOf(
  source: string,
  specHash: string,
  blockMerkleRoot: string | null,
  proof: string | undefined,
  lifted: LinkedGraph,
  packed: PackedGraph,
): DucImplementationRow {
  return {
    specHash,
    graphIdentity: packed.identity,
    graphRoot: packed.root,
    blockRoot: proof !== undefined ? ducBlockRoot(specHash, packed.root, proof) : null,
    formatVersion: packed.formatVersion,
    lifterVersion: packed.lifterVersion,
    structure: packed.structure,
    links: packed.links,
    annotations: packed.annotations ?? null,
    blockMerkleRoot,
    tsCache: null,
    signature: lifted.signature,
    // The smallest base set the graph closes on (DEC-SHAVE-PLATFORM-OF-001, #1770).
    baseSet: baseSetText(platformOf(source).baseSet),
  };
}

/** A base set as an implementation's row holds it: canonical JSON, or null. */
function baseSetText(base: { readonly target: string; readonly version: number } | null) {
  return base === null ? null : JSON.stringify({ target: base.target, version: base.version });
}

/**
 * Opt-in persistence path for use within shave().
 *
 * Checks whether the registry view supports storeBlock and, if so, calls
 * persistNovelGlueAtom. Returns undefined when the view does not support
 * persistence (graceful degradation, no error).
 *
 * This is separate from persistNovelGlueAtom so that shave() can work with
 * a ShaveRegistryView (which may not implement storeBlock) while the direct
 * persistNovelGlueAtom API accepts the full Registry interface.
 *
 * @param entry      - The NovelGlueEntry to potentially persist.
 * @param registry   - A registry view that optionally supports storeBlock.
 * @param options    - Optional persistence options forwarded to persistNovelGlueAtom.
 */
export async function maybePersistNovelGlueAtom(
  entry: NovelGlueEntry,
  registry: { storeBlock?: Registry["storeBlock"] } & {
    findByCanonicalAstHash?: (hash: CanonicalAstHash) => Promise<readonly BlockMerkleRoot[]>;
  },
  options?: PersistOptions,
): Promise<BlockMerkleRoot | undefined> {
  if (typeof registry.storeBlock !== "function") {
    return undefined;
  }

  // Delegate to the full Registry path. We cast here because the duck-typed
  // registry satisfies the storeBlock contract even if it doesn't implement
  // every Registry method. Only storeBlock is called in this flow.
  return persistNovelGlueAtom(entry, registry as unknown as Registry, options);
}

/**
 * How a corpus source was derived (DEC-RETRIEVAL-DERIVATION-001). `ai-derived` is the
 * only model-written source, so it is the one that must be filterable. Tests and
 * documented examples were written by people. props-file is a hand-written property file.
 */
function derivationOf(source: CorpusSource): "human" | "tool" | "ai" {
  switch (source) {
    case "ai-derived":
      return "ai";
    case "props-file":
    case "upstream-test":
    case "documented-usage":
      return "human";
    default:
      return "tool";
  }
}
