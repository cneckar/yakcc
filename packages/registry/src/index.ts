// SPDX-License-Identifier: Apache-2.0
// @decision DEC-STORAGE-009: SQLite + sqlite-vec for registry storage.
// Status: decided (MASTER_PLAN.md DEC-STORAGE-009); implemented by WI-003.
// Rationale: Single-file local store; vector index in the same DB; embeds
// cleanly into a CLI. Federation in v1 layers on top, not under.

// @decision DEC-NO-OWNERSHIP-011: No author identity, no signatures, no
// reserved columns for either in any type exported from this package.
// Status: decided (MASTER_PLAN.md DEC-NO-OWNERSHIP-011)

// @decision DEC-V1-FEDERATION-WIRE-ARTIFACTS-002: BlockTripletRow.artifacts
// threads artifact bytes from buildTriplet through registry storage and onto
// the federation wire. The field is required (NOT optional) — a missing-field
// default would silently treat "no artifacts" the same as "never threaded
// artifacts through" (Sacred Practice #5). Keyed by manifest-declared path;
// no ownership columns (DEC-NO-OWNERSHIP-011). Pre-WI-022 rows backfill with
// empty Map; their pre-existing blockMerkleRoot values are not recomputed.
// Status: decided (MASTER_PLAN.md WI-022)

// @decision DEC-SCHEMA-MIGRATION-002: WI-T03 replaces the v0 (contracts,
// implementations) two-table schema with a single `blocks` table keyed by
// BlockMerkleRoot with a spec_hash index. The public API surface changes:
//   - store(contract, impl) → storeBlock(row: BlockTripletRow)
//   - selectImplementation(contractId) → selectBlocks(specHash) + getBlock(merkleRoot)
// No dual-table coexistence; no fallback path (Sacred Practice #12).
// Status: decided (MASTER_PLAN.md WI-T03 Evaluation Contract)

// Internal import: used by BlockTripletRow, Registry, and related interface
// definitions throughout this file.
import type {
  BlockMerkleRoot,
  CanonicalAstHash,
  DeclarationsRecord,
  SpecHash,
} from "@yakcc/contracts";

// Re-export core content-address types so consumers can import from a single
// package. BlockMerkleRoot, CanonicalAstHash, and SpecHash appear in the public
// surface of BlockTripletRow, Registry, and related interfaces — callers need
// these types to construct and type-check registry calls without a direct
// @yakcc/contracts dependency. (export type re-export is separate from the
// import type above: the import brings names into scope locally; the export
// makes them available to consumers of this module.)
export type { BlockMerkleRoot, CanonicalAstHash, SpecHash } from "@yakcc/contracts";
import type { ImprovementRecord } from "./improvements.js";

/**
 * A specialized root's derivation (#2022, DEC-SPECIALIZE-001): the block root it is, the block root
 * it came from, its bindings and the reducer, outside every identity.
 */
export interface SpecializationRecord {
  /** The specialized block's root. */
  readonly root: string;
  /** The general block's root it was derived from. */
  readonly fromRoot: string;
  /** Canonical JSON of `{ <parameter index>: <literal> }`. */
  readonly bindings: string;
  /** The reducer's name and version (`duc/specialize@<n>`). */
  readonly derivedBy: string;
  /** The differential check it passed, as JSON (inputs run, agreed). */
  readonly evidence: string;
  readonly createdAt?: number;
}

// Re-export query surface types from @yakcc/contracts so consumers can import
// from a single package (DEC-V3-IMPL-QUERY-005 coexistence contract).
export type { QueryIntentCard, QueryTypeSignatureParam } from "@yakcc/contracts";
export { canonicalizeQueryText } from "@yakcc/contracts";

// ---------------------------------------------------------------------------
// Registry value types (v0.6 triplet schema)
// ---------------------------------------------------------------------------

/**
 * A complete block triplet row as stored in (and retrieved from) the `blocks`
 * table. This is the canonical in-memory representation of a registered block.
 *
 * No ownership-shaped columns — DEC-NO-OWNERSHIP-011.
 */
export interface BlockTripletRow {
  /**
   * The block's content address: BLAKE3(spec_hash ‖ graph_root ‖ proof_root) for a block with a
   * graph (`graphRoot`), else BLAKE3(spec_hash ‖ BLAKE3(impl) ‖ proof_root).
   */
  readonly blockMerkleRoot: BlockMerkleRoot;
  /**
   * BLAKE3(canonicalize(spec.yak)) — the spec's content address.
   * Two blocks that satisfy the same contract share a spec_hash.
   */
  readonly specHash: SpecHash;
  /**
   * The canonicalized spec bytes. Stored to avoid re-canonicalization on read
   * and to verify integrity of specHash.
   */
  readonly specCanonicalBytes: Uint8Array;
  /** The impl.ts source text as UTF-8. */
  readonly implSource: string;
  /** The proof/manifest.json content, serialized as JSON text. */
  readonly proofManifestJson: string;
  /** The declared verification level: L0 | L1 | L2 | L3. */
  readonly level: "L0" | "L1" | "L2" | "L3";
  /** Unix epoch milliseconds of insertion. */
  readonly createdAt: number;
  /**
   * BLAKE3 hash of the canonical AST of impl.ts.
   * Two impls that are semantically identical under AST canonicalization share
   * this hash even if their source text differs. Used for deduplication and
   * cross-spec reuse detection. Populated by `canonicalAstHash(implSource)`.
   */
  readonly canonicalAstHash: CanonicalAstHash;
  /**
   * BlockMerkleRoot of the recursion-tree parent from which this block was shaved.
   * NULL (or omitted) means this block is the root of its recursion tree — e.g.
   * a hand-authored seed block or shave's top-level proposal.
   * Non-null values record lineage for atoms produced during a shave recursion.
   * Population of this field is deferred to shave persistence (WI-014-04 follow-up);
   * callers should default to null when constructing rows today.
   */
  readonly parentBlockRoot?: BlockMerkleRoot | null;
  /**
   * Artifact bytes keyed by manifest-declared path (same paths as
   * `manifest.artifacts[*].path`). This Map is the single source of truth for
   * the artifact bytes that fed into `blockMerkleRoot()` — it MUST be the exact
   * Map passed to `blockMerkleRoot({..., artifacts})` at row-construction time.
   *
   * Required (NOT optional). Callers that have no artifact bytes supply
   * `new Map()`. A missing field is a compile-time error — Sacred Practice #5.
   *
   * Pre-WI-022 rows that were persisted before this field existed hydrate with
   * `new Map()` (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002 migration note).
   *
   * No ownership-shaped keys or values — DEC-NO-OWNERSHIP-011.
   */
  readonly artifacts: ReadonlyMap<string, Uint8Array>;

  // ---------------------------------------------------------------------------
  // Migration-6 fields (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 / WI-V2-04 L2)
  // ---------------------------------------------------------------------------

  /**
   * Block kind discriminator. 'local' for yakcc-shaved blocks (the default for
   * all pre-v6 rows); 'foreign' for foreign npm/Node opaque leaf blocks.
   *
   * Optional for backwards compatibility: existing callsites that omit `kind`
   * are treated as 'local' by the storage layer (L2-I3 invariant guard).
   * Hydrated rows always carry an explicit value ('local' or 'foreign').
   */
  readonly kind?: "local" | "foreign";

  /**
   * npm package name or Node built-in specifier (e.g. `"node:fs"`, `"ts-morph"`).
   * Non-null only when kind='foreign'. Null / absent for local blocks.
   * L2-I3: if kind='foreign', foreignPkg MUST be non-null (enforced at storeBlock).
   */
  readonly foreignPkg?: string | null;

  /**
   * Exported symbol name consumed at the use site (e.g. `"readFileSync"`).
   * Non-null only when kind='foreign'. Null / absent for local blocks.
   * L2-I3: if kind='foreign', foreignExport MUST be non-null (enforced at storeBlock).
   */
  readonly foreignExport?: string | null;

  /**
   * Optional BLAKE3 hash of the .d.ts declaration text at storage time.
   * Present when the foreign block was snapshotted with type-drift identity.
   * Null / absent when not snapshotted or for local blocks.
   */
  readonly foreignDtsHash?: string | null;

  // ---------------------------------------------------------------------------
  // Migration-7 fields (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / P1)
  // ---------------------------------------------------------------------------

  /**
   * Workspace package directory from which this atom was shaved
   * (e.g. `"packages/cli"`). Non-null only for local blocks produced by
   * `yakcc bootstrap`. Null / absent for foreign atoms, seed blocks, and
   * compose-time atoms (any caller that does not supply source context).
   *
   * Optional (not required) so all pre-v7 callers — federation.ts, seed.ts,
   * assemble-candidate.ts — compile without changes (T11 invariant).
   * First-observed-wins via INSERT OR IGNORE in storeBlock; a second store with
   * null does not overwrite an existing non-null value.
   *
   * @decision DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001
   */
  readonly sourcePkg?: string | null;

  /**
   * Workspace-relative path of the originating .ts source file
   * (e.g. `"packages/cli/src/commands/compile.ts"`). Non-null only for local
   * blocks produced by `yakcc bootstrap`. Null / absent otherwise.
   *
   * sourcePkg is always a prefix of sourceFile when both are non-null.
   *
   * @decision DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001
   */
  readonly sourceFile?: string | null;

  /**
   * Byte offset of the atom's `implSource` within `sourceFile`. Used to sort
   * multiple atoms from the same file when reconstructing source order during
   * compile-self (P2). Null when unknown (all pre-v7 rows, foreign atoms,
   * seed blocks).
   *
   * NOT folded into blockMerkleRoot — provenance is metadata only.
   *
   * @decision DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001
   */
  readonly sourceOffset?: number | null;

  // ---------------------------------------------------------------------------
  // Migration-15 field (DEC-DUC-USUPP-PROVENANCE-001 / GH #1163)
  // ---------------------------------------------------------------------------

  /**
   * The DUC conservation-gate result for this atom, serialized as JSON — the
   * atom's *unknown-support* (`usupp`): the declared unknowns (`♦`-sources) its
   * observations depend on, each carrying `symbol`, `reason`, and optional
   * `module`, plus a `liftError` when the fragment could not be lifted. This is
   * the computed provenance fact that replaces shave's informal "candidate
   * pending audit" status (`@yakcc/duc`).
   *
   * Null / absent when the atom has no unknowns and lifted cleanly (a fully
   * closed graph), and for every pre-v15 row. NOT folded into blockMerkleRoot —
   * provenance metadata only; first-observed-wins via INSERT OR IGNORE.
   *
   * @decision DEC-DUC-USUPP-PROVENANCE-001
   */
  readonly ducUsupp?: string | null;
  /**
   * JSON provenance of how the corpus artifact was derived: `{"derivation":"human"|"tool"|"ai"}`
   * (DEC-RETRIEVAL-DERIVATION-001). Null when not recorded. Not part of the block identity.
   */
  readonly derivationJson?: string | null;
  /**
   * The root of the DUC implementation this block is keyed on (#1656, DEC-DUC-GRAPH-ROOT-001).
   * When non-null, `blockMerkleRoot` = BLAKE3(spec_hash ‖ graph_root ‖ proof_root) and
   * `implSource` is the graph's TypeScript lowering (a cache the root does not cover); the graph
   * is the registry's implementation row (specHash, graphRoot). Null for a block keyed on its text.
   */
  readonly graphRoot?: string | null;
}

