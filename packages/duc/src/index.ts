// SPDX-License-Identifier: Apache-2.0
//
// @yakcc/duc — the Def-Use Calculus influence layer.
//
// A semantics-free def-use graph over a strict-TS atom, plus the analyses that
// are theorems of the graph, quantified over every interpretation of its opaque
// nodes: sound may-influence with inspectable witnesses, graph non-interference
// as linear-time reachability, and monotone composition. See
// plans/wi-duc-influence-layer.md and GH #1161.

// Node's SHA-256 for canonicalization, where this entry runs (#1652): the same digests, faster.
import "./node-hashes.js";

export type {
  DiamondLabel,
  DiamondReason,
  DucGraph,
  DucNode,
  NodeId,
  NodeKind,
  NodeOrigin,
  ValueId,
} from "./types.js";
export { defMap, diamondSources, nodeId, nodeIndex, sources, valueId } from "./types.js";

export type {
  AcyclicityViolation,
  ConservationViolation,
  SingleAssignmentViolation,
  WellFormednessResult,
  WellFormednessViolation,
} from "./wellformed.js";
export { isEmitterValueName, isSourceName, sourceNamesOf } from "./source-names.js";
export { isWellFormed } from "./wellformed.js";
export {
  type DeclarationsRecord,
  DeclarationsError,
  fileDeclarations,
} from "./emit-declarations.js";

export type { LiftOptions } from "./lift.js";
export type { AtomShape } from "./lift.js";
export {
  COMPLETES,
  DECLARES,
  DucLiftError,
  atomShape,
  completionOf,
  declaredNamesOf,
  liftAtom,
} from "./lift.js";
export type { LiftFidelity } from "./fidelity.js";
export {
  graphFreeNames,
  liftFidelity,
  probedNames,
  sourceFreeNames,
  topLevelNames,
} from "./fidelity.js";
export type { EmitSignature } from "./emit-ts.js";
export { EmitError, emitTypeScript } from "./emit-ts.js";
export {
  STRICT_OPTIONS,
  strictDiagnostics,
  StrictTypeScriptError,
  strictTypeScript,
} from "./emit-ts-strict.js";
export {
  inlineSingleUse,
  LiftBackError,
  liftBack,
  tryReturns,
  undoDrift,
  keepStatements,
  statementsLiftBack,
  type StoredFunction,
} from "./emit-ts-inline.js";
export {
  exportedInPlace,
  readableText,
  readableTypeScript,
  type StrictReport,
} from "./emit-ts-readable.js";
export { emitterFetchText, readableFetchText } from "./emit-ts-fetch.js";
export {
  READABLE_SEED_FILE,
  READABLE_SOURCES,
  READABLE_VERSION,
  readableKey,
} from "./readable-version.js";
export type { PackedGraph, StoredLink } from "./store.js";
export type { RootedGraph } from "./root.js";
export { rootedGraph } from "./root.js";
export {
  GRAPH_FORMAT_VERSION,
  LIFTER_VERSION,
  ducBlockRoot,
  recordRoot,
  graphRoot,
  packGraph,
  packGraphAsync,
  sameFormatAs,
  storedAtOlderFormat,
  unpackGraph,
} from "./store.js";
export {
  canonicalizeGraph,
  graphIdentity,
  rulesFormatOf,
  underFormatRules,
} from "./canonical.js";

export type { DiamondSupport, InfluenceIndex, NodeSummary, WitnessTerm } from "./influence.js";
export {
  influenceCone,
  influenceIndex,
  influenceIndexWithSummaries,
  mayInfluence,
  mayInfluencePairs,
  renderWitness,
  usupp,
  usuppOfObservations,
  witness,
} from "./influence.js";

export type { Label, Labeling, NILeak, NIResult } from "./ni.js";
export { graphNI, labelBySymbol } from "./ni.js";

export type { BoundaryType, InfluenceEdge, RefinesInfluenceResult } from "./compose.js";
export {
  boundaryType,
  paramSources,
  paramSummaryMatrix,
  refine,
  RefineError,
  refinementIsMonotone,
  refinesInfluence,
} from "./compose.js";

