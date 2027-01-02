// SPDX-License-Identifier: Apache-2.0
// @decision DEC-COMPILE-INDEX-002: @yakcc/compile barrel re-exports all public types
// and functions updated for the triplet substrate (WI-T04).
// Status: updated (#1663) — the AssemblyScript backend (assemblyScriptBackend, WasmBackend) is
// removed: wasm is the WasmGC backend in @yakcc/duc (`yakcc emit --target wasm-gc`).
// Originally implemented WI-T04; supersedes DEC-COMPILE-INDEX-001 (ContractId-based,
// WI-005). The ContractId re-export is removed; BlockMerkleRoot and SpecHash are
// the new identity types. AssembleOptions.knownContractIds → knownMerkleRoots.
// Rationale: The public API surface is: assemble(), tsBackend(),
// and the associated types Artifact, ProvenanceManifest, ProvenanceEntry,
// VerificationStatus, Backend.
// BlockMerkleRoot and SpecHash are re-exported for callers who need them without
// importing @yakcc/contracts directly.

export type { BlockMerkleRoot, SpecHash } from "@yakcc/contracts";

// Provenance manifest types
export type { VerificationStatus, ProvenanceEntry, ProvenanceManifest } from "./manifest.js";

// Backend types and factories
export type { Backend } from "./ts-backend.js";
export { tsBackend } from "./ts-backend.js";

// Artifact type and assembly entry point
export type { Artifact, AssembleOptions } from "./assemble.js";
export { assemble, resolveGranularity } from "./assemble.js";
export { undefinedNames, undefinedNamesRefusal } from "./undefined-names.js";

// Compiling from the stored graphs (#1279, DEC-COMPILE-GRAPH-SOURCE-001)
export { exportedName, graphSourceOf, withGraphSources } from "./graph-sources.js";
export type { GraphSearchOptions, GraphSearchResult } from "./graph-search.js";
export { searchGraphs } from "./graph-search.js";

// Resolution types (exported for advanced callers and testing)
export type { ResolvedBlock, ResolutionResult, SubBlockResolver } from "./resolve.js";
export { ResolutionError } from "./resolve.js";
export type { ResolutionErrorKind } from "./resolve.js";

// resolveComposition is exported for callers who want the traversal without assembly
export { resolveComposition } from "./resolve.js";

// buildManifest is exported for callers who build manifests from external ResolutionResults
export { buildManifest } from "./manifest.js";

// Whole-program DUC influence (S5, #1166, DEC-DUC-COMPOSITION-MONOTONE-001):
// assemble a program's influence from per-atom summaries + the strictness falsifier.
export type { BlockInfluence, ProgramInfluence, ProgramUnknown } from "./program-influence.js";
export { analyzeProgramInfluence, checkStrictnessRefinement } from "./program-influence.js";

// Slice-plan compilation path (WI-V2-GLUE-LEAF-CONTRACT)
// compileToTypeScript: SlicePlan → TS source (handles GlueLeafEntry verbatim)
// assertNoGlueLeaf: validate no glue before WASM compilation (DEC-V2-GLUE-LEAF-WASM-001)
// GlueLeafInWasmModeError: typed error for glue-in-WASM rejection
export {
  compileToTypeScript,
  assertNoGlueLeaf,
  GlueLeafInWasmModeError,
} from "./slice-plan.js";

// Candidate assembly entry point (WI-014-05)
export type { AssembleCandidateOptions } from "./assemble-candidate.js";
export { assembleCandidate, CandidateNotResolvableError } from "./assemble-candidate.js";

// Import gate -- compile-time enforcement of covered foreign imports (WI-508)
// DEC-WI508-IMPORT-GATE-001
export {
  assertNoUnexpandedImports,
  UnexpandedImportError,
  GATE_INTERCEPT_ALLOWLIST,
} from "./import-gate.js";
export type { AssertNoUnexpandedImportsOptions } from "./import-gate.js";

// Compose-by-reference project manifest (#1044, DEC-COMPOSE-BY-REF-MANIFEST-001)
// ProjectManifest is the project-level content-address registry for referenced atoms.
// Consumed by: #1045 (build-inline/materialize), #1046 (.d.ts stubs), #1047 (MCP tool).
export type { ProjectManifest, AtomReference, Substitution } from "./project-manifest.js";
export {
  ProjectManifestError,
  PROJECT_MANIFEST_PATH,
  parseProjectManifest,
  serializeProjectManifest,
  emptyManifest,
  addReference,
  materializedModulePath,
  materializedDtsPath,
  referenceImportLine,
  substitutionMap,
} from "./project-manifest.js";

// Compose-by-reference .d.ts generator (#1046, DEC-COMPOSE-BY-REF-DTS-001)
// generateAtomDts: SpecYak + symbol → .d.ts text so reference source typechecks pre-build.
// Consumed by: `yakcc build` (#1045/#1046 emission wiring), `yakcc_reference` (#1047).
export { generateAtomDts } from "./atom-dts.js";

// Emitting a registry root and its closure to a backend (#1651).
export type { ClosureHole, CollectOptions, GraphRootRef } from "./emit-root.js";
export { type MemberSlice, sliceClassMembers } from "./member-slice.js";
export {
  ClosureHolesError,
  SubstitutionError,
  collectClosure,
  resolveGraphRoot,
} from "./emit-root.js";

// Findings (#1693): a finding's evidence re-run before it is stored, and the audit of a root.
export type {
  Audit,
  AuditHit,
  Carried,
  CheckOptions,
  CounterexampleRun,
  FindingCheck,
  FindingSandbox,
  ImprovementsIn,
  L2Filing,
} from "./findings.js";
export {
  FINDING_CHECKER,
  auditRoot,
  carryFindings,
  checkFinding,
  DISAGREEMENTS_TRIED,
  closureTypeScript,
  fileDisagreementFindings,
  fileL2Findings,
  findingRow,
  improvementsIn,
} from "./findings.js";
// Improvements (#1694): the graph-only checks, and a fix checked by re-running a finding on it.
export { type GraphCheck, checkImprovementGraphs } from "./improvement-checks.js";
export { type FixCheck, checkFix, fixesOf } from "./fix.js";
export {
  type ApplyPlan,
  type ApplyPolicy,
  DEFAULT_APPLY_POLICY,
  graphSubstitutions,
  planApply,
} from "./apply.js";
// verify-l2 on named roots (DEC-FINDINGS-PHASE2-001 §1): the calls between functions.
export type { RootL2, RootL2Registry } from "./l2-roots.js";
export { conditionedContracts, rootL2Inputs, verifyRootL2 } from "./l2-roots.js";