/**
 * A contract paired with a similarity score indicating how well it matches
 * a caller's proposal. Scores are in [0, 1] where 1.0 is an exact canonical
 * match. Scores are only meaningful relative to each other within a single
 * search response — do not use cosine distance as a correctness criterion
 * (DEC-EMBED-010, DESIGN.md "The embedding is just an index").
 *
 * Retained for the search() path which returns ContractSpec-level matches
 * against the spec_hash index.
 */
export interface Match {
  /** The spec hash identifying the matched contract. */
  readonly specHash: SpecHash;
  /** Similarity score in [0, 1]. Higher is closer. */
  readonly score: number;
}

/**
 * A candidate returned by vector search: a Match plus the BlockMerkleRoots
 * of all blocks satisfying the matched spec.
 */
export interface Candidate {
  readonly match: Match;
  /** All block merkle roots satisfying the matched spec. */
  readonly blockMerkleRoots: readonly BlockMerkleRoot[];
}

/**
 * Provenance metadata for a block identified by BlockMerkleRoot.
 *
 * This record intentionally carries no author identity or signature fields
 * (DEC-NO-OWNERSHIP-011). Trust mechanisms, if they arrive, attach to block
 * merkle roots in a sidecar layer — they do not pre-bake columns here.
 */
export interface Provenance {
  /** Recorded test runs against this block. */
  readonly testHistory: readonly ProvenanceTestEntry[];
}

/**
 * A suite's run against a block (#1838). `suiteId` names what ran: `mutation-gate` (the atom's
 * property tests passed and killed its mutants when shave stored it) or `conformance` (it
 * reproduced its original's differential vectors).
 */
export interface TestRun {
  readonly suiteId: string;
  readonly passed: boolean;
  /** Milliseconds since the epoch. */
  readonly at: number;
}

/**
 * An L2 verdict (#1421): `proven` only when every obligation was proven; otherwise the verifier's
 * `not-proven` or `no-obligations`. `record` is the canonical `yakcc-l2-record/1` JSON (each
 * obligation's outcome: proven, disproven, unknown, timeout or unsupported), `recordHash` its BLAKE3.
 */
export interface L2VerdictRow {
  readonly verdict: string;
  readonly record: string;
  readonly recordHash: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
}

/** A block with a disproven L2 obligation, and the implementation it is keyed on. */
export interface L2Disproven {
  readonly merkleRoot: BlockMerkleRoot;
  readonly specHash: string;
  readonly graphRoot: string;
}

/** A named root with a disproven L2 obligation, and the contract it was checked against. */
export interface L2RootDisproven {
  readonly graphRoot: string;
  readonly specHash: string;
}

/** One recorded test run in a provenance record. */
export interface ProvenanceTestEntry {
  readonly runAt: string;
  readonly passed: boolean;
  readonly caseCount: number;
}

// ---------------------------------------------------------------------------
// WI-V2-BOOTSTRAP-01: BootstrapManifestEntry — export-manifest primitive
// ---------------------------------------------------------------------------

/**
 * One entry per stored block, suitable for committed-artifact comparison.
 * Excludes timestamps and other non-deterministic columns (createdAt, ROWID).
 *
 * Used by `yakcc bootstrap --verify` (WI-V2-BOOTSTRAP-03) for byte-identity
 * gating: the caller serialises a `readonly BootstrapManifestEntry[]` (sorted
 * ascending by blockMerkleRoot) to JSON, commits the result as
 * `bootstrap/expected-roots.json`; the nightly re-derives it, twice, and compares.
 *
 * @decision DEC-V2-BOOTSTRAP-MANIFEST-001
 * @title BootstrapManifestEntry excludes non-deterministic columns
 * @status accepted
 * @rationale createdAt and ROWID vary per-environment and per-run. Including
 *   them would make the committed artifact non-reproducible. The six fields
 *   below are all content-addressed (derived from artifact bytes via BLAKE3) —
 *   the same block stored on any machine at any time produces the same entry.
 *   This is the load-bearing determinism contract for the bootstrap demo.
 */
export interface BootstrapManifestEntry {
  /** Content address of the block triplet (BLAKE3 of spec||impl||proof). */
  readonly blockMerkleRoot: BlockMerkleRoot;
  /** Content address of the spec.yak (BLAKE3 of canonicalized spec bytes). */
  readonly specHash: SpecHash;
  /** String form of the canonical AST hash of impl.ts. */
  readonly canonicalAstHash: string;
  /** BlockMerkleRoot of the recursion-tree parent, or null for root blocks. */
  readonly parentBlockRoot: BlockMerkleRoot | null;
  /** Hex BLAKE3-256 of the UTF-8 bytes of the block's `impl_source` column. */
  readonly implSourceHash: string;
  /** Hex BLAKE3-256 of the UTF-8 bytes of the block's `proof_manifest_json` column. */
  readonly manifestJsonHash: string;
}

// ---------------------------------------------------------------------------
// P2: WorkspacePlumbingEntry — one row from workspace_plumbing
// (DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001 / WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P2)
// ---------------------------------------------------------------------------

/**
 * One row from the `workspace_plumbing` table.
 *
 * Captures non-atom workspace files (package.json, tsconfig*.json,
 * pnpm-workspace.yaml, etc.) needed to make a recompiled workspace
 * pnpm-installable and buildable. Populated by `yakcc bootstrap`.
 *
 * @decision DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001
 * @title workspace_plumbing is the single authority for non-atom bootable files
 * @status accepted (WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P2)
 * @rationale Compile-self must reconstruct a pnpm workspace from the registry
 *   alone. Reading plumbing files from the live filesystem at compile-self time
 *   would be a parallel authority (Sacred Practice #12). The workspace_plumbing
 *   table is populated during bootstrap and read at compile-self time; no
 *   filesystem fallback is permitted at compile-self time.
 */
export interface WorkspacePlumbingEntry {
  /**
   * Workspace-relative path of the captured file
   * (e.g. 'package.json', 'packages/cli/package.json').
   * Must not start with '/' or contain '..'.
   */
  readonly workspacePath: string;
  /** Raw file bytes, byte-faithful (no normalization). */
  readonly contentBytes: Uint8Array;
  /**
   * BLAKE3-256 hex digest of contentBytes.
   * Verified by storeWorkspacePlumbing at write time.
   */
  readonly contentHash: string;
  /** Unix epoch milliseconds of first insertion. */
  readonly createdAt: number;
}

// ---------------------------------------------------------------------------
// WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE: SourceFileGlueEntry — one row from source_file_glue
// (DEC-V2-GLUE-CAPTURE-AUTHORITY-001 / WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333)
// ---------------------------------------------------------------------------

/**
 * One row from the `source_file_glue` table.
 *
 * Captures all non-atom byte regions of a single source file as a single
 * concatenated blob. The blob is the byte content of the file minus the byte
 * ranges of each atom's implSource (in source order), concatenated in the order
 * they appear in the source file:
 *
 *   glue_blob = F[0..A1.start) ++ F[A1.end..A2.start) ++ ... ++ F[An.end..fileLen)
 *
 * The consumer (compile-self) reconstructs the original file by interleaving
 * atom implSources with slices of this blob, using blocks.source_offset as the
 * single authority for atom byte positions.
 *
 * @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
 * @title Per-file glue lives in source_file_glue; single concatenated blob per
 *   (source_pkg, source_file); boundaries derived from blocks.source_offset at
 *   consume time — no dual-authority with blocks.source_offset column.
 * @status decided (WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333)
 *
 * No ownership-shaped fields — DEC-NO-OWNERSHIP-011.
 * No merkle-root field — glue is workspace-reconstruction metadata, not a
 *   registry citizen. contentHash is BLAKE3-256 for integrity/dedup only.
 */
export interface SourceFileGlueEntry {
  /**
   * Workspace package directory (e.g. 'packages/cli').
   * Must match the sourcePkg on the corresponding blocks rows.
   */
  readonly sourcePkg: string;
  /**
   * Workspace-relative path of the source file (e.g. 'packages/cli/src/commands/foo.ts').
   * Must match the sourceFile on the corresponding blocks rows.
   */
  readonly sourceFile: string;
  /**
   * BLAKE3-256 hex digest of contentBlob.
   * Verified at write time; callers must supply a matching hash.
   */
  readonly contentHash: string;
  /**
   * Concatenated bytes of all non-atom regions in source order.
   * Length: fileLength - sum(atom.implSource.length for atoms in this file).
   */
  readonly contentBlob: Uint8Array;
  /** Unix epoch milliseconds of first insertion. */
  readonly createdAt: number;
}

// ---------------------------------------------------------------------------
// WI-V2-04 L2: ForeignRefRow — one entry from block_foreign_refs
// (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 / WI-V2-04 L2)
// ---------------------------------------------------------------------------

/**
 * One row from the `block_foreign_refs` table.
 *
 * Tracks the foreign-dependency tree of a non-foreign block: each row records
 * one foreign atom referenced at a specific declaration_index in the parent
 * block's impl/spec. Returned in declaration_index ASC order by getForeignRefs().
 *
 * No ownership-shaped fields — DEC-NO-OWNERSHIP-011.
 */
export interface ForeignRefRow {
  /** The non-foreign block that depends on the foreign atom. */
  readonly parentBlockRoot: BlockMerkleRoot;
  /** The foreign block (kind='foreign') referenced at declarationIndex. */
  readonly foreignBlockRoot: BlockMerkleRoot;
  /** 0-based position of this foreign reference in the parent block's impl/spec. */
  readonly declarationIndex: number;
}

// ---------------------------------------------------------------------------
// #355: BlockOccurrenceEntry — one row from block_occurrences
// (DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001 / WI-V2-STORAGE-IDEMPOTENT-RECOMPILE)
// ---------------------------------------------------------------------------