export type {
  DucAttestation,
  DucInfluenceAttestation,
  DucNiAttestation,
  DucNiLeak,
} from "./attest.js";
export {
  DUC_ATTESTATION_VERSION,
  influenceAttestation,
  niAttestation,
  validateDucAttestation,
} from "./attest.js";
export type { AuthorityDelta, AuthorityEdge } from "./authority.js";
export { authorityDelta } from "./authority.js";
export type { GuardedFlow } from "./guard.js";
export { controlInfluence, guardedInfluence } from "./guard.js";
export type {
  CheckerFinding,
  CheckerSpec,
  SourceSelector,
} from "./checker.js";
export {
  CHECKER_SPEC_VERSION,
  checkerSpecHash,
  runChecker,
  validateCheckerSpec,
} from "./checker.js";
export { isHeapToken, type LoweringView, loweringView } from "./ordering.js";
export type {
  AtomSubmission,
  ClosureOptions,
  ClosureReport,
  SubmissionReport,
  SubmittedAtom,
} from "./closure.js";
export { checkSubmission, closureOf, linkReferences, requireSpecifiers } from "./closure.js";
export { LineFormError, parseLineForm, printLineForm } from "./line-form.js";
export type { RetrievalSignatureOptions } from "./retrieval-signature.js";
export { retrievalSignature } from "./retrieval-signature.js";
export type { Candidate } from "./similarity.js";
export { bagDistance, rankStructurally, structuralBag, structuralDistance } from "./similarity.js";
export type { BaseSet, PrimitiveLabels, PrimitiveReport, PrimitiveUse } from "./base-set.js";
export {
  BASE_SETS,
  ECMASCRIPT,
  KNOWN_PRIMITIVES,
  NODE,
  WEB,
  closingBaseSet,
  effectsOf,
  nondeterministicObservations,
  platformModule,
  primitiveReport,
} from "./base-set.js";
export type { Ambiguity, DucType, Signature, TypeReport } from "./infer-types.js";
export { assignable, inferTypes, parseType, typeToText } from "./infer-types.js";
export type { WasmModule, WasmSignature } from "./emit-wasm.js";
export { WASM_HOST, WasmEmitError, emitWasm, instantiateWasm } from "./emit-wasm.js";
export { emitWasmGc, instantiateWasmGc } from "./emit-wasm-gc.js";
export type { WasmGcModule } from "./emit-wasm-gc.js";
export { BIGNUM_ATOMS, RUNTIME_ATOMS, RUNTIME_PRIMITIVES_JS } from "./wasm-runtime-atoms.js";
export type { RuntimeAtom } from "./wasm-runtime-atoms.js";
export type { LlvmModule, NativeSignature, NativeType } from "./emit-llvm.js";
export { LlvmEmitError, emitLlvm } from "./emit-llvm.js";
export type { ObjectOptions } from "./native.js";
export {
  NATIVE_TARGETS,
  NOLIBC_CFLAGS,
  NativeToolError,
  RUNTIME_SOURCE,
  compileObject,
  compileRuntime,
} from "./native.js";
export type { NativeModule, NativeModuleStatement, NativeModules } from "./emit-llvm-boxed.js";
export { emitLlvmBoxed, emitNativeModules, moduleSymbol } from "./emit-llvm-boxed.js";
export type { NativeEsm, NativeImport } from "./emit-llvm-boxed.js";
export {
  DEFAULT_BINDING,
  ProgramError,
  programRecord,
  resolvePackageImport,
  unwrapModuleFunction,
} from "./program.js";
export type { ProgramRecord } from "./program.js";
export { buildProgram } from "./build.js";
export type { BuildOptions, BuildResult, BuildTimings } from "./build.js";
export {
  ecmaScriptLabel,
  ecmaScriptView,
  GENERIC_OPERATIONS,
  jsOperation,
  namedOperation,
  namedOperations,
} from "./ops.js";
export { byMeaning, contractSignature } from "./by-meaning.js";
export type { LeafFunction, LeafImpl, LeafType } from "./leaves.js";
export {
  LEAF_FUNCTIONS,
  LEAF_OPERATIONS,
  MATH_LEAVES,
  MEMORY_LEAF_NAMES,
  isLeafFunction,
  leafFunctionsJs,
} from "./leaves.js";
export type { OperationReference } from "./operations.js";
export {
  OPERATION_REFERENCES,
  atomCallees,
  atomGraph,
  atomNames,
  atomRoot,
  atomSource,
  linkedAtomGraph,
  mathOperation,
  operationReference,
  operationRoot,
} from "./operations.js";
export {
  PRIMITIVE_PARAM,
  expectedArgumentCount,
  isDefaultedParam,
  isPrimitiveParam,
  isRestParam,
  paramIndex,
} from "./params.js";
export { TO_PRIMITIVE_OPERATIONS, mayCallUserCode } from "./heap-labels.js";
export type {
  BackendOptions,
  ClosureAtom,
  ModulePart,
  ModuleRead,
  EmitTarget,
  EmittedFile,
  GraphBackend,
  GraphClosure,
} from "./emit-closure.js";
export {
  CLOSURE_BACKENDS,
  ClosureEmitError,
  EMIT_TARGETS,
  cValueLeavesFor,
  closureModule,
  closureReaches,
  emitClosure,
  inertModule,
  inlined,
  moduleDeclares,
  storedFunctions,
  goClosureBackend,
  jvmClosureBackend,
  llvmClosureBackend,
  nativeClosureBackend,
  pythonClosureBackend,
  rustClosureBackend,
  tsClosureBackend,
  wasmGcClosureBackend,
} from "./emit-closure.js";
export { GoEmitError, emitGo } from "./emit-go.js";
export { JvmEmitError, emitJvm } from "./emit-jvm.js";
export { PY_PRELUDE, PyEmitError, emitPython } from "./emit-py.js";
export { RustEmitError, emitRust } from "./emit-rust.js";

