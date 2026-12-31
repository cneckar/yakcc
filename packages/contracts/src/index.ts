// SPDX-License-Identifier: Apache-2.0
// @decision DEC-IDENTITY-005: Contract identity is the hash of the canonicalized
// contract spec; verification evidence is separate, mutable metadata.
// Status: decided (MASTER_PLAN.md)
// Rationale: Identity must be immutable so references are stable; trust evidence
// must be mutable so monotonic improvement is possible. Conflating them breaks both.

// @decision DEC-NO-OWNERSHIP-011: No author identity, no signatures, no reserved
// columns for either in any type or schema in this package.
// Status: decided (MASTER_PLAN.md)
// Rationale: Cornerstone. The registry is a public-domain commons.

// ---------------------------------------------------------------------------
// Branded primitive types
// ---------------------------------------------------------------------------

/**
 * A stable content-address identifying a ContractSpec by the hash of its
 * canonical form. Two specs with identical canonical representations share an id.
 *
 * The brand prevents accidental substitution of bare strings for contract ids.
 * Derived via BLAKE3-256 over the canonicalized UTF-8 bytes of the ContractSpec.
 * Format: 64 lowercase hex characters (32 bytes).
 */
export type ContractId = string & { readonly __brand: "ContractId" };

// ---------------------------------------------------------------------------
// Non-functional property types
// ---------------------------------------------------------------------------

/** Purity classification for a basic block. */
export type Purity =
  | "pure" // referentially transparent; no side effects
  | "io" // performs I/O but is otherwise deterministic
  | "stateful" // reads or writes mutable state
  | "nondeterministic"; // result may differ across calls with identical inputs

/** Thread-safety classification for a basic block. */
export type ThreadSafety =
  | "safe" // safe to call concurrently without external synchronization
  | "unsafe" // requires external synchronization
  | "sequential"; // must be called on a single dedicated thread

/**
 * Non-functional properties of a basic block. All fields are optional to allow
 * partial declarations; absence means "unspecified," not "unconstrained."
 */
export interface NonFunctionalProperties {
  /** Big-O time complexity as a free-form string, e.g. "O(n)". */
  readonly time?: string | undefined;
  /** Big-O space complexity as a free-form string, e.g. "O(1)". */
  readonly space?: string | undefined;
  /** Purity classification. */
  readonly purity: Purity;
  /** Thread-safety classification. */
  readonly threadSafety: ThreadSafety;
}

// ---------------------------------------------------------------------------
// Contract spec sub-types
// ---------------------------------------------------------------------------

/**
 * A named, typed parameter or return value in a contract.
 * Types are expressed as free-form TypeScript type strings in v0; WI-004
 * introduces a structured AST representation when the IR validator lands.
 */
export interface TypeSignature {
  readonly name: string;
  readonly type: string;
  /** Optional description of this parameter's role. */
  readonly description?: string | undefined;
}

/** A declared behavioral guarantee for a basic block. */
export interface BehavioralGuarantee {
  /** Short identifier for the guarantee, e.g. "idempotent". */
  readonly id: string;
  /** Human-readable description of what is guaranteed. */
  readonly description: string;
}

/** A declared error condition — when and what the block throws or rejects with. */
export interface ErrorCondition {
  /** Human-readable description of the error condition. */
  readonly description: string;
  /** The error type thrown or rejected, as a TS type string, e.g. "SyntaxError". */
  readonly errorType?: string | undefined;
}

/**
 * A property test case that exercises the block's contract.
 * Each test case is expressed as a fast-check property description; WI-006
 * provides the runner.
 */
export interface PropertyTestCase {
  /** Short identifier for this test case, e.g. "round-trips through parse". */
  readonly id: string;
  /** Human-readable description of what property is tested. */
  readonly description: string;
  /** fast-check arbitrary expressions used to generate inputs, as strings. */
  readonly arbitraries?: readonly string[] | undefined;
}

// ---------------------------------------------------------------------------
// ContractSpec — the core declaration
// ---------------------------------------------------------------------------