/**
 * One row from the `block_occurrences` table.
 *
 * Records a single occurrence of a block atom at a specific position in a
 * source file. Per-occurrence state is authoritative here; the legacy
 * `blocks.source_offset` column is a write-once shim for the first observed
 * occurrence and must not be used as an authoritative offset after re-bootstrap.
 *
 * @decision DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001
 * @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
 *
 * No ownership-shaped fields — DEC-NO-OWNERSHIP-011.
 */
export interface BlockOccurrenceEntry {
  /**
   * Workspace package directory (e.g. 'packages/cli').
   * Part of the composite PK in block_occurrences.
   */
  readonly sourcePkg: string;
  /**
   * Workspace-relative path of the source file
   * (e.g. 'packages/cli/src/commands/bootstrap.ts').
   * Part of the composite PK.
   */
  readonly sourceFile: string;
  /**
   * JS string character offset of the atom's implSource within sourceFile.
   * This is the current-truth offset from the most recent bootstrap pass —
   * NOT the stale first-observed-wins value in blocks.source_offset.
   */
  readonly sourceOffset: number;
  /**
   * JS string character count of the atom's implSource.
   * Materialized so reconstruction does not need a join against blocks.
   */
  readonly length: number;
  /** Content address of the atom block. FK → blocks(block_merkle_root). */
  readonly blockMerkleRoot: string;
}

// ---------------------------------------------------------------------------
// WI-025: Intent query shape + vector-search types (findCandidatesByIntent)
// ---------------------------------------------------------------------------

// @decision DEC-VECTOR-RETRIEVAL-004
// title: IntentQuery is a local structural type, not an import from @yakcc/shave
// status: accepted
// rationale: @yakcc/shave depends on @yakcc/registry, so importing IntentCard
//   from @yakcc/shave into @yakcc/registry would create a circular dependency.
//   IntentQuery is a structural subset of IntentCard (same field names and types
//   for the fields used by findCandidatesByIntent). Any IntentCard value is
//   assignable to IntentQuery without casting. The query method only needs
//   behavior, inputs[].{name,typeHint}, and outputs[].{name,typeHint} — the
//   remaining IntentCard fields (modelVersion, promptVersion, etc.) are
//   irrelevant to the KNN query. TypeScript's structural typing ensures
//   IntentCard values pass to findCandidatesByIntent without explicit conversion.

/** A named typed parameter used in an intent query (structural subset of IntentCard). */
export interface IntentQueryParam {
  readonly name: string;
  readonly typeHint: string;
}

/**
 * A minimal intent query shape for findCandidatesByIntent().
 *
 * Structurally compatible with @yakcc/shave's IntentCard — any IntentCard
 * is assignable here. @yakcc/registry intentionally does not import IntentCard
 * to avoid a circular dependency (DEC-VECTOR-RETRIEVAL-004).
 */
export interface IntentQuery {
  readonly behavior: string;
  readonly inputs: readonly IntentQueryParam[];
  readonly outputs: readonly IntentQueryParam[];
}

// ---------------------------------------------------------------------------
// WI-025: Vector-search result types
// ---------------------------------------------------------------------------

// @decision DEC-VECTOR-RETRIEVAL-002
// title: Query-text derivation rule for findCandidatesByIntent
// status: accepted
// rationale: The query text is constructed by joining the card's behavior string
//   with each input's "name: typeHint" and each output's "name: typeHint",
//   separated by newlines. This produces a text that captures the full functional
//   signature and behavioral intent in a format the embedding model understands.
//   The join mirrors what is embedded at write time (storeBlock generates embeddings
//   from the spec's behavior+parameter text), so query and document vectors are in
//   the same semantic space. Empty inputs/outputs are handled gracefully (the
//   behavior string alone is a valid query).

/**
 * A candidate block returned by findCandidatesByIntent().
 *
 * cosineDistance is the raw KNN distance from sqlite-vec (lower = more similar).
 * structuralScore is present only when rerank: "structural" was requested;
 * it is the structural match score used in the combined ranking formula.
 *
 * Do not use cosineDistance as a correctness criterion — it is a retrieval
 * index, not a behavioral proof (DEC-EMBED-010, DESIGN.md cornerstone #4).
 */
export interface CandidateMatch {
  /** The full block triplet row. */
  readonly block: BlockTripletRow;
  /**
   * Which channel found this candidate: the embedding KNN, the lexical index, or both.
   * Set only when a lexical channel was requested.
   */
  readonly retrievalChannel?: "knn" | "lexical" | "both" | undefined;
  /**
   * Cosine distance from the query embedding to this block's spec embedding.
   * Lower values indicate greater semantic similarity.
   * Results are ordered ascending in cosineDistance by default.
   */
  readonly cosineDistance: number;
  /**
   * Combined structural match score. Present only when rerank: "structural"
   * was requested. Derived from structuralMatch(querySpec, candidateSpec).
   * 1.0 = exact structural match; 0.0 = no structural match.
   *
   * @decision DEC-VECTOR-RETRIEVAL-003
   * @title Structural rerank scoring formula
   * @status accepted
   * @rationale The combined ranking score is (1 - cosineDistance) + structuralScore,
   *   sorted descending. This additive formula gives equal weight to cosine similarity
   *   and structural match quality. structuralScore from structuralMatch is 0 or 1 at
   *   v0 (binary: matches or not). A multiplicative formula was rejected because it
   *   would zero-out structurally-unmatched results, collapsing them all to the same
   *   rank and making cosine order meaningless among mismatches.
   */
  readonly structuralScore?: number | undefined;
}

/**
 * Options for findCandidatesByIntent().
 */
export interface FindCandidatesOptions {
  /**
   * Maximum number of candidates to retrieve from the KNN index.
   * Defaults to 10.
   */
  readonly k?: number | undefined;
  /**
   * Reranking strategy. Defaults to "none" (cosine distance order only).
   * - "none": return KNN results ordered by ascending cosineDistance.
   * - "structural": reorder by combined (1 - cosineDistance) + structuralScore descending.
   */
  readonly rerank?: "structural" | "none" | undefined;
  /**
   * Add a lexical (BM25) channel over the stored specs, fused with the embedding KNN by
   * reciprocal rank fusion (DEC-RETRIEVAL-LEXICAL-001, WI-REUSE B3, #1260). Off by
   * default. Enabling it scans every spec in the registry once per call, so the cost is
   * linear in registry size. Use it when rare identifiers matter more than cost.
   */
  readonly lexical?: boolean | undefined;
}

// ---------------------------------------------------------------------------
// WI-V3-DISCOVERY-IMPL-QUERY: Multi-dimensional query types (D2+D3 ADRs)
// ---------------------------------------------------------------------------

// @decision DEC-V3-IMPL-QUERY-004
// title: QueryCandidate shape + autoAccepted flag
// status: accepted
// rationale: D2 §Q3 established Candidate shape; D3 §Q1 pinned autoAccepted:boolean.
//   Renamed QueryCandidate (not Candidate) to avoid shadowing the existing Candidate
//   type (for search() path) already exported from this module. The autoAccepted flag
//   is computed at query time (never inherited from storage) per D3 §Q1.
//   perDimensionScores uses null (not undefined) for zero-vector dimensions per D1.

/**
 * Per-dimension cosine similarity scores for a QueryCandidate.
 *
 * In v1 (single unified embedding column), `unified` carries the sole
 * combinedScore. The per-dimension keys (behavior, guarantees, …) are reserved
 * for v3.1 when migration 7 (5-column schema) ships. Callers must key off
 * `unified` for v1; per-dimension keys will be undefined.
 *
 * A dimension is absent (undefined) when the query did not include that dimension,
 * OR when the stored atom has a zero vector for that dimension (D1 absent-dimension
 * fallback). null means the dimension was queried but the stored atom has no signal.
 *
 * This lets callers distinguish "not queried" from "queried but no signal".
 */
export interface PerDimensionScores {
  /** v1 unified score — present in all v1 QueryCandidate results (DEC-V3-IMPL-QUERY-003). */
  readonly unified?: number | null | undefined;
  /** Reserved for v3.1 per-dimension schema (migration 7 / D1). */
  readonly behavior?: number | null | undefined;
  readonly guarantees?: number | null | undefined;
  readonly errorConditions?: number | null | undefined;
  readonly nonFunctional?: number | null | undefined;
  readonly propertyTests?: number | null | undefined;
}

/**
 * A candidate returned by findCandidatesByQuery().
 *
 * Extends CandidateMatch with multi-dimensional scores (D2 §Q3 + D3 §Q1).
 *
 * @decision DEC-V3-IMPL-QUERY-004 (see above)
 */
export interface QueryCandidate extends CandidateMatch {
  /** Per-dimension cosine similarity scores in [0, 1]. */
  readonly perDimensionScores: PerDimensionScores;
  /**
   * Weighted sum of per-dimension scores, normalized over surviving dimensions.
   * Always in [0, 1] (D3 §Q1 renormalized formula).
   * Formula: Σ(weights[d] * similarity[d]) / Σ(weights[d])  for d in surviving_dims
   * where similarity[d] = 1 - L²/4 (re-stated: 1 - cosineDistance[d]/2).
   *
   * @decision DEC-V3-IMPL-QUERY-007 — re-stated 1 - L²/4 formula inline.
   * Canonical site: discovery-eval-helpers.ts cosineDistanceToCombinedScore.
   */
  readonly combinedScore: number;
  /**
   * True when the auto-accept rule fires (@yakcc/discovery-search autoAccepts, #1662): combinedScore
   * > 0.92, or > 0.85 with a gap to top-2 > 0.05
   * (D2 §Q5 + D3 §Q1). Always false for CandidateNearMiss entries.
   */
  readonly autoAccepted: boolean;
}

/**
 * A near-miss candidate that failed at a pipeline filter stage.
 *
 * Returned in FindCandidatesByQueryResult.nearMisses when 0 regular candidates
 * survive all pipeline stages (D3 §Q6).
 *
 * @decision DEC-V3-IMPL-QUERY-006
 * @title D3 5-stage pipeline + CandidateNearMiss envelope
 * @status accepted
 * @rationale D3 §Q6 requires near-miss surfacing when the pipeline returns 0
 *   candidates. Near-misses are drawn from Stage 1 K' candidates, annotated
 *   with failedAtLayer and failureReason. autoAccepted is always false (D3 §Q1).
 *   The v3 pipeline: Stage1=KNN, Stage2=structural, Stage3=strictness,
 *   Stage4=reserved(no-op), Stage5=ranking+tiebreak. Stage 4 is a pass-through
 *   with @decision annotation per DEC-VERIFY-010 trigger (v3.1 boundary).
 */