// The non-TypeScript front ends behind one interface (#1652): C, C++ and Rust (through rustc's
// LLVM IR) raised to atoms, for shave to decompose and store.
export type { RaiseInput, RaiseResult, RaisedFunction, Refusal } from "./raise.js";
export { compileCommands, raise, raisePath } from "./raise.js";
export type { FileArgs } from "./c-files.js";
export type { StaticDef } from "./raise-c.js";
export { staticKeys, staticsFromRecord } from "./native-statics.js";
export type { CLibrary, FunctionVectors, NativeOriginal, Vector } from "./c-evidence.js";
export {
  BUFFER,
  C_LIBRARY,
  attachVectors,
  checkVectors,
  differentialVectors,
  linkRaised,
  vectorable,
} from "./c-evidence.js";
export type { CCalls, CRecordAbi, CSignature } from "./raise-c.js";
// Findings (#1693): the record, its id, and a stored C closure run over the C memory model.
export type {
  CClosureRun,
  FindingClaimKind,
  FindingEvidence,
  FindingRecord,
  FindingRef,
  FindingSubject,
  CounterexampleEvidence,
  DisagreementEvidence,
  SmtResultEvidence,
  GraphFlowEvidence,
  ProbeEvidence,
  ProbeVerdict,
} from "./findings.js";
export {
  FINDING_CLAIM_KINDS,
  FindingFormatError,
  describeRun,
  evidenceRoot,
  findingId,
  libraryReaching,
  parseFinding,
  runCClosure,
  runMatches,
} from "./findings.js";
// Whether a program can feed a finding's subject its trigger (#1693): may-influence across a closure.
export type { TriggerSource, Triggerable } from "./triggerable.js";
export { UNCONTROLLED_LEAVES, closureFacts, triggerableIn } from "./triggerable.js";
// A flow with a witness (DEC-FINDINGS-PHASE2-001 §2): value edges a receiver re-derives.
export type { FlowSource, FlowStep, FlowWitness } from "./flow-witness.js";
export { VALUE_LEAVES, VALUE_OPS, checkFlowWitness, flowWitness } from "./flow-witness.js";

// Raising Python source (#1298), for `yakcc shave <file.py>` (#1652): a module's `ast` from the
// system's Python, and one function of it as the TypeScript the lifter reads. A function the raiser
// cannot write faithfully is refused with a RaiseError giving the reason.
export { RaiseError } from "./raise-rust.js";
export { pythonAst, raisePythonAtoms, raisePythonFunction } from "./raise-py.js";
export type { PyNode, PyRaisedAtom } from "./raise-py.js";

// Specialization (#2022, DEC-SPECIALIZE-001): a root with parameters bound to literals, reduced.
export {
  SpecializeError,
  differential,
  specialize,
  withBindings,
} from "./specialize.js";
export type {
  CallEvaluator,
  CallResult,
  Differential,
  EvaluatedCall,
  Literal,
  SpecializeOptions,
  SpecializeReport,
} from "./specialize.js";
export { type KnownHelper, knownHelper, knownHelperSource } from "./helpers.js";
export { typeScriptHelperOf } from "./exports-bindings.js";
export { TYPESCRIPT_HELPERS, type TypeScriptHelper } from "./typescript-helpers.js";
export { type CallSummary, type CalleeResolver, type Purity, purityOf } from "./purity.js";
/** The module the TypeScript lowering of one atom imports runtime primitives from (#1276, #2004). */
export { RUNTIME_MODULE } from "./runtime.js";