/**
 * The complete behavioral specification of a basic block.
 *
 * A ContractSpec is the unit of identity in Yakcc: the hash of its canonical
 * form is the ContractId. Two specs that are semantically equivalent but
 * canonicalize differently will receive distinct ids — canonicalization is
 * the equivalence relation, not semantic reasoning.
 *
 * All fields that affect identity are `readonly`.
 */
export interface ContractSpec {
  /** Input parameters. */
  readonly inputs: readonly TypeSignature[];
  /** Output parameters. */
  readonly outputs: readonly TypeSignature[];
  /** Natural-language behavioral description. This is searchable and embedded. */
  readonly behavior: string;
  /** Declared behavioral guarantees. */
  readonly guarantees: readonly BehavioralGuarantee[];
  /** Declared error conditions. */
  readonly errorConditions: readonly ErrorCondition[];
  /** Non-functional properties. */
  readonly nonFunctional: NonFunctionalProperties;
  /** Property test cases that any conforming implementation must pass. */
  readonly propertyTests: readonly PropertyTestCase[];
}

export { contractId } from "./contract-id.js";

// ---------------------------------------------------------------------------
// Re-exports from sub-modules
// ---------------------------------------------------------------------------

export {
  type Granularity,
  DEFAULT_GRANULARITY,
  MIN_GRANULARITY,
  MAX_GRANULARITY,
  parseGranularity,
} from "./granularity.js";
export {
  canonicalize,
  canonicalizeText,
  canonicalizeQueryText,
  type QueryIntentCard,
  type QueryTypeSignatureParam,
} from "./canonicalize.js";
export {
  contractIdFromBytes,
  isValidContractId,
} from "./contract-id.js";
export {
  type EmbeddingProvider,
  LOCAL_KNOWN_MODELS,
  OPENAI_KNOWN_DIMENSIONS,
  VOYAGE_KNOWN_DIMENSIONS,
  HOSTED_EMBED_BATCH_SIZE_DEFAULT,
  type OpenAIEmbeddingConfig,
  type VoyageEmbeddingConfig,
  type OpenAICompatibleEmbeddingConfig,
  createLocalEmbeddingProvider,
  createOfflineEmbeddingProvider,
  EmbeddingModelUnavailableError,
  createOpenAIEmbeddingProvider,
  createVoyageEmbeddingProvider,
  createOpenAICompatibleEmbeddingProvider,
  resolveEmbeddingProviderFromEnv,
  generateEmbedding,
} from "./embeddings.js";
export {
  type SpecHash,
  type SpecYak,
  type SpecYakOverload,
  type SpecYakParameter,
  validateSpecYak,
} from "./spec-yak.js";
export {
  type NeedExample,
  type NeedSpec,
  NEED_SPEC_LIMITS,
  validateNeedSpec,
} from "./need-spec.js";
export {
  type ProofArtifact,
  type ProofManifest,
  type ArtifactKind,
  validateProofManifestL0,
  validateProofManifestL2,
  validateProofManifestL3,
  validateProofManifestForLevel,
} from "./proof-manifest.js";
export {
  type BlockTriplet,
  type LocalTriplet,
  type ForeignTripletFields,
  type BlockMerkleRoot,
  blockMerkleRoot,
  proofRoot,
  specHash,
  isLocalTriplet,
  isForeignTriplet,
} from "./merkle.js";
export {
  canonicalAstHash,
  CanonicalAstParseError,
  type CanonicalAstHash,
} from "./canonical-ast.js";
export {
  queryIntentCardFromSource,
  type QueryIntentCardFromSourceOptions,
} from "./query-from-source.js";
// Sub-path extraction primitives — re-exported from the barrel so that
// workspace consumers that alias @yakcc/contracts → src/index.ts (vitest
// workspace-source mode) can import these via "@yakcc/contracts" directly
// without needing additional sub-path aliases in their vitest configs.
export {
  extractJsDoc,
  extractSignatureFromNode,
  findExportedDeclarationByName,
  type ExtractedJsDoc,
  type ExtractedParam,
  type ExtractedSignature,
} from "./source-extract.js";
export { pickPrimaryDeclaration, type PrimaryDeclaration } from "./source-pick.js";
export {
  AmbiguousPurityError,
  CannotLowerToGoError,
  CannotLowerToPythonError,
  CannotLowerToRustError,
  CannotRaiseToIRError,
  type SourceLocation,
} from "./polyglot-errors.js";
export {
  type AssertionDef,
  type AssertionValue,
  type GeneratorDef,
  type InputDef,
  type PropertyDef,
  type PropertySpec,
  validatePropertySpec,
} from "./proof-properties.js";
export { emitFastCheckTests } from "./proof-emitters/fast-check.js";
export { emitHypothesisTests } from "./proof-emitters/hypothesis.js";
export {
  findProjectRc,
  modeFetches,
  modeSends,
  type NetworkMode,
  networkMode,
} from "./network-mode.js";