export interface CandidateNearMiss extends QueryCandidate {
  /** Always false — near-misses are never auto-accepted. */
  readonly autoAccepted: false;
  /**
   * Pipeline layer at which this candidate was rejected:
   * - 'structural'    — failed Stage 2 (structuralMatch returned false)
   * - 'strictness'    — failed Stage 3 (level/purity/threadSafety mismatch)
   * - 'property_test' — reserved Stage 4 (v3.1; unused in v3)
   * - 'min_score'     — survived filter stages but combinedScore < minScore
   */
  readonly failedAtLayer: "structural" | "strictness" | "property_test" | "min_score";
  /** One-line human-readable rejection reason. */
  readonly failureReason: string;
}

/**
 * Options for findCandidatesByQuery().
 *
 * @decision DEC-V3-IMPL-QUERY-003
 * @title Per-dimension weight collapse for v1 (key 'unified')
 * @status accepted
 * @rationale v1 of findCandidatesByQuery uses a single unified embedding column
 *   (the existing contract_embeddings.embedding) rather than the 5 per-dimension
 *   columns planned by D1 (those require schema migration 7, deferred).
 *   Per-dimension weights in QueryIntentCard.weights are accepted by the API
 *   surface for forward-compatibility but collapsed to a single weight key
 *   ('unified') internally. The combinedScore is computed from the single
 *   cosineDistance as: 1 - L²/4. All perDimensionScores map to the unified
 *   score; per-dimension granularity ships in v3.1 once migration 7 lands.
 */
export interface FindCandidatesByQueryOptions {
  /**
   * Embedding provider model ID used to write the query-time vectors.
   * Must match the registry's stored model ID; otherwise the query is rejected
   * with reason='cross_provider_rejected' (D2 cross-provider invariant).
   * Defaults to the registry's own embedding provider model ID.
   */
  readonly queryEmbeddings?: { readonly modelId: string } | undefined;
}

/**
 * Result envelope for findCandidatesByQuery().
 *
 * Distinguishes matched candidates from near-misses (D3 §Q6).
 * The two lists are always separate; matched candidates are never mixed
 * with near-misses (D3 §Q6 "result envelope distinction").
 */
export interface FindCandidatesByQueryResult {
  /** Matched candidates that survived all pipeline stages, ranked by combinedScore. */
  readonly candidates: readonly QueryCandidate[];
  /**
   * Near-miss candidates when candidates is empty (0 survivors).
   * Empty array when candidates is non-empty.
   */
  readonly nearMisses: readonly CandidateNearMiss[];
}

// ---------------------------------------------------------------------------
// Registry interface (v0.6 triplet schema)
// ---------------------------------------------------------------------------

/**
 * The primary interface for all registry operations.
 *
 * The registry is monotonic: `storeBlock` is the only mutation; there is no
 * `delete` or `update`. Entries improve monotonically as stricter blocks are
 * added alongside originals.
 *
 * Selection operates at two levels:
 *   - `selectBlocks(specHash)` returns all blocks satisfying a spec.
 *   - `getBlock(merkleRoot)` retrieves a specific block by content address.
 */
/**
 * One reference's link, stored outside the graph's identity (#1279, #1275 decision 2B): the
 * reference by reason, symbol and module, and the contract (`specHash`) it links to.
 */
export interface DucLinkRow {
  readonly reason: string;
  readonly symbol: string;
  readonly module?: string;
  readonly spec: string;
}

/** How far a receiver trusts an implementation (#1287): its claim, its evidence, a second implementation. */
export type DucTrustLevel = "claimed" | "conforming" | "corroborated";

/**
 * An implementation of a contract as a DUC graph (#1291, DEC-DUC-FORMAT-001), keyed by the pair
 * (contract `specHash`, `graphRoot`). The root commits to the graph's identity, its links and its
 * format version (DEC-DUC-GRAPH-ROOT-001); the identity is the structural key the graph is stored
 * and searched by. Several graphs may implement one contract. Everything after `links` is attached
 * to the implementation, outside its root.
 */
export interface DucImplementationRow {
  readonly specHash: string;
  /**
   * The contract's canonical bytes, when it is stored with the implementation: an implementation
   * received over the wire has no block to carry it.
   */
  readonly specCanonicalBytes?: Uint8Array | null;
  readonly graphIdentity: string;
  readonly graphRoot: string;
  /** The format version the root and the structure's encoding are in. */
  readonly formatVersion: number;
  /** The version of the lifter that produced the graph: provenance. */
  readonly lifterVersion: number;
  /** The structure (no origins, no links), brotli-compressed. */
  readonly structure: Uint8Array;
  readonly links: readonly DucLinkRow[];
  /** Origin annotations, brotli-compressed, or null. */
  readonly annotations?: Uint8Array | null;
  /** BLAKE3(spec_hash ‖ graph_root ‖ proof_root), when the proof root is known. */
  readonly blockRoot?: string | null;
  /** The block triplet this implementation was shaved as, when there is one. */
  readonly blockMerkleRoot?: string | null;
  /** The trust level a receiver gave it, when it was received rather than shaved here. */
  readonly trustLevel?: DucTrustLevel | null;
  /** Its conformance vectors, as canonical JSON. */
  readonly evidence?: string | null;
  /** The base set it was checked against, as JSON (`{"target":…,"version":…}`). */
  readonly baseSet?: string | null;
  /** The emitted TypeScript, a cache of the graph. */
  readonly tsCache?: string | null;
  /**
   * Why its meaning in sloppy mode differs from strict (#2348): set when it was lifted from source
   * that runs sloppy (CommonJS with no `"use strict"`) and does something whose meaning differs by
   * mode. Every emit is strict, so the emit refuses it with this reason. Once stored, never cleared.
   */
  readonly sloppy?: string | null;
  /**
   * The id of the module record it names as providing the names it reads free (#2306): a root's or
   * a callee's own graph, which is not its module's statement. Set when a receiver accepted it on
   * that claim, or a sender named it; served with the implementation.
   */
  readonly module?: string | null;
  /**
   * The graph's retrieval signature (#1280), the text its search vector is embedded from. When
   * given, the store embeds it and the graph becomes findable by findDucGraphsBySignature.
   */
  readonly signature?: string | null;
  readonly createdAt?: number;
}

/**
 * A root as the catalog serves it (#1657, #1658): a RootNameRow with its closure read from the
 * record. One authority for `GET /v1/roots` and for a local reader of the catalog.
 */
export interface RootCatalogEntry {
  readonly pkg: string;
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly exported: boolean;
  readonly graphRoot: string | null;
  readonly closureSize: number;
  readonly closureChars: number;
  readonly version: number;
  readonly rendered: string;
  /** The closure, as `file#name` keys of the same package. */
  readonly closure: readonly string[];
  readonly source: string;
}

/** A catalog row as it is served: its closure read from the record (an unreadable one is empty). */
export function rootCatalogEntry(r: RootNameRow): RootCatalogEntry {
  let closure: string[] = [];
  try {
    closure = (JSON.parse(r.record) as { closureKeys?: string[] }).closureKeys ?? [];
  } catch {
    closure = [];
  }
  return {
    pkg: r.pkg,
    id: r.id,
    name: r.name,
    file: r.file,
    exported: r.exported,
    graphRoot: r.graphRoot,
    closureSize: r.closureSize,
    closureChars: r.closureChars,
    version: r.version,
    rendered: r.rendered,
    closure,
    source: r.source,
  };
}

/** A module record (#1290): a module's statements in order, what it requires, and its evidence. */
/**
 * One package's behavior fingerprints, as yakcc_check_duplicates reads them (#1658). `entries`
 * and `files` are JSON in the behavior index's format (DEC-MCP-BEHAVIOR-001), with source files
 * keyed under the package name so fragments from several packages merge without collisions.
 */
export interface BehaviorFragment {
  readonly pkg: string;
  readonly version: number;
  /** JSON: BehaviorEntry[]. */
  readonly entries: string;
  /** JSON: Record<sourceFile, StoredFile>. */
  readonly files: string;
  readonly createdAt?: number;
}

/**
 * Where one shaved source file came from (#1570, DEC-REGISTRY-SOURCE-IDENTITY-001). Metadata only.
 */
export interface ShavedSourceRow {
  readonly pkg: string;
  /** Relative to the package root. */
  readonly file: string;
  /** The package's version (package.json), when it has one. */
  readonly version: string | null;
  /** The commit of the git checkout holding the package, when it is in one. */
  readonly commit: string | null;
  /** SHA-256 (hex) of the file's bytes as shaved. */
  readonly sha256: string;
  readonly shavedAt: number;
  /** The directory the package was shaved from. */
  readonly rootPath: string;
  /**
   * The licence its package.json declares, as an SPDX expression (#2130 ask 3, schema 34); null
   * when it declares none or the row predates schema 34.
   */
  readonly licence?: string | null;
}

/**
 * What a copy of a shaved package's code must carry (#2960 row 6, schema 39): its licence file's
 * name and text, the copyright lines its LICENSE/NOTICE files state (none when they state none:
 * nothing is made up) and the author its package.json names, kept apart. One per package.
 * Metadata, outside every identity.
 */
export interface PackageNoticeRow {
  /** The licence file's name at the package root (LICENSE, LICENCE, COPYING), or null. */
  readonly file: string | null;
  /** That file's text, bounded; null when the package has no licence file. */
  readonly text: string | null;
  /** The copyright lines its licence and NOTICE files state, in the order found. */
  readonly copyright: readonly string[];
  /** The author its package.json names, or null. Never turned into a copyright line. */
  readonly author: string | null;
}

/** A graph root that a re-shave replaced (#1570). */
export interface SupersededRoot {
  readonly oldRoot: string;
  readonly newRoot: string;
  readonly pkg: string;
  readonly id: string;
  readonly at?: number;
}

/**
 * One definition of a shaved package in the root catalog (#1657, #1309, DEC-SHAVE-ROOT-NAMES-001).
 */
export interface RootNameRow {
  readonly pkg: string;
  /** `file#name`, the file relative to the package root. */
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly exported: boolean;
  /** The graph root of the atom covering the definition, when one was stored. */
  readonly graphRoot: string | null;
  readonly closureSize: number;
  readonly closureChars: number;
  /** The naming rules' version. */
  readonly version: number;
  /** The structured name record, as JSON. */
  readonly record: string;
  /** The rendered name: what search indexes. */
  readonly rendered: string;
  /** The definition's source text. */
  readonly source: string;
  readonly createdAt?: number;
}

/**
 * What running two blocks on the same inputs observed (#1342, DEC-REGISTRY-EQUIVALENCE-001):
 * `equivalent` when they agreed on every input run, `near` when they disagreed on some (each a
 * counterexample: the input and what each side gave). The pair is unordered.
 */
/** How much to believe a finding (docs/FINDINGS.md): derived from what was checked. */
export type FindingStatus = "claimed" | "reproduced" | "proved" | "refuted" | "resolved";

/**
 * A stored finding (#1693): its id (the hash of what is checked), the record as JSON, the status
 * its check gave and what gave it, and the implementations it is about (`subject`) or was checked
 * with (`probe`).
 */
export interface FindingRow {
  readonly id: string;
  readonly record: string;
  readonly status: FindingStatus;
  readonly checkedBy?: string;
  readonly subjects: readonly {
    readonly specHash: string;
    readonly graphRoot: string;
    readonly role: "subject" | "probe";
  }[];
  readonly createdAt?: number;
}

export interface EquivalenceLink {
  readonly a: string;
  readonly b: string;
  readonly verdict: "equivalent" | "near";
  /** Inputs on which the two agreed, of those run. */
  readonly agreed: number;
  readonly ran: number;
  /** The inputs run, as JSON values. */
  readonly inputs: readonly unknown[];
  readonly counterexamples: readonly {
    readonly input: unknown;
    readonly a: unknown;
    readonly b: unknown;
  }[];
  /** Who ran them (a tool and version, e.g. `yakcc_check_duplicates@1`). */
  readonly observedBy: string;
  /**
   * How long each side took on the same inputs, when they were timed: total milliseconds over
   * `inputs` inputs, `aMs` for `a` and `bMs` for `b`. What search ranks equivalents by.
   */
  readonly timing?: { readonly inputs: number; readonly aMs: number; readonly bMs: number };
  readonly createdAt?: number;
}

/**
 * Why an atom was written instead of an existing one (#2793 P5, DEC-REGISTRY-WRITTEN-INSTEAD-OF-001):
 * a link from the atom written (`newRoot`) to the atom it was written instead of (`declinedRoot`).
 * Outside every identity.
 */
export interface WrittenInsteadOf {
  readonly newRoot: string;
  readonly declinedRoot: string;
  /** The reason code given (`behaviour-differs`, `too-large`, `wrong-shape`, …). */
  readonly reason: string;
  /**
   * `verified`: for a reason about behaviour, both were run on `example` and returned different
   * things (`newOut`, `declinedOut`); for `too-large` and `wrong-shape`, `detail` records the sizes
   * or the two signatures. `unverified`: the reason as given, not borne out by a run.
   */
  readonly status: "verified" | "unverified";
  /** The arguments on which the two differ, as JSON values (tagged forms as the codec writes them). */
  readonly example?: readonly unknown[];
  readonly newOut?: unknown;
  readonly declinedOut?: unknown;
  readonly detail?: Readonly<Record<string, unknown>>;
  /** Who checked it (a tool and version). */
  readonly observedBy: string;
  readonly createdAt?: number;
}

export interface DucModuleRow {
  /** BLAKE3 of the record's canonical JSON. */
  readonly moduleRoot: string;
  /** The record, as canonical JSON. */
  readonly record: string;
  readonly createdAt?: number;
}

/** A stored graph found by its retrieval signature (#1280). */
export interface DucSignatureMatch {
  readonly graphIdentity: string;
  /** The cosine distance between the query's signature vector and the graph's. */
  readonly distance: number;
  /** The contracts this graph implements. */
  readonly specHashes: readonly string[];
  /** Its implementations, by contract and root. */
  readonly implementations: readonly { readonly specHash: string; readonly graphRoot: string }[];
}

/** A candidate found by the lexical channel alone: no embedding, so no model to load (#1654). */
export interface LexicalCandidate {
  readonly blockMerkleRoot: BlockMerkleRoot;
  readonly specHash: SpecHash;
  /** The contract's name. */
  readonly name: string;
  /** The contract's behavior, when it states one. */
  readonly behavior?: string;
  /** The receiver's best trust level of the block's implementations, when it has one (#1570). */
  readonly trust?: DucTrustLevel;
}

export interface Registry {
  /**
   * Store a block triplet in the registry.
   *
   * Idempotent: storing the same block (same blockMerkleRoot) twice is a no-op.
   * The spec embedding (keyed on spec_hash) is written once per unique spec —
   * subsequent blocks with the same spec_hash share the embedding row.
   *
   * Throws if `row.blockMerkleRoot` does not match the computed
   * `blockMerkleRoot(triplet)` — callers must pre-compute and supply the root.
   * (The column must be stored, not re-derived at read time — Evaluation
   * Contract forbidden shortcuts.)
   */
  storeBlock(row: BlockTripletRow): Promise<void>;

  /**
   * Return all BlockMerkleRoots satisfying the given spec hash, ordered by
   * selection criteria (strictness partial order → non-functional quality →
   * passing test history → lexicographic merkle root).
   *
   * Returns an empty array when no blocks are registered for that spec_hash.
   */
  selectBlocks(specHash: SpecHash): Promise<BlockMerkleRoot[]>;

  /**
   * Retrieve the full block triplet row for a given BlockMerkleRoot.
   *
   * Returns null when no block with the given merkle root is registered.
   */
  getBlock(merkleRoot: BlockMerkleRoot): Promise<BlockTripletRow | null>;

  /**
   * Return all BlockMerkleRoots whose impl source has the given canonical AST
   * hash, ordered by insertion order then lexicographic merkle root
   * (`ORDER BY created_at ASC, block_merkle_root ASC`).
   *
   * This is a structural-equivalence query, not a candidate-ranking query.
   * It returns every block that was compiled from a semantically identical
   * impl, regardless of which spec it satisfies. Because canonical-ast-hash
   * lookup crosses spec boundaries, the strictness partial order and
   * test-history ranking used by `selectBlocks` do not apply here — those
   * criteria are only meaningful within a single spec. Results are sorted by
   * insertion order then merkle root for stable, deterministic iteration;
   * callers seeking a ranked candidate for a specific spec should use
   * `selectBlocks` instead.
   *
   * Returns an empty array when no blocks match.
   */
  findByCanonicalAstHash(hash: CanonicalAstHash): Promise<readonly BlockMerkleRoot[]>;

  /**
   * Retrieve provenance metadata for a block by its BlockMerkleRoot.
   *
   * Returns a Provenance record with empty arrays if no evidence has been
   * recorded yet — absence of evidence is not evidence of absence.
   */
  getProvenance(merkleRoot: BlockMerkleRoot): Promise<Provenance>;

  /**
   * Record that a suite ran against a stored block (#1838): `test_history`, which `selectBlocks`
   * counts and `assemble`'s manifest reads as `verificationStatus`. At most one row per block and
   * suite: a second record of the same suite and outcome is a no-op, so storing a block again does
   * not inflate its count. Throws if the block is not stored.
   *
   * Optional, as the other writers a read-only or test registry may not have.
   */
  recordTestRun?(merkleRoot: BlockMerkleRoot, run: TestRun): Promise<void>;

  /**
   * Keep an L2 verdict for a stored block (#1421): what the SMT verifier decided of its contract's
   * conditions, with the record a verifier can re-check. Once per block and record hash; throws
   * if the block is not stored. Optional, as `recordTestRun`.
   */
  recordL2Verdict?(merkleRoot: BlockMerkleRoot, verdict: L2VerdictRow): Promise<void>;

  /** The L2 verdicts kept for a block, oldest first; empty when none. */
  getL2Verdicts?(merkleRoot: BlockMerkleRoot): Promise<readonly L2VerdictRow[]>;

  /**
   * The blocks with an L2 verdict kept at or after `since` (milliseconds since the epoch; all when
   * absent) in which some obligation is `disproven`, each with its implementation (#1693: findings
   * filed from verify-l2). By block root.
   */
  listL2Disproven?(since?: number): Promise<readonly L2Disproven[]>;

  /**
   * Keep an L2 verdict for a named root and a contract it implements (DEC-FINDINGS-PHASE2-001 §1):
   * verify-l2 on the root's linked graph, the roots it links assumed by their contracts. Once per
   * root, contract and record hash; throws if the pair is not stored. Optional, as `recordL2Verdict`.
   */
  recordL2RootVerdict?(graphRoot: string, specHash: string, verdict: L2VerdictRow): Promise<void>;

  /** The L2 verdicts kept for a root and contract, oldest first; empty when none. */
  getL2RootVerdicts?(graphRoot: string, specHash: string): Promise<readonly L2VerdictRow[]>;

  /** The roots with an L2 root verdict kept at or after `since` in which some obligation is disproven. */
  listL2RootDisproven?(since?: number): Promise<readonly L2RootDisproven[]>;

  /**
   * Store an improvement record (#1694, DEC-IMPROVEMENTS-001). Its id must be `improvementId` of
   * its content; storing the same record again is a no-op. Never deleted.
   */
  storeImprovement?(record: ImprovementRecord): Promise<void>;

  /** The improvements registered for a root (`improves`), oldest first. */
  listImprovementsOf?(root: string): Promise<readonly ImprovementRecord[]>;

  /**
   * Store a specialization record (#2022, DEC-SPECIALIZE-001): `root` was derived from `fromRoot`
   * with `bindings`. Storing the same root again is a no-op. Never deleted.
   */
  storeSpecialization?(record: SpecializationRecord): Promise<void>;

  /** The record a specialized root was derived by, or null when it was not derived. */
  getSpecialization?(root: string): Promise<SpecializationRecord | null>;

  /** The specializations derived from a root, oldest first. */
  listSpecializationsOf?(fromRoot: string): Promise<readonly SpecializationRecord[]>;

  // @decision DEC-V3-IMPL-QUERY-005
  // title: findCandidatesByQuery coexistence with findCandidatesByIntent
  // status: accepted
  // rationale: D2 ADR §Q3 mandates that findCandidatesByIntent remains on the
  //   Registry interface unchanged. The new findCandidatesByQuery is added
  //   alongside it (not as a replacement). A QueryIntentCard with only behavior
  //   set is semantically equivalent to findCandidatesByIntent for a behavior-only
  //   query. The implementation WI owns the runtime decision (deprecate/alias/wrap);
  //   D2 constrains: no breaking changes without a documented migration path.
  //   findCandidatesByIntent callers are NOT broken.
  /**
   * Find candidates using a multi-dimensional QueryIntentCard (D2/D3 ADRs).
   *
   * Runs the D3 5-stage pipeline:
   *   Stage 1 — KNN retrieval (K' = max(topK*5, 50))
   *   Stage 2 — Structural filter (structuralMatch on signature)
   *   Stage 3 — Strictness filter (level/purity/threadSafety)
   *   Stage 4 — Reserved no-op (DEC-VERIFY-010 trigger; v3.1 boundary)
   *   Stage 5 — Ranking (combinedScore desc, ε=0.02 tiebreaker, minScore, topK)
   *
   * When 0 candidates survive Stages 2–4, returns near-misses from Stage 1
   * candidates annotated with failedAtLayer/failureReason (D3 §Q6).
   *
   * Cross-provider rejection: throws Error with reason='cross_provider_rejected'
   * when options.queryEmbeddings.modelId !== registry's embedding model ID
   * (D2 cross-provider invariant, checked before any KNN call).
   *
   * @param query   - The LLM-provided QueryIntentCard.
   * @param options - Optional: queryEmbeddings model ID for cross-provider check.
   */
  findCandidatesByQuery(
    query: import("@yakcc/contracts").QueryIntentCard,
    options?: FindCandidatesByQueryOptions,
  ): Promise<FindCandidatesByQueryResult>;