// Field feedback (DEC-FIELD-FEEDBACK-001): the reuse funnel's events and their one registry.
export {
  EVENT_KINDS,
  FIELD_FEEDBACK_SCHEMA_VERSION,
  MAX_WIRE_STRING,
  REASON_CODES,
  SESSION_TAG_ENV,
  SESSION_TAG_VALUE,
  funnelEventErrors,
  sessionTagsFromEnv,
  validateFunnelEnvelope,
  wireEvent,
} from "./field-feedback.js";
export type {
  EnvelopeVerdict,
  EventKind,
  FieldRule,
  FunnelEnvelope,
  FunnelEvent,
  ReasonCode,
  SessionContext,
  SessionTag,
} from "./field-feedback.js";

// The north stars as ratios over funnel events (#2032): one computation for the lab and the field.
export {
  DEFAULT_FLOORS,
  LAB_FLOORS,
  METRICS,
  NORTH_STARS,
  SEGMENTS,
  compareArms,
  drift,
  floorOf,
  funnelReport,
  funnelReportBy,
  segmentOf,
  sessionsFromEnvelopes,
  withinWindow,
} from "./north-stars.js";
export type {
  ArmComparison,
  ArmMetric,
  ArmVerdict,
  ArmsReport,
  DriftFloor,
  DriftResult,
  DriftVerdict,
  FunnelReport,
  FunnelSession,
  MetricDefinition,
  NorthStar,
  Ratio,
  RatioKind,
  Segment,
} from "./north-stars.js";

// Spend per session and the ratio of totals (#2457): one code path for session.end, the collector and the lab.
export {
  CACHE_MULTIPLIERS,
  LONG_CONTEXT_RATES,
  LONG_CONTEXT_TOKENS,
  MODEL_PRICES,
  codeLines,
  modelUsageDollars,
  sessionDollars,
  spendRatio,
  transcriptSpend,
  usageSpend,
} from "./session-spend.js";
export type { SessionSpend, SpendPoint, SpendRatio } from "./session-spend.js";

// The field's spend report (#2457, #2035): total spend with yakcc over total spend without.
export { type AtomUse, type AtomUseReport, atomUseReport } from "./field-atoms.js";
export { fieldSessions, fieldSpendReport } from "./field-report.js";
export type { FieldSession, FieldSide, FieldSlice, FieldSpendReport } from "./field-report.js";

// Experiment arms (DEC-FIELD-FEEDBACK-001 point 6, #2034): interface settings tried on a share of projects.
export {
  ARM_SETTINGS,
  ARMS,
  OFFERED_ARMS,
  HOLDOUT_ANSWER,
  HOLDOUT_ARM,
  HOLDOUT_SHARE,
  clientSessionId,
  holdoutPoint,
  sessionHeldOut,
  assignArm,
  projectArm,
  projectKey,
} from "./arms.js";
export type { ArmSettings, ProjectArm } from "./arms.js";
export {
  type ContractTypes,
  type DeclarationsRecord,
  declarationsHash,
  declarationsRefusal,
  MAX_DECLARATIONS,
  MAX_OVERLOADS,
  MAX_SIGNATURE,
} from "./declarations.js";