  // @decision DEC-VECTOR-RETRIEVAL-001
  // title: Public vector-search surface on the Registry interface
  // status: accepted
  // rationale: WI-025 adds findCandidatesByIntent() as the first semantic
  //   (embedding-based) retrieval method. Prior retrieval was structural-only
  //   (selectBlocks by specHash). This new path derives a query text from an
  //   IntentCard, runs a sqlite-vec KNN query against contract_embeddings, and
  //   optionally reranks by combined cosine+structural score. The method lives
  //   on the Registry interface (not a standalone function) so it shares the
  //   same DB connection, embedding provider, and lifecycle as the rest of the
  //   registry. WI-026 (Claude Code hook interception) is the primary consumer.
  /**
   * Find candidate blocks semantically close to an intent card.
   *
   * Derives query text from the card (behavior + "name: typeHint" for each
   * input and output), generates an embedding, and runs a KNN query against
   * the contract_embeddings vec0 table. Optionally reranks by combined
   * cosine + structural score.
   *
   * Returns an empty array when the registry has no blocks.
   * Results are ordered by ascending cosineDistance by default.
   * When rerank: "structural" is requested, results are reordered by
   * (1 - cosineDistance) + structuralScore descending.
   *
   * @param intentCard - The caller's intent card (e.g. from staticExtract).
   * @param options    - Optional: k (default 10), rerank ("none" | "structural").
   */
  /**
   * Contracts ranked by BM25 against `queryText`, best first, with one block each: the lexical
   * channel of findCandidatesByIntent without its embedding, for a caller with a few hundred
   * milliseconds (the IDE hook, #1654). Optional: a registry without it has no lexical channel.
   */
  findCandidatesLexical?(queryText: string, limit: number): Promise<readonly LexicalCandidate[]>;

  findCandidatesByIntent(
    intentCard: IntentQuery,
    options?: FindCandidatesOptions,
  ): Promise<readonly CandidateMatch[]>;

  /**
   * Return all distinct spec hashes present in the registry, sorted ascending
   * by spec_hash value.
   *
   * This is the server-side primitive for GET /v1/specs in the federation
   * serve path (FEDERATION_PROTOCOL.md §3, DEC-TRANSPORT-LIST-METHODS-020).
   *
   * Implemented as a single `SELECT DISTINCT spec_hash FROM blocks ORDER BY
   * spec_hash` query — O(n blocks) read, no mutations.
   *
   * Returns an empty array for an empty registry.
   *
   * @decision DEC-SERVE-SPECS-ENUMERATION-020 (closure note):
   * WI-026 adds this method to replace the optional `enumerateSpecs` callback
   * that serveRegistry previously accepted in ServeOptions. The callback was a
   * workaround because Registry had no enumerate-distinct-specs primitive.
   * Post-WI-026, serveRegistry consumes `registry.enumerateSpecs()` directly
   * and the ServeOptions.enumerateSpecs field is removed.
   *
   * No ownership-shaped fields — DEC-NO-OWNERSHIP-011. The query touches
   * `spec_hash` only; no JOIN against any owner-shaped column.
   */
  enumerateSpecs(): Promise<readonly SpecHash[]>;

  /**
   * Return one page of the block catalog, sorted ascending by `block_merkle_root`.
   *
   * This is the server-side primitive for GET /v1/blocks in the federation
   * serve path (FEDERATION_PROTOCOL.md §3, WI-792 Slice F).
   *
   * @param after - Exclusive lower-bound cursor (`block_merkle_root > ?`).
   *   Pass `null` to start from the beginning of the catalog.
   *   DEC-792-AFTER-SEMANTICS: strict greater-than semantics; the cursor value
   *   itself is NOT included in the returned page.
   * @param limit - Maximum number of roots to return ([1, 1000]).
   *   DEC-792-LIMITS: values outside [1, 1000] are rejected with an error.
   *   The HTTP handler also validates before calling this method, but the
   *   Registry layer enforces the constraint independently.
   * @returns A `CatalogPage`-equivalent shape:
   *   - `blocks`: up to `limit` BlockMerkleRoots, lex-sorted ascending.
   *   - `nextCursor`: the last root in `blocks` if more rows exist beyond this
   *     page; `null` if this is the final page or the registry is empty.
   *
   * NOTE: The return type is structurally equivalent to
   * `@yakcc/federation`'s `CatalogPage` but is declared inline here to avoid
   * a registry → federation import cycle. (DEC-792-RETURN-TYPE-INLINE)
   *
   * @decision DEC-792-METHOD-NAME
   * title: Registry method is `listCatalogPage(after, limit)`
   * status: accepted (WI-792)
   * rationale: `listBlocks` collides with Transport.listBlocks (different
   *   semantics: per-spec, not catalog-wide). `listCatalogPage` names the
   *   return type explicitly and has zero collision risk.
   *
   * @decision DEC-792-CURSOR-LOOKAHEAD
   * title: Fetch limit+1 rows; derive nextCursor from existence of (limit+1)th
   * status: accepted (WI-792)
   * rationale: Avoids phantom-page round-trip when catalog size is exact multiple
   *   of limit. Implementation fetches LIMIT (limit+1) rows. If rows.length >
   *   limit, set nextCursor = rows[limit-1], trim to limit. Else nextCursor = null.
   *
   * @decision DEC-NO-OWNERSHIP-011
   * No ownership columns — query touches block_merkle_root only.
   *
   * @decision DEC-V1-WAVE-1-SCOPE-001
   * Read-only. No mutations via this method.
   */
  listCatalogPage(
    after: BlockMerkleRoot | null,
    limit: number,
  ): Promise<{
    readonly blocks: readonly BlockMerkleRoot[];
    readonly nextCursor: BlockMerkleRoot | null;
  }>;

  /**
   * Export a deterministic manifest of every stored block, sorted ascending by
   * `blockMerkleRoot` string value. The sort order is the load-bearing
   * determinism contract: two calls on the same DB state — on any machine at
   * any time — must produce byte-identical JSON when the result is serialized.
   *
   * Excludes `createdAt` and ROWID — both are non-deterministic across
   * environments and irrelevant to content identity (DEC-V2-BOOTSTRAP-MANIFEST-001).
   *
   * `implSourceHash` is BLAKE3-256(hex) of the UTF-8 bytes of the block's
   * `impl_source` column; `manifestJsonHash` is BLAKE3-256(hex) of the UTF-8
   * bytes of its `proof_manifest_json` column.
   *
   * Primary consumer: `yakcc bootstrap --verify` (WI-V2-BOOTSTRAP-03), which
   * re-derives this manifest and compares it byte-for-byte against the committed
   * `bootstrap/expected-roots.json` artifact.
   *
   * Returns an empty array for an empty registry.
   */
  exportManifest(): Promise<readonly BootstrapManifestEntry[]>;

  /**
   * Return all foreign-dependency refs for a given parent block, ordered by
   * `declaration_index ASC`. Returns an empty array when the block has no
   * recorded foreign refs (e.g. all pre-v6 local blocks).
   *
   * This is the L2 schema primitive for the provenance manifest's foreign-dep
   * tree. Population of rows (inserting block_foreign_refs during shave) is
   * deferred to L4 (CLI policy layer); this reader exists so the schema is
   * exercised and proven correct in L2 tests before the writer lands.
   *
   * @decision DEC-V2-FOREIGN-BLOCK-SCHEMA-001 (sub-A) — getForeignRefs is the
   *   single reader authority for block_foreign_refs. No other path reads this
   *   table directly; callers go through this method.
   *
   * @param merkleRoot - The parent block's BlockMerkleRoot.
   */
  getForeignRefs(merkleRoot: BlockMerkleRoot): Promise<readonly ForeignRefRow[]>;

  // ---------------------------------------------------------------------------
  // P2: workspace_plumbing accessors
  // (DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001 / WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P2)
  // ---------------------------------------------------------------------------

  /**
   * Insert a plumbing-file row into `workspace_plumbing`.
   *
   * Idempotent via PRIMARY KEY (workspace_path) + INSERT OR IGNORE.
   * First-observed-wins matches the storeBlock pattern — a second call with
   * the same workspacePath is a silent no-op.
   *
   * Throws if:
   *   - `entry.contentHash` does not equal BLAKE3-256(contentBytes) — content
   *     integrity must be verified by the caller before insertion.
   *   - `entry.workspacePath` is an absolute path (starts with '/') or
   *     contains '..' — workspace-relative paths only.
   *
   * @decision DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001
   */
  storeWorkspacePlumbing(entry: WorkspacePlumbingEntry): Promise<void>;

  /**
   * Enumerate every plumbing-file row, sorted ascending by workspace_path.
   *
   * Deterministic — two calls on the same DB state produce identical results
   * (same load-bearing invariant as exportManifest()). Returns an empty array
   * for an empty workspace_plumbing table.
   *
   * @decision DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001
   */
  listWorkspacePlumbing(): Promise<readonly WorkspacePlumbingEntry[]>;

  // ---------------------------------------------------------------------------
  // #333: source_file_glue accessors
  // (DEC-V2-GLUE-CAPTURE-AUTHORITY-001 / WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE)
  // ---------------------------------------------------------------------------

  /**
   * Insert or replace a glue row for `(sourcePkg, sourceFile)`.
   *
   * Idempotent via PRIMARY KEY (source_pkg, source_file) + INSERT OR REPLACE.
   * Re-bootstrap overwrites a prior glue row with refreshed content — this is
   * intentional (unlike storeBlock which is INSERT OR IGNORE). Glue is derived
   * at bootstrap time from the live shave output; a re-run may produce a
   * different glue blob if atoms change. INSERT OR REPLACE ensures the registry
   * reflects the most recent bootstrap run.
   *
   * Throws if:
   *   - `entry.contentHash` does not equal BLAKE3-256(contentBlob)
   *   - `entry.sourcePkg` or `entry.sourceFile` is empty
   *   - `entry.sourceFile` is an absolute path or contains '..'
   *
   * @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
   */
  storeSourceFileGlue(entry: SourceFileGlueEntry): Promise<void>;

  /**
   * Retrieve the glue row for `(sourcePkg, sourceFile)`.
   *
   * Returns null when no glue row exists for the given key — the consumer
   * must treat null as "glue not captured" and emit a `null-glue` gap row
   * rather than assuming the file has no glue.
   *
   * @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
   */
  getSourceFileGlue(sourcePkg: string, sourceFile: string): Promise<SourceFileGlueEntry | null>;

  /**
   * Enumerate every glue row, sorted ascending by (source_pkg, source_file).
   *
   * Deterministic — two calls on the same DB state produce identical results.
   * Returns an empty array when the source_file_glue table is empty.
   *
   * @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
   */
  listSourceFileGlue(): Promise<readonly SourceFileGlueEntry[]>;

  /**
   * Return the source-offset and implSource length for every block stored with
   * the given `sourceFile`, sorted ascending by `sourceOffset`.
   *
   * As of schema v9 (#355), this queries `block_occurrences` (current-truth
   * per-file positions) instead of `blocks.source_offset` (stale first-observed
   * position). The function signature and return type are unchanged — callers
   * in `captureSourceFileGlue` and `compile-self.ts` are transparent to this
   * migration.
   *
   * @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
   * @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
   */
  getAtomRangesBySourceFile(
    sourceFile: string,
  ): Promise<readonly { readonly sourceOffset: number; readonly implSourceLength: number }[]>;

  /**
   * Return all occurrence rows for `sourceFile` sorted ascending by
   * `sourceOffset`. Queries `block_occurrences` (current-truth), not
   * `blocks.source_offset` (stale first-observed-wins value).
   *
   * Returns an empty array when no occurrences are stored for that file —
   * i.e., the file has not been processed by a v9+ bootstrap pass yet.
   *
   * Primary consumer: compile-self and compile-pipeline reconstruction
   * pipelines, which need current-truth offsets to place atoms correctly in
   * the reconstructed source file.
   *
   * @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
   * @decision DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001
   */
  listOccurrencesBySourceFile(sourceFile: string): Promise<readonly BlockOccurrenceEntry[]>;

  /**
   * Return all occurrence rows for the given `blockMerkleRoot`, sorted
   * ascending by `(source_pkg, source_file, source_offset)`.
   *
   * Returns an empty array when no occurrences are stored for that block.
   *
   * Primary consumer: diagnostic tooling and the planner's stale-offset
   * introspection tests.
   *
   * @decision DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001
   */
  listOccurrencesByMerkleRoot(blockMerkleRoot: string): Promise<readonly BlockOccurrenceEntry[]>;

  /**
   * Atomically replace all occurrence rows for `(sourcePkg, sourceFile)` in
   * the `block_occurrences` table.
   *
   * Runs inside a single SQLite transaction:
   *   BEGIN;
   *   DELETE FROM block_occurrences WHERE source_pkg=? AND source_file=?;
   *   for each occurrence: INSERT INTO block_occurrences(...);
   *   COMMIT;
   * On failure: ROLLBACK keeps the previous occurrences intact.
   *
   * Bootstrap pipeline contract:
   *   1. Call `storeBlock()` for every novel atom first (FK enforced).
   *   2. Call `replaceSourceFileOccurrences()` once per file after Pass A.
   *
   * Passing an empty `occurrences` array deletes all prior rows for the file
   * without inserting new ones (valid for files that yielded zero atoms).
   *
   * Throws if `sourcePkg` or `sourceFile` is empty.
   *
   * @decision DEC-V2-OCCURRENCE-DELETE-INSERT-001
   * @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
   */
  replaceSourceFileOccurrences(
    sourcePkg: string,
    sourceFile: string,
    occurrences: readonly {
      readonly sourcePkg: string;
      readonly sourceFile: string;
      readonly sourceOffset: number;
      readonly length: number;
      readonly blockMerkleRoot: string;
    }[],
  ): Promise<void>;

  // ---------------------------------------------------------------------------
  // #363: source_file_state accessors — per-file content-hash cache
  // (DEC-V2-SHAVE-CACHE-STORAGE-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V10-001)
  // ---------------------------------------------------------------------------

  /**
   * Write (or overwrite) the BLAKE3-256 hex content hash for a source file in
   * the `source_file_state` table (schema v10, issue #363).
   *
   * Called by `yakcc bootstrap` after a successful cache-miss shave, so the
   * next bootstrap run can short-circuit re-shaving this file if its bytes are
   * unchanged.
   *
   * Uses INSERT OR REPLACE semantics: a second call for the same
   * `(sourcePkg, sourceFile)` overwrites the stored hash and updates
   * `last_shave_time`. This is intentional — the most-recent shave wins.
   *
   * Throws if:
   *   - `sourcePkg` or `sourceFile` is empty.
   *   - `sourceFile` is an absolute path (starts with '/') or contains '..'.
   *   - `contentHash` is empty.
   *
   * @decision DEC-V2-SHAVE-CACHE-STORAGE-001
   */
  storeSourceFileContentHash(
    sourcePkg: string,
    sourceFile: string,
    contentHash: string,
  ): Promise<void>;

  /**
   * Retrieve the stored BLAKE3-256 hex content hash for a source file from the
   * `source_file_state` table (schema v10, issue #363).
   *
   * Returns `null` when no row exists for `(sourcePkg, sourceFile)` — meaning
   * the file has never been successfully shaved with cache support, so the next
   * bootstrap pass must perform a full shave (cache miss).
   *
   * Returns the stored hex string when a row exists — the bootstrap caller
   * compares it against the current file's BLAKE3 hash to decide cache hit vs miss.
   *
   * @decision DEC-V2-SHAVE-CACHE-STORAGE-001
   */
  getSourceFileContentHash(sourcePkg: string, sourceFile: string): Promise<string | null>;

  /** Release all resources held by this registry instance. */
  /**
   * Store an implementation's graph (#1291). Idempotent on the pair (specHash, graphRoot): the
   * structure of an identity and the links of a root are stored once; what is attached to the pair
   * (annotations, trust level, evidence, the TypeScript cache) is kept unless a store gives it anew.
   */
  storeDucImplementation(row: DucImplementationRow): Promise<void>;

  /** The implementation with this pair, or null. */
  getDucImplementation(specHash: string, graphRoot: string): Promise<DucImplementationRow | null>;

  /**
   * Every stored retrieval signature and its vector (#1280), as embedded by this registry's
   * provider. A seed copying the registry reuses them when its provider is the same model.
   */
  exportDucSignatureVectors(): Promise<
    readonly { readonly signature: string; readonly vector: Float32Array }[]
  >;

  /** The implementations with this graph root, under any contract (oldest first). */
  findDucImplementationsByRoot(graphRoot: string): Promise<readonly DucImplementationRow[]>;

  /** The graph roots that implement a contract, oldest first. */
  listDucImplementations(specHash: string): Promise<readonly string[]>;

  /** The contracts that have DUC implementations, sorted. */
  enumerateDucSpecs(): Promise<readonly string[]>;

  /**
   * A contract's canonical bytes: stored with a DUC implementation, or else a block's. Null when
   * the registry has neither.
   */
  getDucContract(specHash: string): Promise<Uint8Array | null>;

  /** Store a module record (#1290). Idempotent on its root. */
  storeDucModule(row: DucModuleRow): Promise<void>;

  /** The module record with this root, or null. */
  getDucModule(moduleRoot: string): Promise<DucModuleRow | null>;

  /**
   * Store a root's declared types beside its contract (DEC-CONTRACT-DECLARATIONS-001): checked
   * against the stored contract first. Returns the reason it was refused (no contract, or the
   * check's first failing reason), or undefined once stored. A record already stored is kept.
   */
  storeDucDeclarations(specHash: string, record: DeclarationsRecord): Promise<string | undefined>;

  /** The declarations record stored for this contract, or null. */
  getDucDeclarations(specHash: string): Promise<DeclarationsRecord | null>;

  /** Every stored declarations record, by spec hash. */
  listDucDeclarations(): Promise<
    readonly { readonly specHash: string; readonly record: DeclarationsRecord }[]
  >;

  /** Every stored module record, by root. */
  listDucModules(): Promise<readonly DucModuleRow[]>;

  /**
   * Record what running two blocks on the same inputs observed (#1342,
   * DEC-REGISTRY-EQUIVALENCE-001). The pair is unordered; a second observation of it replaces the
   * first.
   */
  storeEquivalence?(link: EquivalenceLink): Promise<void>;

  /** Every observation that involves a block, as seen from it (`a` is the block). */
  listEquivalents?(blockRoot: string): Promise<readonly EquivalenceLink[]>;

  /**
   * Record why an atom was written instead of another (#2793 P5). A second link between the same
   * two, in the same direction, replaces the first.
   */
  storeWrittenInsteadOf?(link: WrittenInsteadOf): Promise<void>;

  /** Every such link a block is either side of. */
  listWrittenInsteadOf?(blockRoot: string): Promise<readonly WrittenInsteadOf[]>;

  /**
   * Store a finding (#1693). Findings are added, never changed: a second store of an id keeps the
   * first.
   */
  storeFinding?(row: FindingRow): Promise<void>;

  /** A stored finding by its id, or by a prefix of it that names one; null if none or several. */
  getFinding?(idOrPrefix: string): Promise<FindingRow | null>;

  /** Every stored finding whose subject is one of these graph roots. */
  findingsAbout?(graphRoots: readonly string[]): Promise<readonly FindingRow[]>;

  /** The implementations stored findings have as their subject (#2882): few, so read whole. */
  findingSubjects?(): Promise<readonly { readonly specHash: string; readonly graphRoot: string }[]>;

  /**
   * The findings whose subject is a contract among these spec hashes (#1693,
   * DEC-FINDINGS-PHASE2-001): found in any implementation of it, not only those its evidence ran.
   */
  findingsAboutContracts?(specHashes: readonly string[]): Promise<readonly FindingRow[]>;

  /**
   * Replace a package's root catalog (#1657): its rows are deleted and these stored, in one
   * transaction. Metadata only; no root or identity depends on it.
   */
  replaceRootNames(pkg: string, rows: readonly RootNameRow[]): Promise<void>;

  /** The root catalog: one package's rows, or every package's; exported first, largest first. */
  listRootNames(pkg?: string): Promise<readonly RootNameRow[]>;

  /**
   * The packages the root catalog holds, by name (#2306): what `GET /v1/roots/packages` serves, so a
   * mirror reads the catalog a package at a time. Optional: a registry without it is read whole.
   */
  listRootPackages?(): Promise<readonly string[]>;

  /**
   * Replace a package's behavior fingerprints (#1658): the fragment, or none to delete it.
   * Optional: registries that do not store behavior leave it out.
   */
  replaceBehavior?(pkg: string, fragment: BehaviorFragment | null): Promise<void>;

  /** Every package's behavior fragment, by package name; or one package's (#1885). */
  listBehavior?(pkg?: string): Promise<readonly BehaviorFragment[]>;

  /**
   * Replace a package's source identity rows (#1570): one per shaved source file. Optional.
   */
  replaceSources?(pkg: string, rows: readonly ShavedSourceRow[]): Promise<void>;

  /** Source identity rows: one package's, or every package's. */
  listSources?(pkg?: string): Promise<readonly ShavedSourceRow[]>;

  /** Replace a package's notice (#2960 row 6, schema 39): one row per package. Optional. */
  replaceNotice?(pkg: string, notice: PackageNoticeRow): Promise<void>;

  /** A package's notice, or null when none was recorded at its shave. */
  getNotice?(pkg: string): Promise<PackageNoticeRow | null>;

  /** Every package's notice, by package name (for a seed's copy). */
  listNotices?(): Promise<ReadonlyMap<string, PackageNoticeRow>>;

  /** Record that a re-shave replaced old graph roots with new ones (#1570). */
  recordSuperseded?(rows: readonly SupersededRoot[]): Promise<void>;

  /** The successor recorded for each given root that has one, following chains to the newest. */
  successorsOf?(roots: readonly string[]): Promise<ReadonlyMap<string, string>>;

  /** The receiver's trust level of each given graph root that has one (#1570). */
  trustLevelsOf?(roots: readonly string[]): Promise<ReadonlyMap<string, DucTrustLevel>>;

  /**
   * The k stored graphs whose retrieval signatures are nearest the given one, nearest first (#1280).
   * The vectors are an index for candidates only: selection among them is a structural check.
   */
  findDucGraphsBySignature(signature: string, k: number): Promise<readonly DucSignatureMatch[]>;

  close(): Promise<void>;

  /**
   * Read the embedding model ID stored in registry_meta (if any).
   *
   * Returns the stored model ID string, or null if none has been written yet
   * (e.g. a fresh registry opened for the first time before any blocks were stored).
   *
   * Used by `rebuildRegistry` to detect cross-dimension migrations.
   *
   * @decision DEC-EMBED-REGISTRY-META-001 (WI-778-BYO-EMBEDDING / issue #778)
   */
  getStoredEmbeddingModelId(): Promise<string | null>;

  /**
   * Read the embedding dimension stored in registry_meta (if any).
   *
   * Returns the stored dimension, or null if none has been written yet.
   *
   * @decision DEC-EMBED-REGISTRY-META-001 (WI-778-BYO-EMBEDDING / issue #778)
   */
  getStoredEmbeddingDimension(): Promise<number | null>;

  /**
   * Recreate the `contract_embeddings` vec0 virtual table with a new dimension.
   *
   * Drops the existing `contract_embeddings` table and recreates it with
   * `embedding FLOAT[newDimension]`. Called by `rebuildRegistry` when the new
   * provider's output dimension differs from the currently stored dimension.
   *
   * WARNING: This destroys all existing embedding vectors. Call only when
   * immediately followed by a full re-embedding pass (rebuildRegistry).
   *
   * @decision DEC-EMBED-REGISTRY-META-001 (WI-778-BYO-EMBEDDING / issue #778)
   */
  recreateEmbeddingsTable(newDimension: number): Promise<void>;

  /**
   * List up to `limit` block_merkle_roots not confirmed sent to the commons, oldest first.
   *
   * A block's `submitted_at` holds one of three states (DEC-CLI-NETWORK-MODES-001):
   * - `NULL`: never offered. It was seeded, mirrored, or stored while the project sent nothing.
   *   Nothing sends these later: code stored in `local` mode stays local if the mode changes.
   * - `0`: queued. A send was started in `global` mode and has not been confirmed.
   * - a time in milliseconds: the commons accepted it.
   *
   * `state` selects `"never-offered"` (the default) or `"queued"`, the ones a flush sends.
   *
   * @decision DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001 (issue #794)
   */
  listUnsubmittedBlocks(
    limit: number,
    state?: "never-offered" | "queued",
  ): Promise<readonly BlockMerkleRoot[]>;

  /**
   * Record a block's commons state in its `submitted_at` column: `0` when a send is started
   * (queued), the current milliseconds-epoch time when the commons accepted it.
   *
   * No-op (does not throw) if `block_merkle_root` is unknown — the contract
   * here is "best effort idempotent record"; the actual atom dedupe lives
   * on the server side (`BlockMerkleRoot`).
   *
   * @decision DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001 (issue #794)
   */
  markBlockSubmitted(blockMerkleRoot: BlockMerkleRoot, submittedAt: number): Promise<void>;

  /**
   * Graph implementations and module records not confirmed sent to the commons
   * (DEC-COMMONS-FEED-GRAPHS-001). Their `submitted_at` has a block's three states (NULL never
   * offered, 0 queued, a time accepted), -1: refused by the commons' checks, not sent again, and
   * -2 (`retry`): refused at closure only for the names its module record provides, offered once
   * more (#2306). A registry opened with `commonsSubmit` (a global project's) queues each new one
   * it stores.
   */
  listUnsubmittedDucImplementations?(
    limit: number,
    state?: "queued" | "never-offered" | "retry" | "refused",
  ): Promise<readonly { readonly specHash: string; readonly graphRoot: string }[]>;
  /** `null` returns it to never offered: one the commons would not be offered (a fragment). */
  markDucImplementationSubmitted?(
    specHash: string,
    graphRoot: string,
    submittedAt: number | null,
  ): Promise<void>;
  listUnsubmittedDucModules?(
    limit: number,
    state?: "queued" | "never-offered",
  ): Promise<readonly string[]>;
  markDucModuleSubmitted?(moduleRoot: string, submittedAt: number): Promise<void>;
  /**
   * The graph implementations and module records the commons has answered (sent or refused), with
   * their state: what a later registry of the same corpus need not send again (#1886).
   */
  listAnsweredDuc?(): Promise<{
    readonly implementations: readonly {
      readonly specHash: string;
      readonly graphRoot: string;
      readonly submittedAt: number;
    }[];
    readonly modules: readonly { readonly moduleRoot: string; readonly submittedAt: number }[];
  }>;
  /**
   * Add a package's catalog entries this registry lacks, by (package, `file#name`); an entry it
   * holds is kept as it is (DEC-COMMONS-FEED-CATALOGS-001). What a commons stores from a
   * submitted catalog: additive, never a replacement.
   */
  addRootNames?(
    pkg: string,
    rows: readonly RootNameRow[],
  ): Promise<{ readonly added: number; readonly kept: number }>;
  /** Packages whose catalog is queued for the commons (DEC-COMMONS-FEED-CATALOGS-001). */
  listUnsubmittedRootCatalogs?(): Promise<readonly string[]>;
  markRootCatalogSubmitted?(pkg: string, submittedAt: number): Promise<void>;

  // @decision DEC-1117-S2-VECREAD-001
  // title: exportAllEmbeddings() via vec_to_json — registry-owned read-back, not a CLI-side second sqlite handle
  // status: decided (WI-1117 Slice 2)
  // rationale:
  //   serializeEmbedding (the write-side vector codec) already lives in storage.ts;
  //   its read-side inverse belongs in the same authority — Single Source of Truth
  //   (Sacred Practice #12). A second better-sqlite3/sqlite-vec handle in the CLI
  //   would create a parallel embedding-read authority that can silently diverge from
  //   the registry's open path (model-stamp guard, vec0 load order). The raw db handle
  //   + loaded sqlite-vec already exist inside RegistryImpl; exposing a typed accessor
  //   is the minimal, encapsulated surface. The exporter needs zero direct sqlite/vec0
  //   knowledge.
  /**
   * Export all stored embedding vectors ordered strictly ASC by spec_hash.
   *
   * Returns one entry per spec_hash present in `contract_embeddings`.
   * Row count MUST equal `SELECT COUNT(*) FROM contract_embeddings` — every
   * spec that has a stored embedding is included; none are silently dropped.
   * Every vector length MUST equal the stored embedding dimension (384 for
   * the bootstrap corpus with bge-small-en-v1.5).
   *
   * Primary consumer: `yakcc export-atom-index` (Slice 2), which emits a
   * static embeddings.json bundle consumable by the browser-side
   * `@yakcc/discovery-search` kit.
   *
   * Fail loud on corruption: if any vector's length does not match the
   * dimension stored in `registry_meta.embedding_dimension`, throws
   * immediately with a descriptive error (no silent truncation/drop).
   *
   * @decision DEC-1117-S2-VECREAD-001 — vec_to_json read-back; registry-owned.
   */
  exportAllEmbeddings(): Promise<
    ReadonlyArray<{ readonly specHash: SpecHash; readonly vector: number[] }>
  >;
}

// ---------------------------------------------------------------------------
// Public API re-exports
// ---------------------------------------------------------------------------

export { openRegistry, openRegistrySnapshot, type RegistryOptions } from "./storage.js";
export {
  PROJECT_REGISTRY_SUBPATH,
  findProjectRoot,
  projectRegistryPath,
} from "./project-path.js";
export { structuralMatch, type MatchResult } from "./search.js";
export {
  PERFORMANCE_MARGIN,
  canonicalJson,
  improvementFromEquivalence,
  improvementId,
  type ImprovementKind,
  type ImprovementRecord,
  type ImprovementStatus,
} from "./improvements.js";
export {
  select,
  type SelectMatch,
  type StrictnessEdge,
  type CandidateProvenance,
} from "./select.js";
export { applyMigrations, SCHEMA_VERSION, type MigrationsDb } from "./schema.js";

// @decision DEC-EMBED-MODEL-MIGRATION-001
// title: rebuildRegistry public surface exported from @yakcc/registry
// status: accepted (issue #338, WI-EMBED-MODEL-MIGRATION-PATH)
// rationale: Lifted from the private test helper at discovery-eval-full-corpus.test.ts:375
//   (DEC-V3-DISCOVERY-EVAL-FIX-001 H4). CLI consumers (registry-rebuild.ts) and
//   programmatic callers (openRegistry autoRebuild path) import from this public surface.
//   Exported alongside RegistryOptions so the type-export discipline established by
//   openRegistry is preserved: callers import everything from @yakcc/registry.
export {
  rebuildRegistry,
  type RebuildRegistryOptions,
  type RebuildResult,
} from "./rebuild.js";
export {
  acquireWriteLock,
  lockFilePathFor,
  type ReleaseLock,
  type WriteLockOptions,
} from "./lock.js";

export { bm25Search, buildBm25, reciprocalRankFusion, tokenize } from "./lexical.js";
export type { Bm25Index, LexicalDoc, RankedHit } from "./lexical.js";
