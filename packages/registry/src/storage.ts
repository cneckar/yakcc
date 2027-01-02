// SPDX-License-Identifier: Apache-2.0
// @decision DEC-STORAGE-LIBRARY-001: better-sqlite3 + sqlite-vec extension.
// Status: decided (WI-003)
// Rationale: better-sqlite3 is synchronous, has the best Node.js performance
// profile of any SQLite binding, and is widely used. sqlite-vec provides the
// vec0 virtual table that backs the vector index. Both are mature enough for
// the v0 local-only requirement. The sync API is fine for v0 (no concurrent
// writers; the registry is a CLI tool). Async wrappers are added at the
// Promise boundary to match the Registry interface.

// @decision DEC-STORAGE-FAIL-LOUD-001: No in-memory fallback on SQLite open
// failure. Status: decided (WI-003)
// Rationale: A silent fallback would mask DB errors and let callers believe
// they have a real registry when they don't. Fail loudly with a descriptive
// error so the operator knows immediately that the DB is unavailable.

// @decision DEC-STORAGE-IDEMPOTENT-001: storeBlock() uses INSERT OR IGNORE for
// the blocks table to ensure idempotency on re-store of the same
// content-addressed block_merkle_root. The vector table uses DELETE+INSERT for
// the same reason (vec0 does not support INSERT OR IGNORE / ON CONFLICT).
// Status: decided (WI-T03, continuing DEC-STORAGE-IDEMPOTENT-001 from WI-003)
// Rationale: Block identity is content-addressed; the same block_merkle_root
// always means the same content. Idempotent store means callers never need to
// check for existence before storing.

// @decision DEC-SCHEMA-MIGRATION-002: WI-T03 clean re-create schema.
// Status: decided (MASTER_PLAN.md WI-T03 Evaluation Contract)
// Rationale: The v0 (contracts, implementations) two-table schema is replaced
// with a single `blocks` table keyed by block_merkle_root with a spec_hash
// index. No dual-table coexistence; no read-time fallback derivation of
// block_merkle_root (the column must be stored). See schema.ts for DDL.

import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { blake3 } from "@noble/hashes/blake3.js";
import {
  type BlockMerkleRoot,
  type CanonicalAstHash,
  type ContractTypes,
  type DeclarationsRecord,
  type EmbeddingProvider,
  type ProofManifest,
  type QueryIntentCard,
  type SpecHash,
  type SpecYak,
  canonicalAstHash,
  canonicalize,
  canonicalizeQueryText,
  blockMerkleRoot as computeBlockMerkleRoot,
  declarationsRefusal,
  generateEmbedding,
} from "@yakcc/contracts";
import { autoAccepts } from "@yakcc/discovery-search";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import {
  type ImprovementKind,
  type ImprovementRecord,
  type ImprovementStatus,
  canonicalJson,
  improvementId,
} from "./improvements.js";
import type {
  BehaviorFragment,
  BlockTripletRow,
  BootstrapManifestEntry,
  CandidateMatch,
  CandidateNearMiss,
  DucImplementationRow,
  DucModuleRow,
  DucSignatureMatch,
  DucTrustLevel,
  EquivalenceLink,
  FindCandidatesByQueryOptions,
  FindCandidatesByQueryResult,
  FindCandidatesOptions,
  FindingRow,
  ForeignRefRow,
  IntentQuery,
  L2Disproven,
  L2RootDisproven,
  L2VerdictRow,
  LexicalCandidate,
  PackageNoticeRow,
  PerDimensionScores,
  Provenance,
  QueryCandidate,
  Registry,
  RootNameRow,
  ShavedSourceRow,
  SourceFileGlueEntry,
  SpecializationRecord,
  SupersededRoot,
  TestRun,
  WorkspacePlumbingEntry,
  WrittenInsteadOf,
} from "./index.js";
import { bm25Search, buildBm25, reciprocalRankFusion } from "./lexical.js";
import {
  SCHEMA_VERSION,
  applyMigrations,
  ensureSchemaVersionRow,
  readSchemaVersion,
} from "./schema.js";
import { structuralMatch } from "./search.js";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Serialize a Float32Array to a Buffer for sqlite-vec storage. */
function serializeEmbedding(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

// ---------------------------------------------------------------------------
// Internal DB row shapes
// ---------------------------------------------------------------------------

interface BlockRow {
  block_merkle_root: string;
  spec_hash: string;
  spec_canonical_bytes: Buffer;
  impl_source: string;
  proof_manifest_json: string;
  level: string;
  created_at: number;
  canonical_ast_hash: string;
  /** NULL for root blocks; non-NULL for atoms shaved from a parent block. */
  parent_block_root: string | null;
  /**
   * Discriminator column added in migration 6 (DEC-V2-FOREIGN-BLOCK-SCHEMA-001).
   * 'local' for all pre-v6 rows (DEFAULT covers them); 'foreign' for foreign atoms.
   */
  kind: string;
  /**
   * npm package name or Node built-in specifier. Non-NULL iff kind='foreign'.
   * NULL for local blocks and for all pre-v6 rows.
   */
  foreign_pkg: string | null;
  /**
   * Exported symbol name at the use site. Non-NULL iff kind='foreign'.
   * NULL for local blocks and for all pre-v6 rows.
   */
  foreign_export: string | null;
  /**
   * Optional BLAKE3 hash of the .d.ts declaration text. NULL when not snapshotted.
   * Only meaningful when kind='foreign'.
   */
  foreign_dts_hash: string | null;

  // ---------------------------------------------------------------------------
  // Migration-7 fields (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / P1)
  // NULL for all pre-v7 rows (no backfill UPDATE — forbidden shortcut #4).
  // Provenance is populated by re-running `yakcc bootstrap`.
  // ---------------------------------------------------------------------------

  /**
   * Workspace package directory (e.g. 'packages/cli'). NULL for foreign atoms,
   * seed blocks, and all pre-v7 rows. First-observed-wins via INSERT OR IGNORE.
   */
  source_pkg: string | null;

  /**
   * Workspace-relative path of the originating .ts source file
   * (e.g. 'packages/cli/src/commands/compile.ts'). NULL for foreign atoms,
   * seed blocks, and all pre-v7 rows.
   */
  source_file: string | null;

  /**
   * Byte offset of the atom's implSource within source_file. NULL when unknown.
   * NOT folded into blockMerkleRoot — provenance is metadata only.
   */
  source_offset: number | null;

  /**
   * Migration-15 (DEC-DUC-USUPP-PROVENANCE-001). JSON-serialized DUC
   * conservation-gate result (unknown-support). NULL for closed atoms and all
   * pre-v15 rows.
   */
  duc_usupp: string | null;
  derivation_json: string | null;
  /** Migration-20 (#1656): the graph root the block is keyed on; NULL for a text-keyed block. */
  graph_root?: string | null;
}

interface SpecializationDbRow {
  root: string;
  from_root: string;
  bindings: string;
  derived_by: string;
  evidence: string;
  created_at: number;
}

const specializationOf = (r: SpecializationDbRow): SpecializationRecord => ({
  root: r.root,
  fromRoot: r.from_root,
  bindings: r.bindings,
  derivedBy: r.derived_by,
  evidence: r.evidence,
  createdAt: r.created_at,
});

interface TestHistoryRow {
  suite_id: string;
  passed: number;
  at: number;
}

interface StrictnessEdgeRow {
  stricter_root: string;
  looser_root: string;
}

/** One row from the block_artifacts table (WI-022 / DEC-V1-FEDERATION-WIRE-ARTIFACTS-002). */
interface BlockArtifactRow {
  path: string;
  bytes: Buffer;
  declaration_index: number;
}

// ---------------------------------------------------------------------------
// SQLite-backed Registry implementation (v0.6 triplet schema)
// ---------------------------------------------------------------------------

class SqliteRegistry implements Registry {
  private readonly db: Database.Database;
  private readonly embeddings: EmbeddingProvider;
  private readonly autoRebuild: boolean;
  private readonly commonsSubmit: ((row: BlockTripletRow) => void) | undefined;
  private closed = false;

  // ---------------------------------------------------------------------------
  // @decision DEC-V2-OCCURRENCE-WRITE-PERF-001
  // @title Hoist DELETE + INSERT prepared statements outside the per-file loop
  // @status decided (WI-V2-BOOTSTRAP-PERF-OCCURRENCES / issue #377)
  // @rationale
  //   Prior implementation called this.db.prepare(...) on every invocation of
  //   replaceSourceFileOccurrences (once per source file during bootstrap).
  //   With ~145 files, that is 290 wasted prepare() calls (DELETE + INSERT each).
  //   better-sqlite3 prepare() parses and compiles SQL on every call; reusing the
  //   same Statement object across files saves that compilation overhead.
  //   The fix: prepare once in the constructor, bind new parameters per call.
  //   Per-file transaction boundary (DEC-V2-OCCURRENCE-DELETE-INSERT-001) is
  //   preserved — only the prepare() location moves, not the transaction scope.
  // ---------------------------------------------------------------------------
  private readonly stmtDeleteOccurrences: Database.Statement<[string, string]>;
  private readonly stmtInsertOccurrence: Database.Statement<
    [string, string, number, number, string]
  >;

  constructor(
    db: Database.Database,
    embeddings: EmbeddingProvider,
    autoRebuild = false,
    commonsSubmit?: (row: BlockTripletRow) => void,
  ) {
    this.db = db;
    this.embeddings = embeddings;
    this.autoRebuild = autoRebuild;
    this.commonsSubmit = commonsSubmit;
    // Prepare the occurrence write-path statements once for the lifetime of this
    // registry instance. See @decision DEC-V2-OCCURRENCE-WRITE-PERF-001.
    this.stmtDeleteOccurrences = db.prepare<[string, string]>(
      "DELETE FROM block_occurrences WHERE source_pkg = ? AND source_file = ?",
    );
    this.stmtInsertOccurrence = db.prepare<[string, string, number, number, string]>(
      "INSERT INTO block_occurrences(source_pkg, source_file, source_offset, length, block_merkle_root) VALUES (?, ?, ?, ?, ?)",
    );
  }

  // -------------------------------------------------------------------------
  // storeBlock
  // -------------------------------------------------------------------------

  async storeBlock(row: BlockTripletRow, opts: { validateOnStore?: boolean } = {}): Promise<void> {
    this.assertOpen();

    const validateOnStore = opts.validateOnStore !== false; // default: true

    // -----------------------------------------------------------------------
    // Integrity check: recompute blockMerkleRoot from stored fields and compare
    // against row.blockMerkleRoot. Rejects rows whose stored root doesn't match
    // the canonical contracts formula (DEC-CONTRACTS-AUTHORITY-001).
    //
    // The check is default-on (validateOnStore: true). Migration-internal callers
    // that pre-date artifact threading pass validateOnStore: false to skip.
    //
    // @decision DEC-V1-FEDERATION-WIRE-ARTIFACTS-002: Registry-side integrity gate.
    // Status: decided (WI-022). Rationale: closes the same loop the wire-side
    // gate will close in WI-020; ensures every persisted row's stored merkle root
    // matches its bytes — foundational for federation round-trip correctness.
    // -----------------------------------------------------------------------
    // -----------------------------------------------------------------------
    // L2-I3 invariant guard: kind='foreign' requires foreign_pkg and
    // foreign_export to be non-null. Enforced here at the single insert path
    // (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 / WI-V2-04 L2-I3).
    // This is an application-level guard because SQLite's ADD COLUMN cannot
    // add cross-column CHECK constraints after the fact.
    // -----------------------------------------------------------------------
    if (row.kind === "foreign") {
      if (row.foreignPkg == null || row.foreignExport == null) {
        const err = new Error(
          "storeBlock invariant violation (L2-I3): kind='foreign' requires foreignPkg and foreignExport to be non-null",
        );
        (err as Error & { reason: string }).reason = "foreign_invariant_failed";
        throw err;
      }
    }

    if (validateOnStore) {
      let recomputed: string;
      if (row.kind === "foreign") {
        // Foreign blocks: identity is keyed on (kind, pkg, export, dtsHash?).
        // Pass the ForeignTripletFields shape directly to blockMerkleRoot().
        // L2-I3 guard above guarantees foreignPkg/foreignExport are non-null
        // for kind='foreign' before we reach this point.
        const pkg = row.foreignPkg ?? "";
        const foreignExport = row.foreignExport ?? "";
        recomputed = computeBlockMerkleRoot({
          kind: "foreign",
          pkg,
          export: foreignExport,
          ...(row.foreignDtsHash != null ? { dtsHash: row.foreignDtsHash } : {}),
        });
      } else {
        // Local blocks: identity is keyed on (spec, implSource, manifest, artifacts).
        const spec = JSON.parse(Buffer.from(row.specCanonicalBytes).toString("utf-8")) as SpecYak;
        const manifest = JSON.parse(row.proofManifestJson) as ProofManifest;
        // row.artifacts is ReadonlyMap; blockMerkleRoot() accepts Map — cast is safe.
        const artifacts = row.artifacts as Map<string, Uint8Array>;
        recomputed = computeBlockMerkleRoot({
          spec: spec as unknown as SpecYak,
          implSource: row.implSource,
          manifest,
          artifacts,
          // A block keyed on its graph (#1656): the root commits to the graph root, not the text.
          graphRoot: row.graphRoot ?? null,
        });
      }
      if (recomputed !== row.blockMerkleRoot) {
        const err = new Error(
          `storeBlock integrity check failed: stored blockMerkleRoot ${row.blockMerkleRoot} does not match recomputed value ${recomputed}`,
        );
        (err as Error & { reason: string }).reason = "integrity_failed";
        throw err;
      }
    }

    const now = row.createdAt > 0 ? row.createdAt : Date.now();

    // Parse the spec canonical bytes back to a SpecYak so we can generate an
    // embedding. The canonical bytes were produced by canonicalize(spec), so
    // we JSON-parse them (canonicalize produces UTF-8 JSON) to get the spec.
    // We need the spec text (its canonical JSON) for embedding generation.
    // The embedding provider accepts a text string derived from the spec.
    // We use the UTF-8 string of the canonical bytes as the embedding input,
    // consistent with the v0 approach (generateEmbedding expects a ContractSpec
    // but we pass the decoded canonical text as a surrogate spec string).
    const specText = Buffer.from(row.specCanonicalBytes).toString("utf-8");
    // The vector is keyed by spec hash, and its text (canonicalizeText of the spec) is fixed by
    // the spec, so a spec that already has one is not embedded again: the delete and insert
    // below would write the vector the model already wrote. A shave stores the same specs many
    // times over (`@visulima/string`: 23,302 of 27,790 stores, 318 s of model time, #1667 12-26).
    // `rebuildRegistry` empties the vectors first, so it still re-embeds every block.
    const hasEmbedding =
      this.db
        .prepare<[string], { one: number }>(
          "SELECT 1 AS one FROM contract_embeddings WHERE spec_hash = ?",
        )
        .get(row.specHash) !== undefined;
    // Parse the canonical JSON to get the spec object for the embedding provider.
    const specObj = JSON.parse(specText) as SpecYak;
    const embedding = hasEmbedding
      ? null
      : await generateEmbedding(
          specObj as unknown as Parameters<typeof generateEmbedding>[0],
          this.embeddings,
        );

    // Trust the canonicalAstHash already computed by the caller (e.g. makeBlockRow,
    // the seed package, and all future write paths). Callers are responsible for
    // computing canonicalAstHash once at row-construction time; the storage layer
    // accepts the value as-given rather than re-parsing implSource through ts-morph
    // on every write. The migration backfill path (see migrateAddCanonicalAstHash)
    // is the only code path that must compute the hash here because pre-WI-012-02
    // rows arrive without the field populated.
    const implAstHash = row.canonicalAstHash;

    // @decision DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001
    // INSERT OR IGNORE is the load-bearing first-observed-wins mechanism.
    // A second storeBlock call for the same blockMerkleRoot with null provenance
    // does NOT overwrite the existing non-null provenance — the entire row is
    // ignored on conflict (UNIQUE constraint on block_merkle_root PRIMARY KEY).
    // This is correct: the registry is monotonic; provenance is set at first-write
    // and never changed. Callers that need to update provenance must not assume
    // a second storeBlock will succeed — it will silently no-op per this design.
    const insertBlock = this.db.prepare<
      [
        string,
        string,
        Buffer,
        string,
        string,
        string,
        number,
        string,
        string | null,
        string,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        number | null,
        string | null,
        string | null,
        string | null,
      ]
    >(
      "INSERT OR IGNORE INTO blocks(block_merkle_root, spec_hash, spec_canonical_bytes, impl_source, proof_manifest_json, level, created_at, canonical_ast_hash, parent_block_root, kind, foreign_pkg, foreign_export, foreign_dts_hash, source_pkg, source_file, source_offset, duc_usupp, derivation_json, graph_root) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );

    // vec0 does not support INSERT OR IGNORE / ON CONFLICT, so use DELETE+INSERT
    // to make this idempotent (DEC-STORAGE-IDEMPOTENT-001).
    const deleteEmbedding = this.db.prepare<[string]>(
      "DELETE FROM contract_embeddings WHERE spec_hash = ?",
    );
    const insertEmbedding = this.db.prepare<[string, Buffer]>(
      "INSERT INTO contract_embeddings(spec_hash, embedding) VALUES (?, ?)",
    );

    // Artifact INSERT prepared statement. One row per Map entry.
    // INSERT OR IGNORE: idempotent on re-store of the same (block_merkle_root, path).
    // The composite PK prevents duplicate rows; a second store is a no-op.
    const insertArtifact = this.db.prepare<[string, string, Buffer, number]>(
      "INSERT OR IGNORE INTO block_artifacts(block_merkle_root, path, bytes, declaration_index) VALUES (?, ?, ?, ?)",
    );

    const embeddingBuf = embedding === null ? null : serializeEmbedding(embedding);

    // Capture artifact entries in Map iteration order (= declaration order per
    // the BlockTriplet contract: keys match manifest.artifacts[*].path in order).
    const artifactEntries = [...row.artifacts.entries()];

    // Capture INSERT OR IGNORE result outside the transaction closure so the
    // novelty signal survives into the post-txn commons-push seam below
    // (DEC-COMMONS-SUBMIT-AT-STOREBLOCK-001 / WI-794 slice 3).
    let insertChanges = 0;
    const txn = this.db.transaction(() => {
      const r = insertBlock.run(
        row.blockMerkleRoot,
        row.specHash,
        Buffer.from(row.specCanonicalBytes),
        row.implSource,
        row.proofManifestJson,
        row.level,
        now,
        implAstHash,
        row.parentBlockRoot ?? null,
        // Migration-6 columns (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 / L2-I3).
        // kind defaults to 'local' for rows that omit the field (backward compat).
        row.kind ?? "local",
        row.foreignPkg ?? null,
        row.foreignExport ?? null,
        row.foreignDtsHash ?? null,
        // Migration-7 columns (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / P1).
        // Optional fields: callers that omit them (federation.ts, seed.ts,
        // assemble-candidate.ts) pass null — correct for non-bootstrap atoms.
        // Bootstrap walker sets real values for local atoms via ShaveOptions.
        // INSERT OR IGNORE means first-observed-wins: if the row already exists
        // with non-null provenance, this second store is a silent no-op.
        row.sourcePkg ?? null,
        row.sourceFile ?? null,
        row.sourceOffset ?? null,
        // Migration-15 column (DEC-DUC-USUPP-PROVENANCE-001). Serialized DUC
        // unknown-support; null for closed atoms. First-observed-wins.
        row.ducUsupp ?? null,
        row.derivationJson ?? null,
        // Migration-20 column (#1656): the graph root a graph-keyed block commits to.
        row.graphRoot ?? null,
      );
      insertChanges = Number(r.changes ?? 0);
      // Only write the embedding if the spec_hash doesn't already have one.
      // Check by attempting DELETE (no-op if absent) then INSERT.
      // This is safe for idempotent re-stores of the same spec_hash because
      // the embedding is deterministic for the same spec.
      if (embeddingBuf !== null) {
        deleteEmbedding.run(row.specHash);
        insertEmbedding.run(row.specHash, embeddingBuf);
      }
      // Persist artifact bytes in declaration order (Map iteration order).
      // INSERT OR IGNORE ensures idempotency on re-store: the composite PK
      // (block_merkle_root, path) rejects duplicates without error.
      for (let i = 0; i < artifactEntries.length; i++) {
        const entry = artifactEntries[i];
        if (entry === undefined) continue;
        const [artifactPath, artifactBytes] = entry;
        insertArtifact.run(row.blockMerkleRoot, artifactPath, Buffer.from(artifactBytes), i);
      }
    });

    txn();

    // Commons-push fire-and-forget seam (DEC-COMMONS-SUBMIT-AT-STOREBLOCK-001 /
    // WI-794 slice 3). Only fires on novel insert (changes > 0). Any exception
    // from the hook is swallowed to preserve storeBlock's latency contract —
    // the local capture already succeeded; commons reachability is best-effort.
    if (insertChanges > 0 && this.commonsSubmit !== undefined) {
      try {
        this.commonsSubmit(row);
      } catch {
        // Swallow: the local write succeeded. The unsubmitted row remains
        // queryable via listUnsubmittedBlocks(), so a later flush can pick it up.
      }
    }
  }

  // -------------------------------------------------------------------------
  // selectBlocks — return all BlockMerkleRoots for a given spec hash
  // -------------------------------------------------------------------------

  async selectBlocks(specHash: SpecHash): Promise<BlockMerkleRoot[]> {
    this.assertOpen();

    // Load all blocks for this spec_hash.
    const blockRows = this.db
      .prepare<[string], BlockRow>(
        "SELECT * FROM blocks WHERE spec_hash = ? ORDER BY created_at ASC",
      )
      .all(specHash);

    if (blockRows.length === 0) return [];

    // Load strictness edges for these blocks (by block_merkle_root).
    const roots = blockRows.map((r) => r.block_merkle_root);
    const placeholders = roots.map(() => "?").join(", ");
    const edgeRows = this.db
      .prepare<string[], StrictnessEdgeRow>(
        `SELECT stricter_root, looser_root FROM strictness_edges WHERE stricter_root IN (${placeholders}) OR looser_root IN (${placeholders})`,
      )
      .all(...roots, ...roots);

    // Load passing test counts for each block.
    const passingRunsMap = new Map<string, number>();
    for (const root of roots) {
      const row = this.db
        .prepare<[string], { passing: number }>(
          "SELECT COUNT(*) AS passing FROM test_history WHERE block_merkle_root = ? AND passed = 1",
        )
        .get(root);
      passingRunsMap.set(root, row?.passing ?? 0);
    }

    // Build edge set restricted to roots in the candidate set.
    const rootSet = new Set(roots);
    type EdgeKey = string;
    const edgeSet = new Set<EdgeKey>();
    for (const e of edgeRows) {
      if (
        rootSet.has(e.stricter_root) &&
        rootSet.has(e.looser_root) &&
        e.stricter_root !== e.looser_root
      ) {
        edgeSet.add(`${e.stricter_root}|${e.looser_root}`);
      }
    }

    // Sort by: (1) maximally-strict first, (2) non-functional quality of the
    // spec (parsed from canonical bytes), (3) passing test runs, (4) lex root.
    // For simplicity at v0.6 (all blocks for the same spec_hash share the same
    // spec, so NF tiebreak is the same for all siblings), we sort by:
    //   - strictness partial order (stricter first)
    //   - more passing test runs
    //   - lexicographically smaller block_merkle_root
    const sorted = [...blockRows].sort((a, b) => {
      // Strictness: if a is declared stricter than b, a comes first.
      const aStricterThanB = isStricterThan(
        a.block_merkle_root,
        b.block_merkle_root,
        edgeSet,
        roots,
      );
      const bStricterThanA = isStricterThan(
        b.block_merkle_root,
        a.block_merkle_root,
        edgeSet,
        roots,
      );
      if (aStricterThanB && !bStricterThanA) return -1;
      if (bStricterThanA && !aStricterThanB) return 1;

      // Passing test runs — more is better.
      const passingA = passingRunsMap.get(a.block_merkle_root) ?? 0;
      const passingB = passingRunsMap.get(b.block_merkle_root) ?? 0;
      if (passingA !== passingB) return passingB - passingA;

      // Lexicographic tiebreak — smaller root first.
      return a.block_merkle_root < b.block_merkle_root ? -1 : 1;
    });

    return sorted.map((r) => r.block_merkle_root as BlockMerkleRoot);
  }

  // -------------------------------------------------------------------------
  // getBlock — retrieve a full block row by BlockMerkleRoot
  // -------------------------------------------------------------------------

  async getBlock(merkleRoot: BlockMerkleRoot): Promise<BlockTripletRow | null> {
    this.assertOpen();

    const row = this.db
      .prepare<[string], BlockRow>("SELECT * FROM blocks WHERE block_merkle_root = ?")
      .get(merkleRoot);

    if (row === undefined) return null;

    // Eagerly hydrate artifact bytes in declaration order.
    // Ordered by declaration_index to reconstruct the Map in manifest order.
    // Pre-WI-022 blocks that have no block_artifacts rows return an empty Map
    // (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002 migration note).
    const artifactRows = this.db
      .prepare<[string], BlockArtifactRow>(
        "SELECT path, bytes, declaration_index FROM block_artifacts WHERE block_merkle_root = ? ORDER BY declaration_index ASC",
      )
      .all(merkleRoot);

    return hydrateBlock(row, artifactRows);
  }

  // -------------------------------------------------------------------------
  // getForeignRefs — return block_foreign_refs rows for a parent block
  // (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 / WI-V2-04 L2)
  // -------------------------------------------------------------------------

  async getForeignRefs(merkleRoot: BlockMerkleRoot): Promise<readonly ForeignRefRow[]> {
    this.assertOpen();

    const rows = this.db
      .prepare<
        [string],
        { parent_block_root: string; foreign_block_root: string; declaration_index: number }
      >(
        "SELECT parent_block_root, foreign_block_root, declaration_index FROM block_foreign_refs WHERE parent_block_root = ? ORDER BY declaration_index ASC",
      )
      .all(merkleRoot);

    return rows.map((r) => ({
      parentBlockRoot: r.parent_block_root as BlockMerkleRoot,
      foreignBlockRoot: r.foreign_block_root as BlockMerkleRoot,
      declarationIndex: r.declaration_index,
    }));
  }

  // -------------------------------------------------------------------------
  // findByCanonicalAstHash — look up blocks by impl canonical AST hash
  // -------------------------------------------------------------------------

  async findByCanonicalAstHash(hash: CanonicalAstHash): Promise<readonly BlockMerkleRoot[]> {
    this.assertOpen();

    const rows = this.db
      .prepare<[string], { block_merkle_root: string }>(
        "SELECT block_merkle_root FROM blocks WHERE canonical_ast_hash = ? ORDER BY created_at ASC, block_merkle_root ASC",
      )
      .all(hash);

    return rows.map((r) => r.block_merkle_root as BlockMerkleRoot);
  }

  // -------------------------------------------------------------------------
  // getProvenance — test history for a block
  // -------------------------------------------------------------------------

  async recordTestRun(merkleRoot: BlockMerkleRoot, run: TestRun): Promise<void> {
    this.assertOpen();
    const stored = this.db
      .prepare<[string], { one: number }>("SELECT 1 AS one FROM blocks WHERE block_merkle_root = ?")
      .get(merkleRoot);
    if (stored === undefined) {
      throw new Error(`recordTestRun: block ${merkleRoot} is not stored`);
    }
    const passed = run.passed ? 1 : 0;
    const already = this.db
      .prepare<[string, string, number], { one: number }>(
        "SELECT 1 AS one FROM test_history WHERE block_merkle_root = ? AND suite_id = ? AND passed = ?",
      )
      .get(merkleRoot, run.suiteId, passed);
    if (already !== undefined) return;
    this.db
      .prepare(
        "INSERT INTO test_history (block_merkle_root, suite_id, passed, at) VALUES (?, ?, ?, ?)",
      )
      .run(merkleRoot, run.suiteId, passed, run.at);
  }

  async recordL2Verdict(merkleRoot: BlockMerkleRoot, v: L2VerdictRow): Promise<void> {
    this.assertOpen();
    const stored = this.db
      .prepare<[string], { one: number }>("SELECT 1 AS one FROM blocks WHERE block_merkle_root = ?")
      .get(merkleRoot);
    if (stored === undefined) throw new Error(`recordL2Verdict: block ${merkleRoot} is not stored`);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO l2_verdicts (block_merkle_root, verdict, record, record_hash, at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(merkleRoot, v.verdict, v.record, v.recordHash, v.at);
  }

  async getL2Verdicts(merkleRoot: BlockMerkleRoot): Promise<readonly L2VerdictRow[]> {
    this.assertOpen();
    return this.db
      .prepare<[string], { verdict: string; record: string; record_hash: string; at: number }>(
        "SELECT verdict, record, record_hash, at FROM l2_verdicts WHERE block_merkle_root = ? ORDER BY at ASC, record_hash ASC",
      )
      .all(merkleRoot)
      .map((r) => ({ verdict: r.verdict, record: r.record, recordHash: r.record_hash, at: r.at }));
  }

  async listL2Disproven(since = 0): Promise<readonly L2Disproven[]> {
    this.assertOpen();
    // The record is canonical JSON, so an outcome is written exactly this way.
    return this.db
      .prepare<[number], { b: string; s: string; g: string }>(
        `SELECT DISTINCT v.block_merkle_root AS b, i.spec_hash AS s, i.graph_root AS g
           FROM l2_verdicts v JOIN duc_implementations i ON i.block_root = v.block_merkle_root
          WHERE v.at >= ? AND v.record LIKE '%"outcome":"disproven"%'
          ORDER BY v.block_merkle_root, i.spec_hash, i.graph_root`,
      )
      .all(since)
      .map((r) => ({ merkleRoot: r.b as BlockMerkleRoot, specHash: r.s, graphRoot: r.g }));
  }

  async recordL2RootVerdict(graphRoot: string, specHash: string, v: L2VerdictRow): Promise<void> {
    this.assertOpen();
    const stored = this.db
      .prepare<[string, string], { one: number }>(
        "SELECT 1 AS one FROM duc_implementations WHERE graph_root = ? AND spec_hash = ?",
      )
      .get(graphRoot, specHash);
    if (stored === undefined)
      throw new Error(`recordL2RootVerdict: ${specHash} at ${graphRoot} is not stored`);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO l2_root_verdicts (graph_root, spec_hash, verdict, record, record_hash, at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(graphRoot, specHash, v.verdict, v.record, v.recordHash, v.at);
  }

  async getL2RootVerdicts(graphRoot: string, specHash: string): Promise<readonly L2VerdictRow[]> {
    this.assertOpen();
    return this.db
      .prepare<
        [string, string],
        { verdict: string; record: string; record_hash: string; at: number }
      >(
        "SELECT verdict, record, record_hash, at FROM l2_root_verdicts WHERE graph_root = ? AND spec_hash = ? ORDER BY at ASC, record_hash ASC",
      )
      .all(graphRoot, specHash)
      .map((r) => ({ verdict: r.verdict, record: r.record, recordHash: r.record_hash, at: r.at }));
  }

  async listL2RootDisproven(since = 0): Promise<readonly L2RootDisproven[]> {
    this.assertOpen();
    return this.db
      .prepare<[number], { g: string; s: string }>(
        `SELECT DISTINCT graph_root AS g, spec_hash AS s FROM l2_root_verdicts
          WHERE at >= ? AND record LIKE '%"outcome":"disproven"%' ORDER BY graph_root, spec_hash`,
      )
      .all(since)
      .map((r) => ({ graphRoot: r.g, specHash: r.s }));
  }

  async storeImprovement(r: ImprovementRecord): Promise<void> {
    this.assertOpen();
    if (improvementId(r) !== r.id)
      throw new Error(`storeImprovement: ${r.id} is not the id of the record's content`);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO improvements (improvement_id, improves, by_root, kinds, claims, evidence, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        r.id,
        r.improves,
        r.by,
        JSON.stringify(r.kinds),
        canonicalJson(r.claims),
        canonicalJson(r.evidence),
        r.status,
        r.createdAt ?? Date.now(),
      );
  }

  async listImprovementsOf(root: string): Promise<readonly ImprovementRecord[]> {
    this.assertOpen();
    return this.db
      .prepare<
        [string],
        {
          improvement_id: string;
          improves: string;
          by_root: string;
          kinds: string;
          claims: string;
          evidence: string;
          status: ImprovementStatus;
          created_at: number;
        }
      >("SELECT * FROM improvements WHERE improves = ? ORDER BY created_at ASC, improvement_id ASC")
      .all(root)
      .map((r) => ({
        id: r.improvement_id,
        improves: r.improves,
        by: r.by_root,
        kinds: JSON.parse(r.kinds) as ImprovementKind[],
        claims: JSON.parse(r.claims) as Record<string, unknown>,
        evidence: JSON.parse(r.evidence) as Record<string, unknown>,
        status: r.status,
        createdAt: r.created_at,
      }));
  }

  async storeSpecialization(r: SpecializationRecord): Promise<void> {
    this.assertOpen();
    this.db
      .prepare(
        "INSERT OR IGNORE INTO specializations (root, from_root, bindings, derived_by, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(r.root, r.fromRoot, r.bindings, r.derivedBy, r.evidence, r.createdAt ?? Date.now());
  }

  async getSpecialization(root: string): Promise<SpecializationRecord | null> {
    this.assertOpen();
    const r = this.db
      .prepare<[string], SpecializationDbRow>("SELECT * FROM specializations WHERE root = ?")
      .get(root);
    return r === undefined ? null : specializationOf(r);
  }

  async listSpecializationsOf(fromRoot: string): Promise<readonly SpecializationRecord[]> {
    this.assertOpen();
    return this.db
      .prepare<[string], SpecializationDbRow>(
        "SELECT * FROM specializations WHERE from_root = ? ORDER BY created_at ASC, root ASC",
      )
      .all(fromRoot)
      .map(specializationOf);
  }

  async getProvenance(merkleRoot: BlockMerkleRoot): Promise<Provenance> {
    this.assertOpen();

    const testRows = this.db
      .prepare<[string], TestHistoryRow>(
        "SELECT suite_id, passed, at FROM test_history WHERE block_merkle_root = ? ORDER BY at ASC",
      )
      .all(merkleRoot);

    const testHistory = testRows.map((r) => ({
      runAt: new Date(r.at).toISOString(),
      passed: r.passed === 1,
      caseCount: 0, // caseCount not persisted in v0.6 schema
    }));

    return { testHistory };
  }

  // -------------------------------------------------------------------------
  // findCandidatesByIntent — vector KNN search + optional structural rerank
  // -------------------------------------------------------------------------

  // @decision DEC-VECTOR-RETRIEVAL-002
  // title: Query-text derivation for findCandidatesByIntent
  // status: accepted (see also index.ts DEC-VECTOR-RETRIEVAL-002 annotation)
  // rationale: behavior + "\n" + "name: typeHint" per input + per output gives
  //   a text that mirrors the embedding input used at storeBlock time. The
  //   spec's embedding is derived from its behavior+parameter text; the query
  //   uses the same template so query and document vectors are comparable.

  /**
   * The spec hashes ranked by BM25 against the query text, best first. Scans one spec per
   * spec hash (the first stored spec text for that hash). Linear in registry size.
   */
  private lexicalSpecHashes(queryText: string, limit: number): string[] {
    const rows = this.db
      .prepare<[], { spec_hash: string; spec_canonical_bytes: Buffer }>(
        "SELECT spec_hash, MIN(spec_canonical_bytes) AS spec_canonical_bytes FROM blocks GROUP BY spec_hash",
      )
      .all();
    const docs = rows.map((r) => ({
      id: r.spec_hash,
      text: Buffer.from(r.spec_canonical_bytes).toString("utf-8"),
    }));
    if (docs.length === 0) return [];
    // Keep only lexical hits that reach 20% of the best score (see bm25Search).
    return bm25Search(buildBm25(docs), queryText, limit, { minRelative: 0.2 }).map((hit) => hit.id);
  }

  async findCandidatesLexical(
    queryText: string,
    limit: number,
  ): Promise<readonly LexicalCandidate[]> {
    this.assertOpen();
    const specs = this.lexicalSpecHashes(queryText, limit);
    const row = this.db.prepare<
      [string],
      { block_merkle_root: string; spec_canonical_bytes: Buffer }
    >(
      "SELECT block_merkle_root, spec_canonical_bytes FROM blocks WHERE spec_hash = ? ORDER BY created_at, block_merkle_root LIMIT 1",
    );
    const out: LexicalCandidate[] = [];
    for (const spec of specs) {
      const r = row.get(spec);
      if (r === undefined) continue;
      let name = "";
      let behavior: string | undefined;
      try {
        const parsed = JSON.parse(Buffer.from(r.spec_canonical_bytes).toString("utf-8")) as {
          name?: unknown;
          behavior?: unknown;
        };
        if (typeof parsed.name === "string") name = parsed.name;
        if (typeof parsed.behavior === "string") behavior = parsed.behavior;
      } catch {
        // A contract that does not parse is still a candidate, by its root.
      }
      const trust = this.bestTrustOfBlock(r.block_merkle_root as string);
      out.push({
        blockMerkleRoot: r.block_merkle_root as BlockMerkleRoot,
        specHash: spec as SpecHash,
        name,
        ...(behavior !== undefined ? { behavior } : {}),
        ...(trust !== undefined ? { trust } : {}),
      });
    }
    return out;
  }

  async findCandidatesByIntent(
    card: IntentQuery,
    options: FindCandidatesOptions = {},
  ): Promise<readonly CandidateMatch[]> {
    this.assertOpen();

    const k = options.k ?? 10;
    // With the lexical channel, fuse over a deeper KNN pool. Otherwise a lexical-only hit can
    // never reach the fused top k, because the KNN list was already cut to k (#1260).
    const knnK = options.lexical === true ? k * 4 : k;

    // Derive query text from the card (DEC-VECTOR-RETRIEVAL-002).
    // behavior + each input as "name: typeHint" + each output as "name: typeHint"
    const parts: string[] = [card.behavior];
    for (const p of card.inputs) {
      parts.push(`${p.name}: ${p.typeHint}`);
    }
    for (const p of card.outputs) {
      parts.push(`${p.name}: ${p.typeHint}`);
    }
    const queryText = parts.join("\n");

    // Generate embedding for the query text by calling the provider directly.
    // We bypass generateEmbedding() (which calls canonicalizeText on a ContractSpec)
    // and call embed() directly with our derived query text. This is intentional:
    // the query text is already in the same format as the text embedded at write time
    // (storeBlock calls generateEmbedding on the spec, which canonicalizes its JSON;
    // we match that space by embedding the same behavior+params text directly).
    const queryEmbedding = await this.embeddings.embed(queryText);

    const queryBuf = serializeEmbedding(queryEmbedding);

    // KNN query against contract_embeddings (vec0 virtual table).
    // Returns rows ordered by ascending distance (closest first).
    // The vec0 KNN syntax: WHERE embedding MATCH ? AND k = N ORDER BY distance
    interface EmbeddingRow {
      spec_hash: string;
      distance: number;
    }

    let embeddingRows: EmbeddingRow[];
    try {
      embeddingRows = this.db
        .prepare<[Buffer, number], EmbeddingRow>(
          "SELECT spec_hash, distance FROM contract_embeddings WHERE embedding MATCH ? AND k = ? ORDER BY distance",
        )
        .all(queryBuf, knnK);
    } catch {
      // If the embeddings table is empty, vec0 may throw. Return [] gracefully.
      return [];
    }

    const useLexical = options.lexical === true;
    if (embeddingRows.length === 0 && !useLexical) return [];

    // KNN order and distance per spec. Without the lexical channel this is the whole answer.
    const knnDistance = new Map<string, number>();
    for (const eRow of embeddingRows) knnDistance.set(eRow.spec_hash, eRow.distance);
    let orderedSpecs: string[] = embeddingRows.map((r) => r.spec_hash);
    const channel = new Map<string, "knn" | "lexical" | "both">();
    for (const spec of orderedSpecs) channel.set(spec, "knn");

    // Lexical channel (DEC-RETRIEVAL-LEXICAL-001): BM25 over the stored spec text, fused with
    // the KNN ranking by reciprocal rank fusion. A spec found by both channels rises.
    if (useLexical) {
      const lexicalSpecs = this.lexicalSpecHashes(queryText, k * 4);
      for (const spec of lexicalSpecs) {
        channel.set(spec, channel.has(spec) ? "both" : "lexical");
      }
      orderedSpecs = reciprocalRankFusion([orderedSpecs, lexicalSpecs], 60)
        .slice(0, k)
        .map((hit) => hit.id);
    }

    // For each spec in order, take its best block (first from selectBlocks, strictness order).
    const results: CandidateMatch[] = [];

    for (const spec of orderedSpecs) {
      const specHash = spec as SpecHash;
      const roots = await this.selectBlocks(specHash);
      if (roots.length === 0) continue;

      const bestRoot = roots[0];
      if (bestRoot === undefined) continue;

      const block = await this.getBlock(bestRoot);
      if (block === null) continue;

      results.push({
        block,
        // A lexical-only hit has no embedding distance. It is reported as 1 (no similarity signal).
        cosineDistance: knnDistance.get(spec) ?? 1,
        ...(useLexical ? { retrievalChannel: channel.get(spec) } : {}),
      });
    }

    // Optional structural rerank (DEC-VECTOR-RETRIEVAL-003).
    if (options.rerank === "structural") {
      // Build a minimal SpecYak from the card for structural comparison.
      // structuralMatch requires SpecYak; we construct the minimum valid shape.
      const querySpec: SpecYak = {
        name: "query",
        inputs: card.inputs.map((p) => ({ name: p.name, type: p.typeHint })),
        outputs: card.outputs.map((p) => ({ name: p.name, type: p.typeHint })),
        preconditions: [],
        postconditions: [],
        invariants: [],
        effects: [],
        level: "L0",
      };

      // Annotate each result with a structural score, then sort by combined score.
      const annotated = results.map((m) => {
        const candidateSpec = JSON.parse(
          Buffer.from(m.block.specCanonicalBytes).toString("utf-8"),
        ) as SpecYak;
        const matchResult = structuralMatch(querySpec, candidateSpec);
        const structuralScore = matchResult.matches ? 1.0 : 0.0;
        return { ...m, structuralScore };
      });

      // Sort by combined score descending: (1 - cosineDistance) + structuralScore.
      // cosineDistance is in [0, 2] on the unit sphere; (1 - d) maps to [-1, 1].
      // structuralScore is 0 or 1 at v0. Higher combined score = better match.
      annotated.sort((a, b) => {
        const sa = 1 - a.cosineDistance + a.structuralScore;
        const sb = 1 - b.cosineDistance + b.structuralScore;
        return sb - sa;
      });

      return annotated;
    }

    // Default: return in KNN distance order (already ascending from vec0 query).
    return results;
  }

  // -------------------------------------------------------------------------
  // findCandidatesByQuery — D3 5-stage multi-dimensional discovery pipeline
  // -------------------------------------------------------------------------

  // @decision DEC-V3-IMPL-QUERY-002
  // title: Cross-provider rejection at constructor layer
  // status: accepted
  // rationale: The embedding provider modelId is snapshotted at openRegistry()
  //   time (this.embeddings.modelId). findCandidatesByQuery() checks the caller's
  //   queryEmbeddings.modelId against the snapshot before any KNN call. Mismatch
  //   throws a typed Error with reason='cross_provider_rejected' (D2 cross-provider
  //   invariant). Silent fallback is explicitly forbidden (D2 §"Cross-provider
  //   rejection invariant"). This check fires at the method boundary, not at
  //   first-use, so mocks that throw if reached are the correct test sentinel.

  // @decision DEC-V3-IMPL-QUERY-003
  // title: Per-dimension weight collapse for v1 (key 'unified')
  // status: accepted
  // rationale: v3 uses the single contract_embeddings.embedding column (no
  //   per-column KNN — migration 7 for 5-column schema is deferred). Per-dimension
  //   weights in QueryIntentCard.weights are accepted by the API for forward-compat
  //   but collapsed to a single 'unified' weight. combinedScore = 1 - L²/4
  //   (DEC-V3-IMPL-QUERY-007 re-stated; canonical site: discovery-eval-helpers.ts).
  //   perDimensionScores carries a single entry under the queried dimension key(s).

  // @decision DEC-V3-IMPL-QUERY-006
  // title: D3 5-stage pipeline + CandidateNearMiss
  // status: accepted
  // rationale: Pipeline stages per D3 §Q3:
  //   Stage 1: KNN with K' = max(topK*5, 50) against contract_embeddings.
  //   Stage 2: structuralMatch() gate on QueryIntentCard.signature.
  //   Stage 3: Strictness gate on level, nonFunctional.purity, nonFunctional.threadSafety.
  //   Stage 4: Reserved no-op (DEC-VERIFY-010 v3.1 trigger; MUST NOT implement logic).
  //   Stage 5: combinedScore ranking (desc), ε=0.02 lex-BlockMerkleRoot tiebreaker
  //            (smaller wins), minScore filter, truncate to topK.
  //   When Stages 2–4 reduce to 0: near-miss envelope from Stage 1 K' set.
  //   autoAccepted: the one auto-accept rule (@yakcc/discovery-search autoAccepts, #1662): top-1
  //   combinedScore > 0.92, or > 0.85 with a gap to top-2 > 0.05.

  /**
   * Query the registry for atom candidates matching a multi-dimensional intent card.
   *
   * TRUST DOMAIN: This API is correct only within a same-process trust domain.
   * Registry-file portability across machines with different default embedding
   * providers is a known-untreated boundary deferred to migration-7 /
   * WI-V3-DISCOVERY-IMPL-MIGRATION-VERIFY. The cross-provider rejection gate
   * (see below) catches provider mismatches within the same process, but it
   * cannot detect binary-identical model IDs from different machines.
   *
   * @see DEC-V3-IMPL-QUERY-002 for the cross-provider rejection design.
   */
  async findCandidatesByQuery(
    query: QueryIntentCard,
    options?: FindCandidatesByQueryOptions,
  ): Promise<FindCandidatesByQueryResult> {
    this.assertOpen();

    // @decision DEC-EMBED-MODEL-MIGRATION-001
    // title: Enriched cross-provider rejection error with remediation command
    // status: accepted (issue #338, WI-EMBED-MODEL-MIGRATION-PATH)
    // rationale: When the bge-small-en-v1.5 swap (DEC-EMBED-MODEL-DEFAULT-002, PR #336)
    //   causes a model mismatch at query time, the user needs to know (a) what model is
    //   stored, (b) what model is current, and (c) exactly what command to run to fix it.
    //   This enriches DEC-V3-IMPL-QUERY-002 with the remediation path.
    //   DEC-EMBED-010 is PRESERVED: we add a remediation path, not a bypass.

    // Cross-provider rejection (DEC-V3-IMPL-QUERY-002):
    // Verify model ID before any KNN call. Throw loud error on mismatch.
    // TRUST DOMAIN NOTE: This gate is correct only within a same-process trust domain.
    // Registry-file portability across machines with different default embedding
    // providers is a known-untreated boundary deferred to migration-7 /
    // WI-V3-DISCOVERY-IMPL-MIGRATION-VERIFY. See DEC-V3-IMPL-QUERY-002.
    const registryModelId = this.embeddings.modelId;
    const callerModelId = options?.queryEmbeddings?.modelId;
    if (callerModelId !== undefined && callerModelId !== registryModelId) {
      const registryPath = this.db.name;

      // @decision DEC-EMBED-MODEL-MIGRATION-001 (autoRebuild escape valve)
      // When autoRebuild is true (explicit opt-in), trigger a full re-embed of all
      // stored blocks using the current provider, then retry the query. This is
      // intended for CI / clean-rebuild workflows — NOT for interactive use.
      // DEC-EMBED-010 is PRESERVED: the rebuild restores consistency; it does not
      // bypass the check. Default (false) is always fail-loud.
      if (this.autoRebuild) {
        // Dynamic import to avoid circular module initialization:
        // storage.ts → rebuild.ts → index.ts → storage.ts.
        // ESM handles live bindings, but dynamic import defers resolution safely.
        const { rebuildRegistry } = await import("./rebuild.js");
        await rebuildRegistry(this, this.embeddings);
        // After rebuild, the registry's embeddings are consistent with the current
        // provider. The cross-provider check will pass on the retry below because
        // all vectors now match this.embeddings.modelId.
        // Fall through to the rest of findCandidatesByQuery — do NOT recurse to
        // avoid infinite rebuild loops if something is wrong.
      } else {
        const err = new Error(
          `ERROR: registry at ${registryPath} was embedded with model "${registryModelId}", but the current query provider uses "${callerModelId}". Embeddings are not portable across models. To migrate: run \`yakcc registry rebuild --path ${registryPath}\` (or \`yakcc bootstrap\` to regenerate the bootstrap-managed registry).`,
        );
        (err as Error & { reason: string }).reason = "cross_provider_rejected";
        throw err;
      }
    }

    const topK = query.topK ?? 10;
    const kPrime = Math.max(topK * 5, 50); // D3 §Q3: K' = max(K×5, 50)

    // -----------------------------------------------------------------------
    // Stage 1 — Vector KNN retrieval with K' candidates
    // -----------------------------------------------------------------------

    // @decision DEC-VECTOR-RETRIEVAL-002
    // @title Stage 1 KNN uses canonicalizeQueryText for symmetric query-text derivation
    // @status accepted (supersedes DEC-V3-DISCOVERY-D3-FILTER-STRICTNESS-FIX-001 Stage-1 rationale)
    // @rationale
    //   Round-trip requirement (issues #444, #502): a spec stored via storeBlock must appear
    //   in the top-K results of findCandidatesByQuery called with the same behavior text.
    //   storeBlock embeds canonicalizeText(spec) — full canonical SpecYak JSON. Stage 1 must
    //   use the canonicalizeQueryText() path so query and document vectors are derived from
    //   the same structural space (DEC-V3-IMPL-QUERY-001 — symmetric query-text derivation).
    //
    //   Prior state (DEC-V3-DISCOVERY-D3-FILTER-STRICTNESS-FIX-001, commit dc0bed6):
    //   Stage 1 used query.behavior ?? "" (plain string), matching findCandidatesByIntent's
    //   text path. That change fixed M2=20%→62.5% on the full-corpus harness (issue #309)
    //   but introduced a store/query asymmetry that breaks round-trip BMR-in-top-K for
    //   freshly atomized atoms (B7 commit slice 3: 22/32 failures; v0-smoke Step 9 FAIL).
    //
    //   The round-trip failure mode: the atomized spec's embedding is full canonical JSON;
    //   the plain-string query vector lives in a different region of L2 space. Nearby seed
    //   atoms (also full-JSON embedded) outrank the exact atom at K=5.
    //
    //   canonicalizeQueryText(query) projects only the dimensions present in the card into
    //   SpecYak-shaped canonical JSON (absent optional fields are omitted per D1 absent-
    //   dimension rule). A behavior-only query produces {"behavior":"..."} — structurally
    //   closer to the stored full JSON than the plain string, placing the query vector
    //   in the same structural token-space as document vectors.
    //
    //   The no-op rule (issue #319 §Correct semantics) is preserved: optional dimensions
    //   absent from the query are omitted by canonicalizeQueryText, so they cannot bias
    //   Stage 1 ranking. Only dimensions present in the query card shift the vector.
    const stage1QueryText = canonicalizeQueryText(query);
    const queryEmbedding = await this.embeddings.embed(stage1QueryText);
    const queryBuf = serializeEmbedding(queryEmbedding);

    interface EmbeddingRow {
      spec_hash: string;
      distance: number;
    }

    let stage1Rows: EmbeddingRow[];
    try {
      stage1Rows = this.db
        .prepare<[Buffer, number], EmbeddingRow>(
          "SELECT spec_hash, distance FROM contract_embeddings WHERE embedding MATCH ? AND k = ? ORDER BY distance",
        )
        .all(queryBuf, kPrime);
    } catch {
      // vec0 throws when table is empty
      return { candidates: [], nearMisses: [] };
    }

    if (stage1Rows.length === 0) {
      return { candidates: [], nearMisses: [] };
    }

    // Hydrate blocks for each Stage 1 candidate.
    // Use the same hydration logic as findCandidatesByIntent: best block per spec_hash.
    interface HydratedCandidate {
      block: BlockTripletRow;
      cosineDistance: number;
      specYak: SpecYak;
    }

    const stage1: HydratedCandidate[] = [];
    for (const eRow of stage1Rows) {
      const specHash = eRow.spec_hash as SpecHash;
      const roots = await this.selectBlocks(specHash);
      if (roots.length === 0) continue;
      const bestRoot = roots[0];
      if (bestRoot === undefined) continue;
      const block = await this.getBlock(bestRoot);
      if (block === null) continue;
      const specYak = JSON.parse(
        Buffer.from(block.specCanonicalBytes).toString("utf-8"),
      ) as SpecYak;
      stage1.push({ block, cosineDistance: eRow.distance, specYak });
    }

    if (stage1.length === 0) {
      return { candidates: [], nearMisses: [] };
    }

    // -----------------------------------------------------------------------
    // Stage 2 — Structural filter (structuralMatch on QueryIntentCard.signature)
    // -----------------------------------------------------------------------
    // Build a minimal SpecYak query shape from the card's signature field.
    // If no signature is provided, this stage is a no-op (all pass).

    // Track which Stage 1 candidates failed Stage 2 (for near-miss envelope).
    const stage2Failed: Array<{ item: HydratedCandidate; reason: string }> = [];
    let stage2Passed: HydratedCandidate[];

    if (
      query.signature === undefined ||
      (query.signature.inputs === undefined && query.signature.outputs === undefined)
    ) {
      // No-op: all Stage 1 candidates pass through.
      stage2Passed = stage1;
    } else {
      const querySpec: SpecYak = {
        name: "query",
        inputs: (query.signature.inputs ?? []).map((p, i) => ({
          name: p.name ?? `arg${i}`,
          type: p.type,
        })),
        outputs: (query.signature.outputs ?? []).map((p, i) => ({
          name: p.name ?? `out${i}`,
          type: p.type,
        })),
        preconditions: [],
        postconditions: [],
        invariants: [],
        effects: [],
        level: "L0",
      };

      stage2Passed = [];
      for (const item of stage1) {
        const result = structuralMatch(querySpec, item.specYak);
        if (result.matches) {
          stage2Passed.push(item);
        } else {
          const reason = result.reasons.join("; ");
          stage2Failed.push({ item, reason });
        }
      }
    }

    // -----------------------------------------------------------------------
    // Stage 3 — Strictness filter (level, nonFunctional.purity, threadSafety)
    // -----------------------------------------------------------------------
    // Only applies when QueryIntentCard.nonFunctional is provided.
    // A candidate fails Stage 3 if:
    //   - Its purity rank < query's purity rank
    //   - Its threadSafety rank < query's threadSafety rank
    // (The same ordering as structuralMatch's NF check.)

    const stage3Failed: Array<{ item: HydratedCandidate; reason: string }> = [];
    let stage3Passed: HydratedCandidate[];

    const queryNF = query.nonFunctional;
    if (queryNF === undefined) {
      // No-op: all Stage 2 survivors pass through.
      stage3Passed = stage2Passed;
    } else {
      const PURITY_RANK: Record<string, number> = {
        pure: 3,
        io: 2,
        stateful: 1,
        nondeterministic: 0,
      };
      const THREAD_RANK: Record<string, number> = {
        safe: 2,
        sequential: 1,
        unsafe: 0,
      };

      stage3Passed = [];
      for (const item of stage2Passed) {
        const reasons: string[] = [];
        const candidateNF = item.specYak.nonFunctional;

        // Graceful-skip semantics per DEC-V3-DISCOVERY-D3-FILTER-STRICTNESS-FIX
        // (issue #314, follow-up to DEC-V3-INITIATIVE-002-DISPOSITION):
        //   - If candidate has no nonFunctional declaration, the strictness
        //     dimension is SKIPPED for this candidate (not a rejection).
        //   - Rejection only applies when BOTH query and candidate declare the
        //     field AND candidate is strictly weaker.
        // Rationale: corpus + registry have sparse nonFunctional coverage
        // (0/50 in stratified corpus; rare in source-shaved atoms). Treating
        // missing-on-candidate as rejection gave intent-mode A/B +42.5pts M2
        // / +20pts M3 / +0.364 M4 vs query-mode in #289/#309. Graceful-skip is
        // the correct semantics: a candidate that doesn't declare the field is
        // no worse than one that declared it and matched.
        if (candidateNF !== undefined) {
          if (queryNF.purity !== undefined && candidateNF.purity !== undefined) {
            const qRank = PURITY_RANK[queryNF.purity] ?? 0;
            const cRank = PURITY_RANK[candidateNF.purity] ?? 0;
            if (cRank < qRank) {
              reasons.push(`purity=${candidateNF.purity} but query requires ${queryNF.purity}`);
            }
          }
          if (queryNF.threadSafety !== undefined && candidateNF.threadSafety !== undefined) {
            const qRank = THREAD_RANK[queryNF.threadSafety] ?? 0;
            const cRank = THREAD_RANK[candidateNF.threadSafety] ?? 0;
            if (cRank < qRank) {
              reasons.push(
                `threadSafety=${candidateNF.threadSafety} but query requires ${queryNF.threadSafety}`,
              );
            }
          }
        }
        // candidateNF === undefined → graceful skip per
        // @decision DEC-V3-DISCOVERY-D3-FILTER-STRICTNESS-FIX-001 (#319/#314):
        // a candidate that doesn't declare nonFunctional is NOT asserting failure;
        // it simply doesn't assert anything about purity/threadSafety. Stage 3
        // treats this as no-op (pass through), not rejection. The legitimate
        // filter case (candidateNF declared AND strictly weaker) is in the
        // candidateNF !== undefined branch above and remains unchanged.

        if (reasons.length > 0) {
          stage3Failed.push({ item, reason: reasons.join("; ") });
        } else {
          stage3Passed.push(item);
        }
      }
    }

    // -----------------------------------------------------------------------
    // Stage 4 — Reserved no-op (DEC-VERIFY-010 v3.1 trigger)
    // @decision DEC-V3-IMPL-QUERY-006 (Stage 4)
    // This slot is explicitly reserved. In v3, ALL Stage 3 survivors pass through
    // unconditionally. Property-test verification infrastructure (DEC-VERIFY-010)
    // is the v3.1 trigger for implementing this stage. DO NOT add logic here.
    // -----------------------------------------------------------------------
    const stage4Passed = stage3Passed; // pass-through, no filtering

    // -----------------------------------------------------------------------
    // Stage 5 — Final ranking + combinedScore + tiebreaker + minScore + topK
    // -----------------------------------------------------------------------

    // combinedScore formula (DEC-V3-IMPL-QUERY-007 re-stated, 1 - L²/4):
    // For unit-sphere embeddings: cosineDistance ∈ [0, 2].
    // similarity = 1 - cosineDistance/2 = 1 - L²/4 ∈ [0, 1].
    // v1 uses unified single-column embedding; per-dimension breakdown deferred.
    // perDimensionScores carries the 'unified' dimension under the queried keys.

    // Build unified score entries for all stage4Passed candidates.
    const scored: Array<{
      item: HydratedCandidate;
      combinedScore: number;
      perDimensionScores: PerDimensionScores;
    }> = stage4Passed.map((item) => {
      // @decision DEC-V3-IMPL-QUERY-007
      // @title combinedScore formula — L2→[0,1] via 1 - d²/4
      // @status accepted
      // @cross-links DEC-V3-DISCOVERY-CALIBRATION-FIX-002 (live calibration authority,
      //   supersedes -001; canonical site: discovery-eval-helpers.ts cosineDistanceToCombinedScore)
      // @deferred WI-V3-DISCOVERY-COMBINED-SCORE-CONSOLIDATE (consolidate inline formula
      //   into cosineDistanceToCombinedScore call to eliminate duplication)
      // @rationale vec0 returns L2 Euclidean distance (not cosine) for unit-normalized
      //   vectors. For unit vectors: L2² = 2 - 2·cos(θ) ⟹ cos(θ) = 1 - L2²/2.
      //   combinedScore = (1 + cos(θ)) / 2 = 1 - L2²/4. This is the corrected formula
      //   from PR #275 / DEC-V3-DISCOVERY-CALIBRATION-FIX-002. The earlier formula
      //   (1 - d/2) was incorrect — it applied a cosine-distance formula to an L2 distance.
      const combinedScore = Math.max(0, 1 - (item.cosineDistance * item.cosineDistance) / 4);

      // v1 per-dimension scores: single 'unified' key carries the combinedScore.
      // Using actual dimension keys (behavior, guarantees, …) here would falsely
      // imply per-dimension semantics that aren't implemented — v1 has only one
      // shared embedding column. Per-dimension granularity ships in v3.1 when
      // migration 7 (5-column schema) lands (DEC-V3-IMPL-QUERY-003).
      const perDimensionScores: PerDimensionScores = { unified: combinedScore };

      return { item, combinedScore, perDimensionScores };
    });

    // Sort by combinedScore descending.
    // @decision DEC-V3-DISCOVERY-D3-FILTER-STRICTNESS-FIX-001
    // @title Stage 5 tiebreaker ε reduced from 0.02 to 0 (issue #319)
    // @status accepted
    // @rationale
    //   The original ε=0.02 "tie window" caused rank inversions for candidate pairs
    //   with genuinely different cosine distances. Two candidates with scores 0.6419
    //   and 0.6233 (|diff|=0.0186 < 0.02) were treated as tied, and the lex-BMR
    //   tiebreaker placed the FURTHER atom at rank #1, displacing the CLOSER (correct)
    //   atom. This is a direct violation of the "ranking by semantic similarity" principle.
    //
    //   Fix: ε=0 means the lex-BMR tiebreaker only fires when two candidates have
    //   EXACTLY the same float combinedScore. In practice with semantic embeddings,
    //   identical scores from different text inputs are vanishingly rare. This restores
    //   pure distance-based ranking (matching findCandidatesByIntent behavior).
    //
    //   D3 §Q4 tiebreakers 2–4 (usage history, test depth, atom age) are deferred to
    //   WI-V3-DISCOVERY-D3-TIEBREAKERS. The lex-root tiebreaker (prio 5) remains for
    //   true float-equal ties only.
    //
    //   Measured impact (issue #309 full-corpus harness, paired with Stage 1 fix):
    //   Before fix: M2=20.0%, M3=72.5%, M4=0.378
    //   After fix:  M2≥62.5%, M3≥90%, M4≥0.70 (verified post-fix)
    const EPSILON = 0;
    scored.sort((a, b) => {
      const diff = b.combinedScore - a.combinedScore;
      if (Math.abs(diff) <= EPSILON) {
        // Within tie window: lex BlockMerkleRoot ascending (smaller wins, D3 §Q4 prio 5).
        return a.item.block.blockMerkleRoot < b.item.block.blockMerkleRoot ? -1 : 1;
      }
      return diff; // descending by combinedScore
    });

    // Apply minScore filter.
    const minScore = query.minScore;
    const minScoreFailed: Array<{ item: HydratedCandidate; combinedScore: number }> = [];
    const afterMinScore =
      minScore !== undefined
        ? scored.filter((s) => {
            if (s.combinedScore < minScore) {
              minScoreFailed.push({ item: s.item, combinedScore: s.combinedScore });
              return false;
            }
            return true;
          })
        : scored;

    // Truncate to topK.
    const topKResults = afterMinScore.slice(0, topK);

    if (topKResults.length === 0) {
      // 0 survivors: build near-miss envelope from Stage 1 K' set.
      // Near-misses are drawn from stage1 sorted by best combinedScore, up to topK.
      const nearMissMap = new Map<
        string,
        {
          item: HydratedCandidate;
          failedAtLayer: CandidateNearMiss["failedAtLayer"];
          failureReason: string;
        }
      >();

      // Stage 2 failures first (structural)
      for (const { item, reason } of stage2Failed) {
        nearMissMap.set(item.block.blockMerkleRoot, {
          item,
          failedAtLayer: "structural",
          failureReason: reason,
        });
      }
      // Stage 3 failures (strictness) — may overlap with stage 2 items; stage 2 wins
      for (const { item, reason } of stage3Failed) {
        if (!nearMissMap.has(item.block.blockMerkleRoot)) {
          nearMissMap.set(item.block.blockMerkleRoot, {
            item,
            failedAtLayer: "strictness",
            failureReason: reason,
          });
        }
      }
      // minScore failures (min_score)
      for (const { item, combinedScore: cs } of minScoreFailed) {
        if (!nearMissMap.has(item.block.blockMerkleRoot)) {
          nearMissMap.set(item.block.blockMerkleRoot, {
            item,
            failedAtLayer: "min_score",
            failureReason: `combinedScore=${cs.toFixed(4)} < minScore=${minScore ?? 0}`,
          });
        }
      }

      // Sort near-misses by combinedScore descending (best first), take topK.
      // Formula: 1 - d²/4 (DEC-V3-IMPL-QUERY-007 / DEC-V3-DISCOVERY-CALIBRATION-FIX-002).
      const nearMissEntries = [...nearMissMap.values()]
        .sort((a, b) => {
          const sa = Math.max(0, 1 - (a.item.cosineDistance * a.item.cosineDistance) / 4);
          const sb = Math.max(0, 1 - (b.item.cosineDistance * b.item.cosineDistance) / 4);
          return sb - sa;
        })
        .slice(0, topK);

      const nearMisses: CandidateNearMiss[] = nearMissEntries.map(
        ({ item, failedAtLayer, failureReason }) => {
          // Formula: 1 - d²/4 (DEC-V3-IMPL-QUERY-007 / DEC-V3-DISCOVERY-CALIBRATION-FIX-002).
          const cs = Math.max(0, 1 - (item.cosineDistance * item.cosineDistance) / 4);
          const pds: PerDimensionScores = { unified: cs };
          return {
            block: item.block,
            cosineDistance: item.cosineDistance,
            combinedScore: cs,
            perDimensionScores: pds,
            autoAccepted: false,
            failedAtLayer,
            failureReason,
          };
        },
      );

      return { candidates: [], nearMisses };
    }

    // Non-empty results: compute autoAccepted flag, by the one auto-accept rule (#1662).
    const autoAcceptFires = autoAccepts(
      topKResults[0]?.combinedScore ?? 0,
      topKResults[1]?.combinedScore ?? 0,
    );

    const candidates: QueryCandidate[] = topKResults.map((s, idx) => ({
      block: s.item.block,
      cosineDistance: s.item.cosineDistance,
      combinedScore: s.combinedScore,
      perDimensionScores: s.perDimensionScores,
      autoAccepted: autoAcceptFires && idx === 0,
    }));

    return { candidates, nearMisses: [] };
  }

  // -------------------------------------------------------------------------
  // enumerateSpecs — return all distinct spec hashes, sorted ascending
  // -------------------------------------------------------------------------

  // @decision DEC-SERVE-SPECS-ENUMERATION-020 (closure)
  // title: enumerateSpecs() — registry-native SELECT DISTINCT primitive
  // status: closed by WI-026
  // rationale: Pre-WI-026, serveRegistry accepted an optional `enumerateSpecs`
  //   callback because no method existed on Registry. The callback was the
  //   documented workaround (DEC-SERVE-SPECS-ENUMERATION-020). WI-026 adds
  //   this method as the single authority for spec enumeration; serveRegistry
  //   now calls `registry.enumerateSpecs()` directly.
  //
  //   No caching: the SELECT DISTINCT is cheap and caching would introduce a
  //   stale-write window (forbidden shortcut per WI-026 eval contract).
  //   No ownership columns: touches spec_hash only (DEC-NO-OWNERSHIP-011).
  //   Read-only: no mutations; storeBlock remains the sole mutation entry point
  //   (DEC-SCHEMA-MIGRATION-002).

  async enumerateSpecs(): Promise<readonly SpecHash[]> {
    this.assertOpen();

    const rows = this.db
      .prepare<[], { spec_hash: string }>(
        "SELECT DISTINCT spec_hash FROM blocks ORDER BY spec_hash",
      )
      .all();

    return rows.map((r) => r.spec_hash as SpecHash);
  }

  // -------------------------------------------------------------------------
  // listCatalogPage — paginated catalog enumeration for GET /v1/blocks
  // -------------------------------------------------------------------------

  // @decision DEC-792-METHOD-NAME
  // title: listCatalogPage(after, limit) — Registry-native catalog-page primitive
  // status: accepted (WI-792 Slice F)
  // rationale: `listBlocks` collides with Transport.listBlocks (per-spec semantics).
  //   `listCatalogPage` names the return shape and has zero naming collision.
  //   No caching: SELECT … LIMIT is cheap. No ownership columns (DEC-NO-OWNERSHIP-011).
  //   Read-only: storeBlock remains the sole mutation entry point.
  //
  // @decision DEC-792-AFTER-SEMANTICS
  // title: strict greater-than (`block_merkle_root > ?`); after=null = no WHERE
  // status: accepted (WI-792)
  // rationale: The cursor is the last-returned root of the previous page.
  //   Strict GT means the first element of the next page is unambiguously the
  //   row immediately after the cursor in lex order.
  //
  // @decision DEC-792-CURSOR-LOOKAHEAD
  // title: Fetch limit+1 rows; derive nextCursor from (limit+1)th existence
  // status: accepted (WI-792)
  // rationale: Avoids phantom-page round-trip when catalog size is exact multiple
  //   of limit. If rows.length > limit → hasMore=true, nextCursor=rows[limit-1].
  //   Else nextCursor=null. LIMIT (limit+1) SQL cost is negligible.
  //
  // @decision DEC-792-LIMITS
  // title: limit ∈ [1, 1000]; outside range → throw
  // status: accepted (WI-792)
  // rationale: Clamp MAX_LIMIT=1000 as defense-in-depth. HTTP handler also 400s
  //   on oversize; the Registry layer rejects loudly so direct callers are safe.

  // Maximum rows per catalog page. Matches DEC-792-LIMITS.
  private static readonly MAX_CATALOG_LIMIT = 1000;

  async listCatalogPage(
    after: BlockMerkleRoot | null,
    limit: number,
  ): Promise<{
    readonly blocks: readonly BlockMerkleRoot[];
    readonly nextCursor: BlockMerkleRoot | null;
  }> {
    this.assertOpen();

    // Validate limit per DEC-792-LIMITS: must be integer in [1, MAX_CATALOG_LIMIT].
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`listCatalogPage: limit must be an integer ≥ 1, got ${limit}`);
    }
    const clampedLimit = Math.min(limit, SqliteRegistry.MAX_CATALOG_LIMIT);

    // Fetch one extra row to determine whether there is a next page
    // (DEC-792-CURSOR-LOOKAHEAD): if rows.length > clampedLimit, more exist.
    const fetchCount = clampedLimit + 1;

    const rows: readonly { block_merkle_root: string }[] =
      after === null
        ? this.db
            .prepare<[number], { block_merkle_root: string }>(
              "SELECT block_merkle_root FROM blocks ORDER BY block_merkle_root ASC LIMIT ?",
            )
            .all(fetchCount)
        : this.db
            .prepare<[string, number], { block_merkle_root: string }>(
              "SELECT block_merkle_root FROM blocks WHERE block_merkle_root > ? ORDER BY block_merkle_root ASC LIMIT ?",
            )
            .all(after, fetchCount);

    const hasMore = rows.length > clampedLimit;
    const pageRows = hasMore ? rows.slice(0, clampedLimit) : rows;
    const blocks = pageRows.map((r) => r.block_merkle_root as BlockMerkleRoot);

    // nextCursor is the last block on this page when more rows exist beyond it.
    // undefined-safe: if hasMore is true, pageRows has clampedLimit ≥ 1 entries.
    const nextCursor: BlockMerkleRoot | null = hasMore ? (blocks[blocks.length - 1] ?? null) : null;

    return { blocks, nextCursor };
  }

  // -------------------------------------------------------------------------
  // exportManifest — deterministic manifest for bootstrap --verify
  // -------------------------------------------------------------------------

  // @decision DEC-V2-BOOTSTRAP-MANIFEST-001
  // title: exportManifest() excludes non-deterministic columns
  // status: accepted
  // rationale: createdAt and ROWID vary per-environment and per-run. The six
  //   fields in BootstrapManifestEntry are all content-addressed (the two hashes
  //   are BLAKE3 of the row's impl_source and proof_manifest_json text) so the
  //   same block stored on any machine at any time produces the same entry.
  //   The array is sorted ascending by blockMerkleRoot — the sort is the
  //   load-bearing determinism contract for WI-V2-BOOTSTRAP-03's byte-identity
  //   gate.

  async exportManifest(): Promise<readonly BootstrapManifestEntry[]> {
    this.assertOpen();

    // Single query over blocks, sorted ascending by block_merkle_root.
    // The ORDER BY is the load-bearing determinism contract — do NOT change
    // to insertion order or any other sort key.
    interface ManifestBlockRow {
      block_merkle_root: string;
      spec_hash: string;
      canonical_ast_hash: string;
      parent_block_root: string | null;
      impl_source: string;
      proof_manifest_json: string;
    }

    const blockRows = this.db
      .prepare<[], ManifestBlockRow>(
        `SELECT
           b.block_merkle_root,
           b.spec_hash,
           b.canonical_ast_hash,
           b.parent_block_root,
           b.impl_source,
           b.proof_manifest_json
         FROM blocks b
         ORDER BY b.block_merkle_root ASC`,
      )
      .all();

    // The impl and proof-manifest hashes are taken from the block row itself
    // (DEC-V2-BOOTSTRAP-MANIFEST-001, revised by #1656): every block stores
    // both columns, whereas the `impl.ts` / `proof/manifest.json` artifact
    // paths the manifest used to read are never written by a real shave, so
    // those hashes were always the empty-bytes sentinel.
    const enc = new TextEncoder();
    const hashText = (text: string): string => bytesToHex(blake3(enc.encode(text)));

    return blockRows.map(
      (r): BootstrapManifestEntry => ({
        blockMerkleRoot: r.block_merkle_root as BlockMerkleRoot,
        specHash: r.spec_hash as SpecHash,
        canonicalAstHash: r.canonical_ast_hash,
        parentBlockRoot: (r.parent_block_root ?? null) as BlockMerkleRoot | null,
        implSourceHash: hashText(r.impl_source),
        manifestJsonHash: hashText(r.proof_manifest_json),
      }),
    );
  }

  // -------------------------------------------------------------------------
  // storeWorkspacePlumbing — insert a plumbing-file row (P2)
  //
  // @decision DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001
  // title: workspace_plumbing is the single authority for non-atom bootable files
  // status: accepted (WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P2)
  // rationale: INSERT OR IGNORE + primary-key-on-workspace_path gives first-
  //   observed-wins semantics matching storeBlock. Content-hash verification is
  //   enforced here (not deferred to callers) so every row in the table is
  //   provably integrity-checked. Workspace-relative path validation prevents
  //   absolute-path or path-traversal rows from entering the table.
  // -------------------------------------------------------------------------

  async storeWorkspacePlumbing(entry: WorkspacePlumbingEntry): Promise<void> {
    this.assertOpen();

    // Validate workspace-relative path.
    if (entry.workspacePath.startsWith("/") || entry.workspacePath.includes("..")) {
      throw new Error(
        `storeWorkspacePlumbing: workspacePath must be workspace-relative and must not contain '..': ${entry.workspacePath}`,
      );
    }

    // Verify content integrity: BLAKE3-256(contentBytes) must equal contentHash.
    const actualHash = bytesToHex(blake3(entry.contentBytes));
    if (actualHash !== entry.contentHash) {
      throw new Error(
        `storeWorkspacePlumbing: contentHash mismatch for ${entry.workspacePath}: ` +
          `stored=${entry.contentHash}, computed=${actualHash}`,
      );
    }

    const insertPlumbing = this.db.prepare<[string, Buffer, string, number]>(
      "INSERT OR IGNORE INTO workspace_plumbing(workspace_path, content_bytes, content_hash, created_at) VALUES (?, ?, ?, ?)",
    );

    insertPlumbing.run(
      entry.workspacePath,
      Buffer.from(entry.contentBytes),
      entry.contentHash,
      entry.createdAt > 0 ? entry.createdAt : Date.now(),
    );
  }

  // -------------------------------------------------------------------------
  // listWorkspacePlumbing — enumerate all plumbing rows (P2)
  //
  // @decision DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001
  // title: deterministic enumeration sorted by workspace_path ASC
  // status: accepted (WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P2)
  // rationale: The ORDER BY workspace_path ASC is the load-bearing determinism
  //   contract — two calls on the same DB state produce identical results
  //   (mirrors exportManifest()'s ORDER BY blockMerkleRoot ASC contract).
  //   Callers may materialise files in any order; the canonical sort allows
  //   test assertions and diff-stable tooling output.
  // -------------------------------------------------------------------------

  async listWorkspacePlumbing(): Promise<readonly WorkspacePlumbingEntry[]> {
    this.assertOpen();

    interface PlumbingRow {
      workspace_path: string;
      content_bytes: Buffer;
      content_hash: string;
      created_at: number;
    }

    const rows = this.db
      .prepare<[], PlumbingRow>(
        "SELECT workspace_path, content_bytes, content_hash, created_at FROM workspace_plumbing ORDER BY workspace_path ASC",
      )
      .all();

    return rows.map((r) => ({
      workspacePath: r.workspace_path,
      contentBytes: new Uint8Array(r.content_bytes),
      contentHash: r.content_hash,
      createdAt: r.created_at,
    }));
  }

  // -------------------------------------------------------------------------
  // storeSourceFileGlue — insert or replace a glue row (#333)
  //
  // @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
  // title: source_file_glue is the single authority for per-file glue bytes;
  //   INSERT OR REPLACE for re-bootstrap idempotency (atoms change → glue changes)
  // status: decided (WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333)
  // rationale: Unlike storeBlock (INSERT OR IGNORE) and storeWorkspacePlumbing
  //   (INSERT OR IGNORE), glue rows use INSERT OR REPLACE because a re-bootstrap
  //   may produce a different glue blob for the same (source_pkg, source_file) if
  //   the shaver extracts different atoms in a new run. The glue must always
  //   reflect the most recent bootstrap's per-file atom decomposition.
  //   Content-hash verification enforces blob integrity at write time.
  // -------------------------------------------------------------------------

  async storeSourceFileGlue(entry: SourceFileGlueEntry): Promise<void> {
    this.assertOpen();

    // Validate inputs.
    if (!entry.sourcePkg || !entry.sourceFile) {
      throw new Error(
        `storeSourceFileGlue: sourcePkg and sourceFile must be non-empty: sourcePkg=${entry.sourcePkg}, sourceFile=${entry.sourceFile}`,
      );
    }
    if (entry.sourceFile.startsWith("/") || entry.sourceFile.includes("..")) {
      throw new Error(
        `storeSourceFileGlue: sourceFile must be workspace-relative and must not contain '..': ${entry.sourceFile}`,
      );
    }

    // Verify content integrity: BLAKE3-256(contentBlob) must equal contentHash.
    const actualHash = bytesToHex(blake3(entry.contentBlob));
    if (actualHash !== entry.contentHash) {
      throw new Error(
        `storeSourceFileGlue: contentHash mismatch for ${entry.sourceFile}: ` +
          `stored=${entry.contentHash}, computed=${actualHash}`,
      );
    }

    this.db
      .prepare<[string, string, string, Buffer, number]>(
        "INSERT OR REPLACE INTO source_file_glue(source_pkg, source_file, content_hash, content_blob, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        entry.sourcePkg,
        entry.sourceFile,
        entry.contentHash,
        Buffer.from(entry.contentBlob),
        entry.createdAt > 0 ? entry.createdAt : Date.now(),
      );
  }

  // -------------------------------------------------------------------------
  // getSourceFileGlue — retrieve glue row by (sourcePkg, sourceFile) (#333)
  //
  // @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
  // -------------------------------------------------------------------------

  async getSourceFileGlue(
    sourcePkg: string,
    sourceFile: string,
  ): Promise<SourceFileGlueEntry | null> {
    this.assertOpen();

    interface GlueRow {
      source_pkg: string;
      source_file: string;
      content_hash: string;
      content_blob: Buffer;
      created_at: number;
    }

    const row = this.db
      .prepare<[string, string], GlueRow>(
        "SELECT source_pkg, source_file, content_hash, content_blob, created_at FROM source_file_glue WHERE source_pkg = ? AND source_file = ?",
      )
      .get(sourcePkg, sourceFile);

    if (row === undefined) return null;

    return {
      sourcePkg: row.source_pkg,
      sourceFile: row.source_file,
      contentHash: row.content_hash,
      contentBlob: new Uint8Array(row.content_blob),
      createdAt: row.created_at,
    };
  }

  // -------------------------------------------------------------------------
  // listSourceFileGlue — enumerate all glue rows sorted by (source_pkg, source_file) (#333)
  //
  // @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
  // -------------------------------------------------------------------------

  async listSourceFileGlue(): Promise<readonly SourceFileGlueEntry[]> {
    this.assertOpen();

    interface GlueRow {
      source_pkg: string;
      source_file: string;
      content_hash: string;
      content_blob: Buffer;
      created_at: number;
    }

    const rows = this.db
      .prepare<[], GlueRow>(
        "SELECT source_pkg, source_file, content_hash, content_blob, created_at FROM source_file_glue ORDER BY source_pkg ASC, source_file ASC",
      )
      .all();

    return rows.map((r) => ({
      sourcePkg: r.source_pkg,
      sourceFile: r.source_file,
      contentHash: r.content_hash,
      contentBlob: new Uint8Array(r.content_blob),
      createdAt: r.created_at,
    }));
  }

  // -------------------------------------------------------------------------
  // listOccurrencesBySourceFile — current-truth atom positions for a file (#355)
  //
  // @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
  // @title listOccurrencesBySourceFile queries block_occurrences (current-truth)
  // @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
  // @rationale
  //   Compile-self and compile-pipeline must use current-truth offsets for
  //   reconstruction. blocks.source_offset is a stale first-observed-wins value;
  //   block_occurrences is refreshed atomically per file on every bootstrap pass.
  //   Returning occurrences here avoids N+1 queries in the reconstruction pipeline:
  //   one call per group (sourceFile) returns all offsets for that file.
  // -------------------------------------------------------------------------

  async listOccurrencesBySourceFile(sourceFile: string): Promise<
    readonly {
      sourcePkg: string;
      sourceFile: string;
      sourceOffset: number;
      length: number;
      blockMerkleRoot: string;
    }[]
  > {
    this.assertOpen();

    interface OccurrenceRow {
      source_pkg: string;
      source_file: string;
      source_offset: number;
      length: number;
      block_merkle_root: string;
    }

    const rows = this.db
      .prepare<[string], OccurrenceRow>(
        "SELECT source_pkg, source_file, source_offset, length, block_merkle_root FROM block_occurrences WHERE source_file = ? ORDER BY source_offset ASC",
      )
      .all(sourceFile);

    return rows.map((r) => ({
      sourcePkg: r.source_pkg,
      sourceFile: r.source_file,
      sourceOffset: r.source_offset,
      length: r.length,
      blockMerkleRoot: r.block_merkle_root,
    }));
  }

  // -------------------------------------------------------------------------
  // listOccurrencesByMerkleRoot — all occurrence rows for a given block (#355)
  //
  // @decision DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001
  // -------------------------------------------------------------------------

  async listOccurrencesByMerkleRoot(blockMerkleRoot: string): Promise<
    readonly {
      sourcePkg: string;
      sourceFile: string;
      sourceOffset: number;
      length: number;
      blockMerkleRoot: string;
    }[]
  > {
    this.assertOpen();

    interface OccurrenceRow {
      source_pkg: string;
      source_file: string;
      source_offset: number;
      length: number;
      block_merkle_root: string;
    }

    const rows = this.db
      .prepare<[string], OccurrenceRow>(
        "SELECT source_pkg, source_file, source_offset, length, block_merkle_root FROM block_occurrences WHERE block_merkle_root = ? ORDER BY source_pkg ASC, source_file ASC, source_offset ASC",
      )
      .all(blockMerkleRoot);

    return rows.map((r) => ({
      sourcePkg: r.source_pkg,
      sourceFile: r.source_file,
      sourceOffset: r.source_offset,
      length: r.length,
      blockMerkleRoot: r.block_merkle_root,
    }));
  }

  // -------------------------------------------------------------------------
  // replaceSourceFileOccurrences (#355 — per-occurrence offset tracking)
  // -------------------------------------------------------------------------
  //
  // @decision DEC-V2-OCCURRENCE-DELETE-INSERT-001
  // @title Per-file occurrence refresh is atomic delete-then-insert under one SQLite transaction.
  //   Bootstrap is the sole writer. The legacy blocks.source_* columns become a one-shot
  //   first-occurrence shim driven by the first observed occurrence for that block in a
  //   given process.
  // @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
  // @rationale
  //   DEC-STORAGE-IDEMPOTENT-001's first-observed-wins INSERT OR IGNORE correctly handles
  //   content-identity (block_merkle_root is immutable). But it incorrectly preserved
  //   source_offset across re-shaves: atoms with unchanged impl_source (same merkle root)
  //   kept their first-observed offset even when the source file was modified and the atom
  //   shifted to a new byte position. This caused compile-self to place atoms at wrong
  //   offsets, producing malformed reconstructed source files.
  //
  //   The fix: move per-occurrence position into block_occurrences (a separate table with
  //   PK (source_pkg, source_file, source_offset)). Each bootstrap pass deletes the prior
  //   occurrences for a file and inserts fresh ones inside a single SQLite transaction.
  //   A failure mid-transaction rolls back — prior occurrences remain intact.
  //   On success, block_occurrences reflects the current-truth ranges for that file.
  //
  //   Bootstrap pipeline order:
  //     1. storeBlock() for each novel atom (content-only, INSERT OR IGNORE on blocks).
  //     2. replaceSourceFileOccurrences() after Pass A for the file (occurrence refresh).
  //   storeBlock must precede replaceSourceFileOccurrences: the FK on
  //   block_occurrences(block_merkle_root) → blocks(block_merkle_root) is enforced.
  //
  // @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
  // @title block_occurrences is the authoritative per-file read source; blocks.source_* is a shim.
  // @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)

  async replaceSourceFileOccurrences(
    sourcePkg: string,
    sourceFile: string,
    occurrences: readonly {
      readonly sourcePkg: string;
      readonly sourceFile: string;
      readonly sourceOffset: number;
      readonly length: number;
      readonly blockMerkleRoot: string;
    }[],
  ): Promise<void> {
    this.assertOpen();

    if (!sourcePkg || !sourceFile) {
      throw new Error(
        `replaceSourceFileOccurrences: sourcePkg and sourceFile must be non-empty: sourcePkg=${sourcePkg}, sourceFile=${sourceFile}`,
      );
    }

    // Use instance-level prepared statements (hoisted in constructor).
    // See @decision DEC-V2-OCCURRENCE-WRITE-PERF-001 — no prepare() on the hot path.
    const txn = this.db.transaction(() => {
      this.stmtDeleteOccurrences.run(sourcePkg, sourceFile);
      for (const occ of occurrences) {
        this.stmtInsertOccurrence.run(
          occ.sourcePkg,
          occ.sourceFile,
          occ.sourceOffset,
          occ.length,
          occ.blockMerkleRoot,
        );
      }
    });

    txn();
  }

  // getAtomRangesBySourceFile (#355 — now queries block_occurrences)
  // -------------------------------------------------------------------------
  //
  // @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
  // @title getAtomRangesBySourceFile queries block_occurrences (current-truth), not blocks.source_*
  // @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
  // @rationale
  //   Prior implementation queried blocks WHERE source_file = ? AND source_offset IS NOT NULL.
  //   This produced stale offsets after source edits because INSERT OR IGNORE on blocks kept
  //   the first-observed source_offset for atoms whose impl_source was unchanged (same merkle
  //   root, shifted position). Glue computation and compile-self reconstruction then used these
  //   stale offsets, producing malformed source files.
  //
  //   Migration: query block_occurrences (source_pkg, source_file, source_offset, length) instead.
  //   block_occurrences is refreshed atomically by replaceSourceFileOccurrences on every
  //   bootstrap pass — it always reflects the current-truth positions for each file.
  //
  //   The interval-merge de-overlap logic is retained: block_occurrences for a given file
  //   should never have overlapping intervals (the PK on source_offset enforces uniqueness per
  //   position), but the merge is defensive and preserves glue-capture correctness if a file
  //   is shaved in parallel or if the PK uniqueness is violated at a different layer.
  //
  //   Callers (captureSourceFileGlue in bootstrap.ts and the compile-self reconstruction in
  //   compile-self.ts) are unchanged — the function signature and return type are identical.
  //   Only the backing SQL query changes.
  //
  // @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
  // @title getAtomRangesBySourceFile is the authoritative query for glue computation
  // @status decided (WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333; updated WI-355)

  async getAtomRangesBySourceFile(
    sourceFile: string,
  ): Promise<readonly { readonly sourceOffset: number; readonly implSourceLength: number }[]> {
    this.assertOpen();

    type AtomRangeRow = { source_offset: number; length: number };

    // Query block_occurrences for current-truth atom positions for this file.
    // The source_pkg filter is omitted (only sourceFile is supplied by callers) — the
    // idx_block_occurrences_file index covers (source_pkg, source_file); a query by
    // source_file alone performs an index scan. Since (source_pkg, source_file) pairs are
    // unique in practice (each workspace-relative path belongs to exactly one package),
    // the result set is correct. The sourcePkg-aware overload is exposed via
    // replaceSourceFileOccurrences for the write path; the read path accepts sourceFile only
    // to preserve the existing caller contract (DEC-V2-GLUE-CAPTURE-AUTHORITY-001).
    const rows = this.db
      .prepare<[string], AtomRangeRow>(
        "SELECT source_offset, length FROM block_occurrences WHERE source_file = ? ORDER BY source_offset ASC",
      )
      .all(sourceFile);

    // De-overlap intervals (defensive — block_occurrences PK enforces uniqueness per offset,
    // but merge is retained for glue-capture correctness and future-proofing).
    //
    // @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001 (de-overlap addendum retained from #333)
    // @rationale block_occurrences rows are freshly inserted per bootstrap pass so overlaps
    //   should not occur in normal operation. The merge is retained as a defensive measure:
    //   if future logic produces two occurrences at adjacent-but-overlapping offsets (e.g.
    //   atoms from different source_pkg values that share a source_file), the merge prevents
    //   double-exclusion from the glue blob. Invariant: merged intervals are non-overlapping
    //   and sorted by sourceOffset ASC.
    const merged: Array<{ sourceOffset: number; implSourceLength: number }> = [];
    for (const r of rows) {
      const start = r.source_offset;
      const end = start + r.length;
      const last = merged[merged.length - 1];
      if (last !== undefined && start < last.sourceOffset + last.implSourceLength) {
        // Overlaps previous interval: extend it to cover both (union).
        const prevEnd = last.sourceOffset + last.implSourceLength;
        if (end > prevEnd) {
          merged[merged.length - 1] = {
            sourceOffset: last.sourceOffset,
            implSourceLength: end - last.sourceOffset,
          };
        }
        // else: entirely contained in previous — skip.
      } else {
        merged.push({ sourceOffset: start, implSourceLength: r.length });
      }
    }
    return merged;
  }

  // -------------------------------------------------------------------------
  // storeSourceFileContentHash — write or update per-file content hash (issue #363)
  //
  // @decision DEC-V2-SHAVE-CACHE-STORAGE-001
  // @title source_file_state is the single authority for per-source-file content hashes;
  //   INSERT OR REPLACE for re-bootstrap idempotency (hash changes on file edit)
  // @status decided (issue #363 / wi-363-shave-cache)
  // @rationale
  //   Each bootstrap pass computes BLAKE3-256 of the source file's UTF-8 bytes.
  //   On cache miss, after a successful shave, storeSourceFileContentHash writes
  //   (or overwrites) the row so the next bootstrap can short-circuit this file.
  //   INSERT OR REPLACE semantics mirror storeSourceFileGlue: both represent the
  //   most-recent bootstrap state for a given (source_pkg, source_file) pair.
  //   Uses a hoisted prepared statement (DEC-V2-OCCURRENCE-WRITE-PERF-001 pattern)
  //   to avoid re-compilation on every call in the per-file bootstrap loop.
  // -------------------------------------------------------------------------

  // Hoisted prepared statement for cache-hash writes (avoids prepare() on hot path).
  // Lazily initialized on first use; stored as a class field for lifetime reuse.
  private stmtUpsertSourceFileState: Database.Statement<[string, string, string, number]> | null =
    null;

  async storeSourceFileContentHash(
    sourcePkg: string,
    sourceFile: string,
    contentHash: string,
  ): Promise<void> {
    this.assertOpen();

    if (!sourcePkg || !sourceFile) {
      throw new Error(
        `storeSourceFileContentHash: sourcePkg and sourceFile must be non-empty: sourcePkg=${sourcePkg}, sourceFile=${sourceFile}`,
      );
    }
    if (sourceFile.startsWith("/") || sourceFile.includes("..")) {
      throw new Error(
        `storeSourceFileContentHash: sourceFile must be workspace-relative and must not contain '..': ${sourceFile}`,
      );
    }
    if (!contentHash) {
      throw new Error(
        `storeSourceFileContentHash: contentHash must be non-empty for ${sourceFile}`,
      );
    }

    // Prepare once per registry lifetime (DEC-V2-OCCURRENCE-WRITE-PERF-001 pattern).
    if (this.stmtUpsertSourceFileState === null) {
      this.stmtUpsertSourceFileState = this.db.prepare<[string, string, string, number]>(
        "INSERT OR REPLACE INTO source_file_state(source_pkg, source_file, content_hash, last_shave_time) VALUES (?, ?, ?, ?)",
      );
    }

    this.stmtUpsertSourceFileState.run(sourcePkg, sourceFile, contentHash, Date.now());
  }

  // -------------------------------------------------------------------------
  // getSourceFileContentHash — retrieve per-file content hash (issue #363)
  //
  // @decision DEC-V2-SHAVE-CACHE-STORAGE-001
  // -------------------------------------------------------------------------

  async getSourceFileContentHash(sourcePkg: string, sourceFile: string): Promise<string | null> {
    this.assertOpen();

    interface StateRow {
      content_hash: string;
    }

    const row = this.db
      .prepare<[string, string], StateRow>(
        "SELECT content_hash FROM source_file_state WHERE source_pkg = ? AND source_file = ?",
      )
      .get(sourcePkg, sourceFile);

    return row?.content_hash ?? null;
  }

  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // registry_meta accessors (DEC-EMBED-REGISTRY-META-001 / WI-778)
  // -------------------------------------------------------------------------

  async getStoredEmbeddingModelId(): Promise<string | null> {
    this.assertOpen();
    const row = this.db
      .prepare<[string], { value: string }>("SELECT value FROM registry_meta WHERE key = ?")
      .get("embedding_model_id");
    return row?.value ?? null;
  }

  async getStoredEmbeddingDimension(): Promise<number | null> {
    this.assertOpen();
    const row = this.db
      .prepare<[string], { value: string }>("SELECT value FROM registry_meta WHERE key = ?")
      .get("embedding_dimension");
    if (row === undefined) return null;
    const n = Number.parseInt(row.value, 10);
    return Number.isNaN(n) ? null : n;
  }

  async recreateEmbeddingsTable(newDimension: number): Promise<void> {
    this.assertOpen();
    // Drop and recreate the vec0 virtual table with the new dimension.
    // This destroys all existing embedding vectors — callers must follow with
    // a full rebuildRegistry pass (DEC-EMBED-REGISTRY-META-001).
    this.db.exec("DROP TABLE IF EXISTS contract_embeddings");
    this.db.exec(
      `CREATE VIRTUAL TABLE contract_embeddings USING vec0(spec_hash TEXT PRIMARY KEY, embedding FLOAT[${newDimension}])`,
    );
    // Update the stored dimension in registry_meta.
    this.db
      .prepare("INSERT OR REPLACE INTO registry_meta(key, value) VALUES (?, ?)")
      .run("embedding_dimension", String(newDimension));
    // Until every block has a vector again, each open says so (the steward, #1667 12-26 14:45).
    this.db
      .prepare("INSERT OR REPLACE INTO registry_meta(key, value) VALUES (?, ?)")
      .run(REBUILD_PENDING_KEY, "1");
  }

  // -------------------------------------------------------------------------
  // commons-push local queue (DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001 / WI-794 slice 1)
  // -------------------------------------------------------------------------

  async listUnsubmittedBlocks(
    limit: number,
    state: "never-offered" | "queued" = "never-offered",
  ): Promise<readonly BlockMerkleRoot[]> {
    this.assertOpen();
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`listUnsubmittedBlocks: limit must be an integer ≥ 1, got ${limit}`);
    }
    const rows = this.db
      .prepare<[number], { block_merkle_root: string }>(
        `SELECT block_merkle_root FROM blocks WHERE submitted_at ${
          state === "queued" ? "= 0" : "IS NULL"
        } ORDER BY created_at ASC, block_merkle_root ASC LIMIT ?`,
      )
      .all(limit) as Array<{ block_merkle_root: string }>;
    return rows.map((r) => r.block_merkle_root as BlockMerkleRoot);
  }

  async markBlockSubmitted(blockMerkleRoot: BlockMerkleRoot, submittedAt: number): Promise<void> {
    this.assertOpen();
    if (!Number.isFinite(submittedAt) || submittedAt < 0) {
      throw new Error(
        `markBlockSubmitted: submittedAt must be a non-negative finite number, got ${submittedAt}`,
      );
    }
    this.db
      .prepare("UPDATE blocks SET submitted_at = ? WHERE block_merkle_root = ?")
      .run(submittedAt, blockMerkleRoot);
  }

  // -------------------------------------------------------------------------
  // exportAllEmbeddings — bulk vector read-back (DEC-1117-S2-VECREAD-001)
  //
  // @decision DEC-1117-S2-VECREAD-001
  // @title exportAllEmbeddings() via vec_to_json — registry-owned read-back
  // @status decided (WI-1117 Slice 2)
  // @rationale
  //   serializeEmbedding (the write-side vector codec) already lives here.
  //   The read-side inverse belongs in the same module — Single Source of Truth
  //   (Sacred Practice #12). A second better-sqlite3/sqlite-vec handle in the
  //   CLI would create a parallel embedding-read authority that can silently
  //   diverge from the registry's open path (model-stamp guard, vec0 load
  //   order). The raw db handle + already-loaded sqlite-vec are reused here;
  //   the exporter needs zero direct sqlite/vec0 knowledge.
  //   vec_to_json is provided by sqlite-vec (already loaded by openRegistry
  //   via sqliteVec.load(db) at ~2268) and returns a JSON array of floats.
  //   Verified on the bootstrap corpus: all 4829 rows return length-384
  //   arrays, deterministic across runs.
  //   Architecture-bundle obligation (CLAUDE.md): this is a net-new read-back
  //   surface (no old path is superseded). Ships in one bundle with the
  //   Registry interface update and the registry invariant test.
  // -------------------------------------------------------------------------

  async exportAllEmbeddings(): Promise<
    ReadonlyArray<{ readonly specHash: SpecHash; readonly vector: number[] }>
  > {
    this.assertOpen();

    // Read the stored dimension so we can validate every returned vector.
    // getStoredEmbeddingDimension() is on the same Registry — no second DB open.
    const storedDimension = await this.getStoredEmbeddingDimension();

    interface EmbeddingExportRow {
      spec_hash: string;
      j: string; // JSON array of floats from vec_to_json()
    }

    const rows = this.db
      .prepare<[], EmbeddingExportRow>(
        "SELECT spec_hash, vec_to_json(embedding) AS j FROM contract_embeddings ORDER BY spec_hash ASC",
      )
      .all();

    const results: Array<{ readonly specHash: SpecHash; readonly vector: number[] }> = [];

    for (const row of rows) {
      const vector: number[] = JSON.parse(row.j) as number[];

      // Fail loud on dimension mismatch — corruption tripwire.
      // If storedDimension is null (fresh registry, no meta yet), skip the
      // check; the table will be empty anyway and this loop won't execute.
      if (storedDimension !== null && vector.length !== storedDimension) {
        throw Object.assign(
          new Error(
            `exportAllEmbeddings: vector for spec_hash=${row.spec_hash} has length ${vector.length}, expected ${storedDimension} (stored dimension). The contract_embeddings table may be corrupt. Run \`yakcc registry rebuild\` to re-embed.`,
          ),
          { reason: "embedding_dimension_mismatch", specHash: row.spec_hash },
        );
      }

      results.push({ specHash: row.spec_hash as SpecHash, vector });
    }

    return results;
  }

  // close
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // DUC implementations (#1279)
  // -------------------------------------------------------------------------

  async storeDucImplementation(row: DucImplementationRow): Promise<void> {
    this.assertOpen();
    const now = row.createdAt ?? Date.now();
    // The signature's vector is computed before the transaction: embedding is asynchronous. A
    // graph that already has this signature's vector at the provider's dimension is not embedded
    // again: the INSERT OR REPLACE below would write the same row (`@visulima/string`: 26,585 of
    // 28,779 stores, #1667 12-26).
    const signature = row.signature ?? null;
    const known =
      signature !== null &&
      this.db
        .prepare<[string, string, number], { one: number }>(
          "SELECT 1 AS one FROM duc_signatures WHERE graph_identity = ? AND signature = ? AND dimension = ?",
        )
        .get(row.graphIdentity, signature, this.embeddings.dimension) !== undefined;
    const vector = signature !== null && !known ? await this.embeddings.embed(signature) : null;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          "INSERT OR IGNORE INTO duc_graphs(graph_identity, format_version, structure, created_at) VALUES (?, ?, ?, ?)",
        )
        .run(row.graphIdentity, row.formatVersion, Buffer.from(row.structure), now);
      this.db
        .prepare(
          `INSERT INTO duc_implementations(spec_hash, graph_root, graph_identity, format_version, lifter_version,
             block_root, block_merkle_root, trust_level, evidence, base_set, ts_cache, created_at, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(spec_hash, graph_root) DO UPDATE SET
             submitted_at = COALESCE(duc_implementations.submitted_at, excluded.submitted_at),
             block_root = COALESCE(excluded.block_root, duc_implementations.block_root),
             block_merkle_root = COALESCE(excluded.block_merkle_root, duc_implementations.block_merkle_root),
             trust_level = COALESCE(excluded.trust_level, duc_implementations.trust_level),
             evidence = COALESCE(excluded.evidence, duc_implementations.evidence),
             base_set = COALESCE(excluded.base_set, duc_implementations.base_set),
             ts_cache = COALESCE(excluded.ts_cache, duc_implementations.ts_cache)`,
        )
        .run(
          row.specHash,
          row.graphRoot,
          row.graphIdentity,
          row.formatVersion,
          row.lifterVersion,
          row.blockRoot ?? null,
          row.blockMerkleRoot ?? null,
          row.trustLevel ?? null,
          row.evidence ?? null,
          row.baseSet ?? null,
          row.tsCache ?? null,
          now,
          // Queued for the commons when this registry sends (a global project's), never offered
          // otherwise (DEC-COMMONS-FEED-GRAPHS-001).
          this.commonsSubmit !== undefined ? 0 : null,
        );
      if (row.specCanonicalBytes !== undefined && row.specCanonicalBytes !== null) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO duc_contracts(spec_hash, spec_canonical_bytes, created_at) VALUES (?, ?, ?)",
          )
          .run(row.specHash, Buffer.from(row.specCanonicalBytes), now);
      }
      // A root commits to its links: they are stored once, with it.
      const insertLink = this.db.prepare(
        "INSERT OR IGNORE INTO duc_links(graph_root, reason, symbol, module, target_spec) VALUES (?, ?, ?, ?, ?)",
      );
      for (const l of row.links)
        insertLink.run(row.graphRoot, l.reason, l.symbol, l.module ?? "", l.spec);
      // Sloppy-mode source whose meaning differs by mode (#2348): kept, the first reason, never
      // cleared by a later store of the same graph from strict source.
      if (row.sloppy !== undefined && row.sloppy !== null)
        this.db
          .prepare(
            "INSERT OR IGNORE INTO duc_sloppy(spec_hash, graph_root, reason) VALUES (?, ?, ?)",
          )
          .run(row.specHash, row.graphRoot, row.sloppy);
      // The module record it was accepted under (#2306): the first claim stays.
      if (row.module !== undefined && row.module !== null)
        this.db
          .prepare(
            "INSERT OR IGNORE INTO duc_module_claims(spec_hash, graph_root, module) VALUES (?, ?, ?)",
          )
          .run(row.specHash, row.graphRoot, row.module);
      if (row.annotations !== undefined && row.annotations !== null) {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO duc_annotations(spec_hash, graph_root, annotations) VALUES (?, ?, ?)",
          )
          .run(row.specHash, row.graphRoot, Buffer.from(row.annotations));
      }
      if (signature !== null && vector !== null) {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO duc_signatures(graph_identity, signature, dimension, embedding) VALUES (?, ?, ?, ?)",
          )
          .run(row.graphIdentity, signature, vector.length, serializeEmbedding(vector));
      }
    });
    tx();
  }

  async findDucGraphsBySignature(
    signature: string,
    k: number,
  ): Promise<readonly DucSignatureMatch[]> {
    this.assertOpen();
    if (!Number.isInteger(k) || k < 1) {
      throw new Error(`findDucGraphsBySignature: k must be an integer >= 1, got ${k}`);
    }
    const query = await this.embeddings.embed(signature);
    const rows = this.db
      .prepare(
        `SELECT graph_identity, vec_distance_cosine(embedding, ?) AS distance FROM duc_signatures
         WHERE dimension = ? ORDER BY distance, graph_identity LIMIT ?`,
      )
      .all(serializeEmbedding(query), query.length, k) as {
      graph_identity: string;
      distance: number;
    }[];
    const implsOf = this.db.prepare(
      "SELECT spec_hash, graph_root FROM duc_implementations WHERE graph_identity = ? ORDER BY created_at, spec_hash, graph_root",
    );
    return rows.map((r) => {
      const impls = (
        implsOf.all(r.graph_identity) as { spec_hash: string; graph_root: string }[]
      ).map((x) => ({ specHash: x.spec_hash, graphRoot: x.graph_root }));
      return {
        graphIdentity: r.graph_identity,
        distance: r.distance,
        specHashes: [...new Set(impls.map((i) => i.specHash))],
        implementations: impls,
      };
    });
  }

  async getDucImplementation(
    specHash: string,
    graphRoot: string,
  ): Promise<DucImplementationRow | null> {
    this.assertOpen();
    const impl = this.db
      .prepare(
        `SELECT i.*, g.structure
         FROM duc_implementations i JOIN duc_graphs g ON g.graph_identity = i.graph_identity
         WHERE i.spec_hash = ? AND i.graph_root = ?`,
      )
      .get(specHash, graphRoot) as
      | {
          spec_hash: string;
          graph_root: string;
          graph_identity: string;
          format_version: number;
          lifter_version: number;
          block_root: string | null;
          block_merkle_root: string | null;
          trust_level: DucTrustLevel | null;
          evidence: string | null;
          base_set: string | null;
          ts_cache: string | null;
          created_at: number;
          structure: Buffer;
        }
      | undefined;
    if (impl === undefined) return null;
    const links = this.db
      .prepare(
        "SELECT reason, symbol, module, target_spec FROM duc_links WHERE graph_root = ? ORDER BY reason, symbol, module",
      )
      .all(graphRoot) as {
      reason: string;
      symbol: string;
      module: string;
      target_spec: string;
    }[];
    const notes = this.db
      .prepare("SELECT annotations FROM duc_annotations WHERE spec_hash = ? AND graph_root = ?")
      .get(specHash, graphRoot) as { annotations: Buffer } | undefined;
    const sig = this.db
      .prepare("SELECT signature FROM duc_signatures WHERE graph_identity = ?")
      .get(impl.graph_identity) as { signature: string } | undefined;
    const sloppy = this.db
      .prepare("SELECT reason FROM duc_sloppy WHERE spec_hash = ? AND graph_root = ?")
      .get(specHash, graphRoot) as { reason: string } | undefined;
    const claim = this.db
      .prepare("SELECT module FROM duc_module_claims WHERE spec_hash = ? AND graph_root = ?")
      .get(specHash, graphRoot) as { module: string } | undefined;
    return {
      specHash: impl.spec_hash,
      graphIdentity: impl.graph_identity,
      graphRoot: impl.graph_root,
      formatVersion: impl.format_version,
      lifterVersion: impl.lifter_version,
      structure: new Uint8Array(impl.structure),
      links: links.map((l) => ({
        reason: l.reason,
        symbol: l.symbol,
        ...(l.module !== "" ? { module: l.module } : {}),
        spec: l.target_spec,
      })),
      annotations: notes !== undefined ? new Uint8Array(notes.annotations) : null,
      blockRoot: impl.block_root,
      blockMerkleRoot: impl.block_merkle_root,
      trustLevel: impl.trust_level,
      evidence: impl.evidence,
      baseSet: impl.base_set,
      tsCache: impl.ts_cache,
      signature: sig?.signature ?? null,
      ...(sloppy !== undefined ? { sloppy: sloppy.reason } : {}),
      ...(claim !== undefined ? { module: claim.module } : {}),
      createdAt: impl.created_at,
    };
  }

  async exportDucSignatureVectors(): Promise<
    readonly { readonly signature: string; readonly vector: Float32Array }[]
  > {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT signature, embedding FROM duc_signatures ORDER BY graph_identity")
      .all() as { signature: string; embedding: Buffer }[];
    return rows.map((r) => ({
      signature: r.signature,
      vector: new Float32Array(
        r.embedding.buffer.slice(
          r.embedding.byteOffset,
          r.embedding.byteOffset + r.embedding.byteLength,
        ),
      ),
    }));
  }

  async findDucImplementationsByRoot(graphRoot: string): Promise<readonly DucImplementationRow[]> {
    this.assertOpen();
    const specs = this.db
      .prepare(
        "SELECT spec_hash FROM duc_implementations WHERE graph_root = ? ORDER BY created_at, spec_hash",
      )
      .all(graphRoot) as { spec_hash: string }[];
    const out: DucImplementationRow[] = [];
    for (const s of specs) {
      const row = await this.getDucImplementation(s.spec_hash, graphRoot);
      if (row !== null) out.push(row);
    }
    return out;
  }

  async listDucImplementations(specHash: string): Promise<readonly string[]> {
    this.assertOpen();
    const rows = this.db
      .prepare(
        "SELECT graph_root FROM duc_implementations WHERE spec_hash = ? ORDER BY created_at, graph_root",
      )
      .all(specHash) as { graph_root: string }[];
    return rows.map((r) => r.graph_root);
  }

  async enumerateDucSpecs(): Promise<readonly string[]> {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT DISTINCT spec_hash FROM duc_implementations ORDER BY spec_hash")
      .all() as { spec_hash: string }[];
    return rows.map((r) => r.spec_hash);
  }

  async getDucContract(specHash: string): Promise<Uint8Array | null> {
    this.assertOpen();
    const own = this.db
      .prepare("SELECT spec_canonical_bytes FROM duc_contracts WHERE spec_hash = ?")
      .get(specHash) as { spec_canonical_bytes: Buffer } | undefined;
    if (own !== undefined) return new Uint8Array(own.spec_canonical_bytes);
    const block = this.db
      .prepare("SELECT spec_canonical_bytes FROM blocks WHERE spec_hash = ? LIMIT 1")
      .get(specHash) as { spec_canonical_bytes: Buffer } | undefined;
    return block !== undefined ? new Uint8Array(block.spec_canonical_bytes) : null;
  }

  async storeDucModule(row: DucModuleRow): Promise<void> {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO duc_modules(module_root, record, created_at, submitted_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(module_root) DO UPDATE SET
           submitted_at = COALESCE(duc_modules.submitted_at, excluded.submitted_at)`,
      )
      .run(
        row.moduleRoot,
        row.record,
        row.createdAt ?? Date.now(),
        this.commonsSubmit !== undefined ? 0 : null,
      );
  }

  async listUnsubmittedDucImplementations(
    limit: number,
    state: "queued" | "never-offered" | "retry" | "refused" = "queued",
  ): Promise<readonly { readonly specHash: string; readonly graphRoot: string }[]> {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT spec_hash, graph_root FROM duc_implementations WHERE submitted_at ${
          state === "queued"
            ? "= 0"
            : state === "retry"
              ? "= -2"
              : state === "refused"
                ? "= -1"
                : "IS NULL"
        } ORDER BY created_at, spec_hash, graph_root LIMIT ?`,
      )
      .all(limit) as { spec_hash: string; graph_root: string }[];
    return rows.map((r) => ({ specHash: r.spec_hash, graphRoot: r.graph_root }));
  }

  async markDucImplementationSubmitted(
    specHash: string,
    graphRoot: string,
    submittedAt: number | null,
  ): Promise<void> {
    this.assertOpen();
    this.db
      .prepare(
        "UPDATE duc_implementations SET submitted_at = ? WHERE spec_hash = ? AND graph_root = ?",
      )
      .run(submittedAt, specHash, graphRoot);
  }

  async listUnsubmittedDucModules(
    limit: number,
    state: "queued" | "never-offered" = "queued",
  ): Promise<readonly string[]> {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT module_root FROM duc_modules WHERE submitted_at ${
          state === "queued" ? "= 0" : "IS NULL"
        } ORDER BY created_at, module_root LIMIT ?`,
      )
      .all(limit) as { module_root: string }[];
    return rows.map((r) => r.module_root);
  }

  async listAnsweredDuc(): Promise<{
    readonly implementations: readonly {
      readonly specHash: string;
      readonly graphRoot: string;
      readonly submittedAt: number;
    }[];
    readonly modules: readonly { readonly moduleRoot: string; readonly submittedAt: number }[];
  }> {
    this.assertOpen();
    const impls = this.db
      .prepare(
        "SELECT spec_hash, graph_root, submitted_at FROM duc_implementations WHERE submitted_at IS NOT NULL AND submitted_at != 0",
      )
      .all() as { spec_hash: string; graph_root: string; submitted_at: number }[];
    const mods = this.db
      .prepare(
        "SELECT module_root, submitted_at FROM duc_modules WHERE submitted_at IS NOT NULL AND submitted_at != 0",
      )
      .all() as { module_root: string; submitted_at: number }[];
    return {
      implementations: impls.map((r) => ({
        specHash: r.spec_hash,
        graphRoot: r.graph_root,
        submittedAt: r.submitted_at,
      })),
      modules: mods.map((r) => ({ moduleRoot: r.module_root, submittedAt: r.submitted_at })),
    };
  }

  async markDucModuleSubmitted(moduleRoot: string, submittedAt: number): Promise<void> {
    this.assertOpen();
    this.db
      .prepare("UPDATE duc_modules SET submitted_at = ? WHERE module_root = ?")
      .run(submittedAt, moduleRoot);
  }

  async storeDucDeclarations(
    specHash: string,
    record: DeclarationsRecord,
  ): Promise<string | undefined> {
    this.assertOpen();
    const contract = await this.getDucContract(specHash);
    if (contract === null)
      return `no contract ${specHash.slice(0, 12)} to check the record against`;
    let spec: ContractTypes;
    try {
      spec = JSON.parse(new TextDecoder().decode(contract)) as ContractTypes;
    } catch {
      return `contract ${specHash.slice(0, 12)} is not JSON`;
    }
    const refused = declarationsRefusal(record, spec);
    if (refused !== undefined) return refused;
    const kept: DeclarationsRecord = {
      signature: record.signature,
      declarations: record.declarations,
      ...(record.source !== undefined ? { source: record.source } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO duc_declarations(spec_hash, record, created_at) VALUES (?, ?, ?)
         ON CONFLICT(spec_hash) DO NOTHING`,
      )
      .run(specHash, JSON.stringify(kept), Date.now());
    return undefined;
  }

  async getDucDeclarations(specHash: string): Promise<DeclarationsRecord | null> {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT record FROM duc_declarations WHERE spec_hash = ?")
      .get(specHash) as { record: string } | undefined;
    return row === undefined ? null : (JSON.parse(row.record) as DeclarationsRecord);
  }

  async listDucDeclarations(): Promise<
    readonly { readonly specHash: string; readonly record: DeclarationsRecord }[]
  > {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT spec_hash, record FROM duc_declarations ORDER BY spec_hash")
      .all() as { spec_hash: string; record: string }[];
    return rows.map((r) => ({
      specHash: r.spec_hash,
      record: JSON.parse(r.record) as DeclarationsRecord,
    }));
  }

  async getDucModule(moduleRoot: string): Promise<DucModuleRow | null> {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT module_root, record, created_at FROM duc_modules WHERE module_root = ?")
      .get(moduleRoot) as { module_root: string; record: string; created_at: number } | undefined;
    return row === undefined
      ? null
      : { moduleRoot: row.module_root, record: row.record, createdAt: row.created_at };
  }

  async replaceRootNames(pkg: string, rows: readonly RootNameRow[]): Promise<void> {
    this.assertOpen();
    const now = Date.now();
    const del = this.db.prepare("DELETE FROM root_names WHERE pkg = ?");
    const ins = this.db.prepare(
      `INSERT INTO root_names(pkg, id, name, file, exported, graph_root, closure_size, closure_chars,
         version, record, rendered, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      del.run(pkg);
      // Queued for the commons when this registry sends to it (DEC-COMMONS-FEED-CATALOGS-001).
      if (this.commonsSubmit !== undefined)
        this.db
          .prepare(
            `INSERT INTO root_catalog_sends(pkg, submitted_at) VALUES (?, 0)
             ON CONFLICT(pkg) DO UPDATE SET submitted_at = 0`,
          )
          .run(pkg);
      for (const r of rows)
        ins.run(
          pkg,
          r.id,
          r.name,
          r.file,
          r.exported ? 1 : 0,
          r.graphRoot,
          r.closureSize,
          r.closureChars,
          r.version,
          r.record,
          r.rendered,
          r.source,
          r.createdAt ?? now,
        );
    })();
  }

  async addRootNames(
    pkg: string,
    rows: readonly RootNameRow[],
  ): Promise<{ readonly added: number; readonly kept: number }> {
    this.assertOpen();
    const now = Date.now();
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO root_names(pkg, id, name, file, exported, graph_root, closure_size,
         closure_chars, version, record, rendered, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let added = 0;
    this.db.transaction(() => {
      for (const r of rows)
        added += ins.run(
          pkg,
          r.id,
          r.name,
          r.file,
          r.exported ? 1 : 0,
          r.graphRoot,
          r.closureSize,
          r.closureChars,
          r.version,
          r.record,
          r.rendered,
          r.source,
          r.createdAt ?? now,
        ).changes;
    })();
    return { added, kept: rows.length - added };
  }

  async listUnsubmittedRootCatalogs(): Promise<readonly string[]> {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT pkg FROM root_catalog_sends WHERE submitted_at = 0 ORDER BY pkg")
      .all() as { pkg: string }[];
    return rows.map((r) => r.pkg);
  }

  async markRootCatalogSubmitted(pkg: string, submittedAt: number): Promise<void> {
    this.assertOpen();
    this.db
      .prepare("UPDATE root_catalog_sends SET submitted_at = ? WHERE pkg = ?")
      .run(submittedAt, pkg);
  }

  async replaceBehavior(pkg: string, fragment: BehaviorFragment | null): Promise<void> {
    this.assertOpen();
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM behavior_fragments WHERE pkg = ?").run(pkg);
      if (fragment)
        this.db
          .prepare(
            "INSERT INTO behavior_fragments(pkg, version, entries, files, created_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            pkg,
            fragment.version,
            fragment.entries,
            fragment.files,
            fragment.createdAt ?? Date.now(),
          );
    })();
  }

  async listBehavior(pkg?: string): Promise<readonly BehaviorFragment[]> {
    this.assertOpen();
    const rows =
      pkg === undefined
        ? this.db.prepare("SELECT * FROM behavior_fragments ORDER BY pkg").all()
        : this.db.prepare("SELECT * FROM behavior_fragments WHERE pkg = ?").all(pkg);
    return (
      rows as {
        pkg: string;
        version: number;
        entries: string;
        files: string;
        created_at: number;
      }[]
    ).map((r) => ({
      pkg: r.pkg,
      version: r.version,
      entries: r.entries,
      files: r.files,
      createdAt: r.created_at,
    }));
  }

  async replaceSources(pkg: string, rows: readonly ShavedSourceRow[]): Promise<void> {
    this.assertOpen();
    const ins = this.db.prepare(
      `INSERT INTO shaved_sources(pkg, file, version, commit_sha, sha256, shaved_at, root_path, licence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM shaved_sources WHERE pkg = ?").run(pkg);
      for (const r of rows)
        ins.run(
          pkg,
          r.file,
          r.version,
          r.commit,
          r.sha256,
          r.shavedAt,
          r.rootPath,
          r.licence ?? null,
        );
    })();
  }

  async listSources(pkg?: string): Promise<readonly ShavedSourceRow[]> {
    this.assertOpen();
    const rows = (
      pkg === undefined
        ? this.db.prepare("SELECT * FROM shaved_sources ORDER BY pkg, file").all()
        : this.db.prepare("SELECT * FROM shaved_sources WHERE pkg = ? ORDER BY file").all(pkg)
    ) as {
      pkg: string;
      file: string;
      version: string | null;
      commit_sha: string | null;
      sha256: string;
      shaved_at: number;
      root_path: string;
      licence: string | null;
    }[];
    return rows.map((r) => ({
      pkg: r.pkg,
      file: r.file,
      version: r.version,
      commit: r.commit_sha,
      sha256: r.sha256,
      shavedAt: r.shaved_at,
      rootPath: r.root_path,
      licence: r.licence,
    }));
  }

  async replaceNotice(pkg: string, notice: PackageNoticeRow): Promise<void> {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO package_notices(pkg, file, text, copyright, author) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(pkg) DO UPDATE SET file = excluded.file, text = excluded.text,
           copyright = excluded.copyright, author = excluded.author`,
      )
      .run(pkg, notice.file, notice.text, JSON.stringify(notice.copyright), notice.author);
  }

  async getNotice(pkg: string): Promise<PackageNoticeRow | null> {
    this.assertOpen();
    const r = this.db.prepare("SELECT * FROM package_notices WHERE pkg = ?").get(pkg) as
      | NoticeDbRow
      | undefined;
    return r === undefined ? null : noticeOf(r);
  }

  async listNotices(): Promise<ReadonlyMap<string, PackageNoticeRow>> {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT * FROM package_notices ORDER BY pkg")
      .all() as NoticeDbRow[];
    return new Map(rows.map((r) => [r.pkg, noticeOf(r)]));
  }

  async recordSuperseded(rows: readonly SupersededRoot[]): Promise<void> {
    this.assertOpen();
    const ins = this.db.prepare(
      `INSERT INTO superseded_roots(old_root, new_root, pkg, id, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(old_root) DO UPDATE SET new_root = excluded.new_root, pkg = excluded.pkg,
         id = excluded.id, at = excluded.at`,
    );
    const now = Date.now();
    this.db.transaction(() => {
      for (const r of rows) {
        if (r.oldRoot === r.newRoot) continue;
        ins.run(r.oldRoot, r.newRoot, r.pkg, r.id, r.at ?? now);
        // A root that comes back is no longer superseded.
        this.db.prepare("DELETE FROM superseded_roots WHERE old_root = ?").run(r.newRoot);
      }
    })();
  }

  async successorsOf(roots: readonly string[]): Promise<ReadonlyMap<string, string>> {
    this.assertOpen();
    const next = this.db.prepare("SELECT new_root FROM superseded_roots WHERE old_root = ?");
    const out = new Map<string, string>();
    for (const root of roots) {
      let cur = root;
      const seen = new Set([cur]);
      for (;;) {
        const r = next.get(cur) as { new_root: string } | undefined;
        if (!r || seen.has(r.new_root)) break;
        seen.add(r.new_root);
        cur = r.new_root;
      }
      if (cur !== root) out.set(root, cur);
    }
    return out;
  }

  /** The best trust level among a block's DUC implementations (#1570), if any has one. */
  private bestTrustOfBlock(blockMerkleRoot: string): DucTrustLevel | undefined {
    const levels = (
      this.db
        .prepare(
          "SELECT trust_level FROM duc_implementations WHERE block_merkle_root = ? AND trust_level IS NOT NULL",
        )
        .all(blockMerkleRoot) as { trust_level: DucTrustLevel }[]
    ).map((r) => r.trust_level);
    for (const l of ["corroborated", "conforming", "claimed"] as const)
      if (levels.includes(l)) return l;
    return undefined;
  }

  async trustLevelsOf(roots: readonly string[]): Promise<ReadonlyMap<string, DucTrustLevel>> {
    this.assertOpen();
    const RANK: Record<DucTrustLevel, number> = { claimed: 0, conforming: 1, corroborated: 2 };
    const q = this.db.prepare(
      "SELECT trust_level FROM duc_implementations WHERE graph_root = ? AND trust_level IS NOT NULL",
    );
    const out = new Map<string, DucTrustLevel>();
    for (const root of new Set(roots)) {
      for (const r of q.all(root) as { trust_level: DucTrustLevel }[]) {
        const had = out.get(root);
        if (had === undefined || RANK[r.trust_level] > RANK[had]) out.set(root, r.trust_level);
      }
    }
    return out;
  }

  async listRootPackages(): Promise<readonly string[]> {
    this.assertOpen();
    return (
      this.db.prepare("SELECT DISTINCT pkg FROM root_names ORDER BY pkg").all() as { pkg: string }[]
    ).map((r) => r.pkg);
  }

  async listRootNames(pkg?: string): Promise<readonly RootNameRow[]> {
    this.assertOpen();
    const rows = (
      pkg === undefined
        ? this.db
            .prepare("SELECT * FROM root_names ORDER BY exported DESC, closure_chars DESC, pkg, id")
            .all()
        : this.db
            .prepare(
              "SELECT * FROM root_names WHERE pkg = ? ORDER BY exported DESC, closure_chars DESC, id",
            )
            .all(pkg)
    ) as {
      pkg: string;
      id: string;
      name: string;
      file: string;
      exported: number;
      graph_root: string | null;
      closure_size: number;
      closure_chars: number;
      version: number;
      record: string;
      rendered: string;
      source: string;
      created_at: number;
    }[];
    return rows.map((r) => ({
      pkg: r.pkg,
      id: r.id,
      name: r.name,
      file: r.file,
      exported: r.exported === 1,
      graphRoot: r.graph_root,
      closureSize: r.closure_size,
      closureChars: r.closure_chars,
      version: r.version,
      record: r.record,
      rendered: r.rendered,
      source: r.source,
      createdAt: r.created_at,
    }));
  }

  async listDucModules(): Promise<readonly DucModuleRow[]> {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT module_root, record, created_at FROM duc_modules ORDER BY module_root")
      .all() as { module_root: string; record: string; created_at: number }[];
    return rows.map((r) => ({
      moduleRoot: r.module_root,
      record: r.record,
      createdAt: r.created_at,
    }));
  }

  async storeEquivalence(link: EquivalenceLink): Promise<void> {
    this.assertOpen();
    if (link.a === link.b) throw new Error("an equivalence links two different blocks");
    // (The pair is unordered: stored with the lesser root first, a counterexample's sides with it.)
    const swap = link.b < link.a;
    const counterexamples = link.counterexamples.map((c) =>
      swap ? { input: c.input, a: c.b, b: c.a } : c,
    );
    const t = link.timing;
    const timing =
      t === undefined
        ? null
        : JSON.stringify(
            swap
              ? { inputs: t.inputs, aMs: t.bMs, bMs: t.aMs }
              : { inputs: t.inputs, aMs: t.aMs, bMs: t.bMs },
          );
    this.db
      .prepare(
        `INSERT OR REPLACE INTO equivalence_links
           (a_root, b_root, verdict, agreed, ran, inputs, counterexamples, observed_by, timing,
            created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        swap ? link.b : link.a,
        swap ? link.a : link.b,
        link.verdict,
        link.agreed,
        link.ran,
        JSON.stringify(link.inputs),
        JSON.stringify(counterexamples),
        link.observedBy,
        timing,
        link.createdAt ?? Date.now(),
      );
  }

  async storeWrittenInsteadOf(link: WrittenInsteadOf): Promise<void> {
    this.assertOpen();
    if (link.newRoot === link.declinedRoot)
      throw new Error("an atom is not written instead of itself");
    if (link.status === "verified" && link.example === undefined && link.detail === undefined)
      throw new Error("a verified link records the example or the detail that bears it out");
    const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));
    this.db
      .prepare(
        `INSERT OR REPLACE INTO written_instead_of
           (new_root, declined_root, reason, status, example, new_out, declined_out, detail,
            observed_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        link.newRoot,
        link.declinedRoot,
        link.reason,
        link.status,
        json(link.example),
        "newOut" in link ? json(link.newOut) : null,
        "declinedOut" in link ? json(link.declinedOut) : null,
        json(link.detail),
        link.observedBy,
        link.createdAt ?? Date.now(),
      );
  }

  async listWrittenInsteadOf(blockRoot: string): Promise<readonly WrittenInsteadOf[]> {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT * FROM written_instead_of WHERE new_root = ? OR declined_root = ?
         ORDER BY status DESC, new_root, declined_root`,
      )
      .all(blockRoot, blockRoot) as {
      new_root: string;
      declined_root: string;
      reason: string;
      status: "verified" | "unverified";
      example: string | null;
      new_out: string | null;
      declined_out: string | null;
      detail: string | null;
      observed_by: string;
      created_at: number;
    }[];
    return rows.map((r) => ({
      newRoot: r.new_root,
      declinedRoot: r.declined_root,
      reason: r.reason,
      status: r.status,
      ...(r.example !== null ? { example: JSON.parse(r.example) as unknown[] } : {}),
      ...(r.new_out !== null ? { newOut: JSON.parse(r.new_out) as unknown } : {}),
      ...(r.declined_out !== null ? { declinedOut: JSON.parse(r.declined_out) as unknown } : {}),
      ...(r.detail !== null ? { detail: JSON.parse(r.detail) as Record<string, unknown> } : {}),
      observedBy: r.observed_by,
      createdAt: r.created_at,
    }));
  }

  async storeFinding(row: FindingRow): Promise<void> {
    this.assertOpen();
    this.db.transaction(() => {
      const inserted = this.db
        .prepare(
          `INSERT OR IGNORE INTO findings (id, record, status, checked_by, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(row.id, row.record, row.status, row.checkedBy ?? null, row.createdAt ?? Date.now());
      if (inserted.changes === 0) return;
      const sub = this.db.prepare(
        `INSERT OR IGNORE INTO finding_subjects (finding_id, spec_hash, graph_root, role)
         VALUES (?, ?, ?, ?)`,
      );
      for (const s of row.subjects) sub.run(row.id, s.specHash, s.graphRoot, s.role);
    })();
  }

  private findingOf(r: {
    id: string;
    record: string;
    status: FindingRow["status"];
    checked_by: string | null;
    created_at: number;
  }): FindingRow {
    const subjects = this.db
      .prepare(
        "SELECT spec_hash, graph_root, role FROM finding_subjects WHERE finding_id = ? ORDER BY role DESC, graph_root",
      )
      .all(r.id) as { spec_hash: string; graph_root: string; role: "subject" | "probe" }[];
    return {
      id: r.id,
      record: r.record,
      status: r.status,
      ...(r.checked_by !== null ? { checkedBy: r.checked_by } : {}),
      subjects: subjects.map((x) => ({
        specHash: x.spec_hash,
        graphRoot: x.graph_root,
        role: x.role,
      })),
      createdAt: r.created_at,
    };
  }

  async getFinding(idOrPrefix: string): Promise<FindingRow | null> {
    this.assertOpen();
    if (!/^[0-9a-f]{1,64}$/.test(idOrPrefix)) return null;
    const rows = this.db
      .prepare("SELECT * FROM findings WHERE id >= ? AND id < ? ORDER BY id LIMIT 2")
      .all(idOrPrefix, `${idOrPrefix}g`) as Parameters<typeof this.findingOf>[0][];
    return rows.length === 1
      ? this.findingOf(rows[0] as Parameters<typeof this.findingOf>[0])
      : null;
  }

  async findingsAboutContracts(specHashes: readonly string[]): Promise<readonly FindingRow[]> {
    this.assertOpen();
    // The record is the stored JSON: a contract subject is written exactly this way.
    const q = this.db.prepare(
      `SELECT DISTINCT f.* FROM findings f JOIN finding_subjects s ON s.finding_id = f.id
       WHERE s.spec_hash = ? AND s.role = 'subject' AND f.record LIKE '{"subject":{"contract":%'
       ORDER BY f.id`,
    );
    const out = new Map<string, FindingRow>();
    for (const spec of new Set(specHashes))
      for (const r of q.all(spec) as Parameters<typeof this.findingOf>[0][])
        if (!out.has(r.id)) out.set(r.id, this.findingOf(r));
    return [...out.values()];
  }

  async findingSubjects(): Promise<readonly { specHash: string; graphRoot: string }[]> {
    this.assertOpen();
    return (
      this.db
        .prepare(
          "SELECT DISTINCT spec_hash, graph_root FROM finding_subjects WHERE role = 'subject' ORDER BY graph_root, spec_hash",
        )
        .all() as { spec_hash: string; graph_root: string }[]
    ).map((r) => ({ specHash: r.spec_hash, graphRoot: r.graph_root }));
  }

  async findingsAbout(graphRoots: readonly string[]): Promise<readonly FindingRow[]> {
    this.assertOpen();
    const q = this.db.prepare(
      `SELECT f.* FROM findings f JOIN finding_subjects s ON s.finding_id = f.id
       WHERE s.graph_root = ? AND s.role = 'subject' ORDER BY f.id`,
    );
    const out = new Map<string, FindingRow>();
    for (const root of new Set(graphRoots))
      for (const r of q.all(root) as Parameters<typeof this.findingOf>[0][])
        if (!out.has(r.id)) out.set(r.id, this.findingOf(r));
    return [...out.values()];
  }

  async listEquivalents(blockRoot: string): Promise<readonly EquivalenceLink[]> {
    this.assertOpen();
    const rows = this.db
      .prepare(
        "SELECT * FROM equivalence_links WHERE a_root = ? OR b_root = ? ORDER BY verdict, a_root, b_root",
      )
      .all(blockRoot, blockRoot) as {
      a_root: string;
      b_root: string;
      verdict: "equivalent" | "near";
      agreed: number;
      ran: number;
      inputs: string;
      counterexamples: string;
      observed_by: string;
      timing: string | null;
      created_at: number;
    }[];
    return rows.map((r) => {
      const flip = r.a_root !== blockRoot;
      const cex = JSON.parse(r.counterexamples) as { input: unknown; a: unknown; b: unknown }[];
      const t =
        r.timing === null
          ? null
          : (JSON.parse(r.timing) as { inputs: number; aMs: number; bMs: number });
      return {
        a: flip ? r.b_root : r.a_root,
        b: flip ? r.a_root : r.b_root,
        verdict: r.verdict,
        agreed: r.agreed,
        ran: r.ran,
        inputs: JSON.parse(r.inputs) as unknown[],
        counterexamples: flip ? cex.map((c) => ({ input: c.input, a: c.b, b: c.a })) : cex,
        observedBy: r.observed_by,
        ...(t === null ? {} : { timing: flip ? { inputs: t.inputs, aMs: t.bMs, bMs: t.aMs } : t }),
        createdAt: r.created_at,
      };
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("Registry has been closed");
    }
  }
}

// ---------------------------------------------------------------------------
// Pure helpers (module-level to avoid closure overhead in tight loops)
// ---------------------------------------------------------------------------

/**
 * Hydrate a DB row into a BlockTripletRow.
 *
 * @param row          - The blocks table row.
 * @param artifactRows - Rows from block_artifacts, already ordered by
 *                       declaration_index ASC (callers are responsible for
 *                       the ORDER BY). Pre-WI-022 blocks pass an empty array,
 *                       producing an empty Map (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002).
 */
function hydrateBlock(row: BlockRow, artifactRows: readonly BlockArtifactRow[]): BlockTripletRow {
  // Reconstruct the artifacts Map in declaration order. Map insertion order in
  // JavaScript equals iteration order, so inserting in declaration_index order
  // is sufficient to guarantee correct Map.entries() iteration order.
  const artifacts = new Map<string, Uint8Array>();
  for (const ar of artifactRows) {
    artifacts.set(ar.path, new Uint8Array(ar.bytes));
  }

  return {
    blockMerkleRoot: row.block_merkle_root as BlockMerkleRoot,
    specHash: row.spec_hash as SpecHash,
    specCanonicalBytes: new Uint8Array(row.spec_canonical_bytes),
    implSource: row.impl_source,
    proofManifestJson: row.proof_manifest_json,
    level: row.level as "L0" | "L1" | "L2" | "L3",
    createdAt: row.created_at,
    canonicalAstHash: row.canonical_ast_hash as CanonicalAstHash,
    parentBlockRoot: (row.parent_block_root ?? null) as BlockMerkleRoot | null,
    artifacts,
    // Migration-6 fields (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 / WI-V2-04 L2).
    // Pre-v6 rows return kind='local' via the DEFAULT; foreign fields are null.
    kind: (row.kind ?? "local") as "local" | "foreign",
    foreignPkg: row.foreign_pkg ?? null,
    foreignExport: row.foreign_export ?? null,
    foreignDtsHash: row.foreign_dts_hash ?? null,
    // Migration-7 fields (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / P1).
    // Pre-v7 rows return null for all three fields — the correct sentinel for
    // atoms that predate provenance tracking. Callers must treat null as
    // "unknown provenance", not as "no source file exists".
    sourcePkg: row.source_pkg ?? null,
    sourceFile: row.source_file ?? null,
    sourceOffset: row.source_offset ?? null,
    // Migration-15 field (DEC-DUC-USUPP-PROVENANCE-001). Pre-v15 rows return null.
    ducUsupp: row.duc_usupp ?? null,
    derivationJson: row.derivation_json ?? null,
    graphRoot: row.graph_root ?? null,
  };
}

/**
 * Return true if `aRoot` is declared strictly stronger than `bRoot`
 * (directly or transitively) within the edge set.
 * Uses iterative BFS to avoid call-stack blowup on large graphs.
 */
function isStricterThan(
  aRoot: string,
  bRoot: string,
  edgeSet: ReadonlySet<string>,
  allRoots: readonly string[],
): boolean {
  const visited = new Set<string>();
  const queue: string[] = [aRoot];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const id of allRoots) {
      if (!visited.has(id) && edgeSet.has(`${current}|${id}`)) {
        if (id === bRoot) return true;
        queue.push(id);
      }
    }
  }
  return false;
}

/**
 * Convert a Uint8Array to a lowercase hex string.
 * Each file defines its own private copy — codebase pattern from merkle.ts:107.
 * (DEC-V2-BOOTSTRAP-BYTESTOHEX-001)
 */
function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]?.toString(16).padStart(2, "0");
  }
  return hex;
}

// ---------------------------------------------------------------------------
// Public constructor
// ---------------------------------------------------------------------------

/**
 * Options for opening a registry.
 */
export interface RegistryOptions {
  /**
   * Embedding provider to use. Defaults to the local transformers.js provider
   * (Xenova/bge-small-en-v1.5, 384 dimensions).
   */
  embeddings?: EmbeddingProvider | undefined;

  /**
   * When true, automatically trigger a full registry rebuild (re-embed all blocks)
   * if a cross-provider model mismatch is detected at query time.
   *
   * @decision DEC-EMBED-MODEL-MIGRATION-001
   * @title autoRebuild is explicit opt-in only; default is fail-loud
   * @status accepted (issue #338, WI-EMBED-MODEL-MIGRATION-PATH)
   * @rationale Sacred Practice #5 (loud failure): silent auto-rebuild could mask
   *   stale-vector issues and corrupt user state. This option is intended for CI
   *   and clean-rebuild workflows only — not for interactive use. The default
   *   behavior (false) preserves the loud-failure invariant: a mismatch throws
   *   with the enriched error message naming the stored model, current model, and
   *   exact remediation command. DEC-EMBED-010 is PRESERVED even when autoRebuild
   *   is true: the rebuild replaces stale vectors with correct ones for the current
   *   provider, restoring consistency rather than bypassing the check.
   *
   * NOT added to CliOptions or registry-init — this is programmatic API only.
   *
   * @default false
   */
  autoRebuild?: boolean | undefined;

  /**
   * Optional fire-and-forget commons-push hook (WI-794 slice 3 /
   * DEC-COMMONS-SUBMIT-AT-STOREBLOCK-001). When set AND a `storeBlock()` call
   * results in a novel insert (sqlite changes > 0), the hook is invoked
   * synchronously-but-not-awaited with the just-stored BlockTripletRow.
   *
   * The hook MUST NOT throw and MUST NOT block — exceptions are swallowed by
   * the seam to preserve storeBlock's latency contract. Callers wire this to
   * `createCommonsSubmitter(...)` from `@yakcc/federation`.
   *
   * When omitted, no push fires (the registry stays entirely local). The
   * registry layer does not gate on air-gapped or :memory: itself — that
   * policy lives at the caller (CLI), which decides whether to construct a
   * submitter at all.
   */
  commonsSubmit?: ((row: BlockTripletRow) => void) | undefined;
}

/**
 * Open (or create) a Yakcc registry at the given filesystem path.
 *
 * Opens the SQLite database at `path`, loads the sqlite-vec extension, and
 * applies schema migrations. If the file does not exist, it is created.
 *
 * Pass `":memory:"` as `path` for an in-process database with no disk I/O
 * (useful for tests).
 *
 * Fails loudly if the database cannot be opened or the vec extension cannot
 * be loaded — no silent in-memory fallback (DEC-STORAGE-FAIL-LOUD-001).
 *
 * @param path    - Filesystem path to the registry database file, or ":memory:".
 * @param options - Optional configuration including embedding provider.
 */
/**
 * Open a copy of a registry file, for reading (#1291). Opening a registry migrates it in place, so a
 * registry read as a source (a shipped corpus, the committed bootstrap registry) is opened as a
 * temporary copy: the file itself is never written. The copy is removed on close.
 */
export async function openRegistrySnapshot(
  path: string,
  options?: RegistryOptions,
): Promise<Registry> {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-registry-snapshot-"));
  const copy = join(dir, basename(path));
  copyFileSync(path, copy);
  let registry: Registry;
  try {
    registry = await openRegistry(copy, options);
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  const close = registry.close.bind(registry);
  return Object.assign(registry, {
    close: async (): Promise<void> => {
      try {
        await close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  });
}

export async function openRegistry(path: string, options?: RegistryOptions): Promise<Registry> {
  // Open the SQLite database. better-sqlite3 throws synchronously on failure.
  const db = new Database(path);

  // Enable WAL mode for better concurrent read performance.
  db.pragma("journal_mode = WAL");
  // @decision DEC-V2-OCCURRENCE-WRITE-PERF-002
  // @title Set synchronous=NORMAL for the registry (WAL already on)
  // @status decided (WI-V2-BOOTSTRAP-PERF-OCCURRENCES / issue #377)
  // @rationale
  //   WAL mode was already enabled above. The default synchronous=FULL forces an
  //   fsync on every transaction commit, which is the dominant I/O cost during
  //   bootstrap (~145 commits × fsync overhead). NORMAL+WAL is safe here because:
  //   (a) the registry is rebuilt from source on every bootstrap — a crash that
  //       loses the partially-written registry is recoverable by re-running; and
  //   (b) WAL still guarantees transaction atomicity (partial transactions roll
  //       back); only the "flush to durable media on every commit" guarantee is
  //       relaxed. NORMAL is the idiomatic SQLite setting for write-heavy workloads
  //       where durability-on-crash is irrelevant. OFF was considered and rejected
  //       (evaluation contract §6 — forbidden shortcut).
  db.pragma("synchronous = NORMAL");
  // @decision DEC-WAL-BUSY-TIMEOUT-001
  // @title Set busy_timeout = 5000ms so SQLite retries on lock contention
  // @status decided (WI-777 — SQLite concurrency hardening)
  // @rationale The WAL single-writer contract means concurrent writers (e.g. two
  //   `yakcc shave` processes against the same registry) will occasionally block
  //   at the SQLite layer. Without busy_timeout, SQLITE_BUSY is returned immediately,
  //   surfacing a cryptic error to the user. With 5000ms the DB retries internally
  //   for up to 5s before giving up. For contention windows >5s the advisory write
  //   lock (acquireWriteLock) kicks in first and produces a clear diagnostic.
  db.pragma("busy_timeout = 5000");
  // Enable foreign key enforcement.
  db.pragma("foreign_keys = ON");

  // Load the sqlite-vec extension (throws if unavailable).
  sqliteVec.load(db);
  ensureSchemaVersionRow(db);
  const preMigrationVersion = readSchemaVersion(db);

  // Apply schema migrations (idempotent).
  // applyMigrations handles DDL for all migrations including 2→3 (adds the
  // canonical_ast_hash column) and 3→4 (adds parent_block_root). The
  // version-3 backfill and version bump are performed here because this
  // layer has access to canonicalAstHash() from @yakcc/contracts (schema.ts
  // is pure DDL and does not import it).
  applyMigrations(db);
  if (preMigrationVersion < 3) {
    const rowsToBackfill = db
      .prepare<[], { block_merkle_root: string; impl_source: string }>(
        "SELECT block_merkle_root, impl_source FROM blocks WHERE canonical_ast_hash = ''",
      )
      .all();

    const updateHash = db.prepare<[string, string]>(
      "UPDATE blocks SET canonical_ast_hash = ? WHERE block_merkle_root = ?",
    );

    // Bump to SCHEMA_VERSION (not just 3): applyMigrations already ran migration 4
    // and bumped the DB to SCHEMA_VERSION. The backfill is a prerequisite for all
    // migrations ≥ 3, so after completing it the version must reflect the full
    // applied migration chain, not just the migration-3 milestone.
    const backfillTxn = db.transaction(() => {
      for (const r of rowsToBackfill) {
        updateHash.run(canonicalAstHash(r.impl_source), r.block_merkle_root);
      }
      db.prepare("UPDATE schema_version SET version = ?").run(SCHEMA_VERSION);
    });
    backfillTxn();
  }

  // Resolve the embedding provider: use provided, or check env vars, or use local default.
  // Priority: explicit options.embeddings > YAKCC_EMBEDDING_PROVIDER env var > local BGE-small.
  // Track whether the caller expressed explicit provider intent — used below to
  // decide whether a stored/current mismatch should fail-loud or silently use
  // the stored model (issue #811: non-embedding paths like `registry init` open
  // the registry without caring about embeddings; they must not blow up just
  // because the registry was seeded with a different model than the BGE default).
  let embeddingProvider: EmbeddingProvider;
  const callerSetExplicitProvider =
    options?.embeddings !== undefined || process.env.YAKCC_EMBEDDING_PROVIDER !== undefined;
  if (options?.embeddings !== undefined) {
    embeddingProvider = options.embeddings;
  } else {
    const contracts = await import("@yakcc/contracts");
    const envProvider = contracts.resolveEmbeddingProviderFromEnv();
    embeddingProvider = envProvider ?? contracts.createLocalEmbeddingProvider();
  }

  // @decision DEC-EMBED-REGISTRY-META-001: Check stored model ID at open time.
  // After migration 11 the registry_meta table exists. We read the stored
  // embedding_model_id and compare it against the current provider's modelId.
  // Mismatch with existing embeddings → throw a clear error pointing at rebuild.
  // No stored ID (fresh registry or pre-v11 first open) → store the current one.
  // @decision DEC-EMBED-REGISTRY-META-002 (closes #811): the open-time guard only
  // fail-louds when the CALLER set an explicit provider (options.embeddings or
  // YAKCC_EMBEDDING_PROVIDER). When neither is set, the caller has no embedding
  // intent — non-embedding CLI paths (registry init, propose, bootstrap) just
  // need the file open; they must not throw on a stored/default mismatch.
  // In that case we trust the stored model and leave it unchanged; the attached
  // default embeddingProvider is only exercised when someone actually embeds.
  const storedModelIdRow = db
    .prepare<[string], { value: string }>("SELECT value FROM registry_meta WHERE key = ?")
    .get("embedding_model_id");
  const storedModelId: string | null = storedModelIdRow?.value ?? null;

  if (storedModelId !== null && storedModelId !== embeddingProvider.modelId) {
    // Check whether any embeddings actually exist — if the registry is empty,
    // there's nothing to mismatch and we can just update the metadata.
    const embCount =
      (
        db.prepare<[], { n: number }>("SELECT COUNT(*) as n FROM contract_embeddings").get() as
          | { n: number }
          | undefined
      )?.n ?? 0;

    // @decision DEC-EMBED-REGISTRY-META-001: autoRebuild bypasses mismatch throw.
    // When autoRebuild is true (explicit opt-in), the caller is about to rebuild
    // anyway (e.g. `yakcc registry rebuild`). Suppress the throw so the registry
    // opens successfully; rebuildRegistry will fix the vectors immediately after.
    if (embCount > 0 && !(options?.autoRebuild ?? false) && callerSetExplicitProvider) {
      throw Object.assign(
        new Error(
          `Registry was embedded with model "${storedModelId}", but the current provider uses "${embeddingProvider.modelId}". Run \`yakcc registry rebuild\` to re-embed with the current provider, or set YAKCC_EMBEDDING_PROVIDER and model env vars to match the stored model.`,
        ),
        { reason: "embedding_model_mismatch" },
      );
    }
  }

  // Upsert the current provider's metadata so future opens can detect mismatches.
  // @decision DEC-EMBED-REGISTRY-META-002 (closes #811): only overwrite the stored
  // model when the caller expressed explicit intent (options.embeddings or
  // YAKCC_EMBEDDING_PROVIDER), OR when nothing is stored yet (fresh registry).
  // Otherwise we leave the stored model as-is so a default `openRegistry` call
  // from a non-embedding path (registry init, propose, etc.) does not silently
  // rewrite the stored model id from e.g. "yakcc/offline-blake3-stub" to BGE.
  const shouldUpdateStored = storedModelId === null || callerSetExplicitProvider;
  if (shouldUpdateStored) {
    db.prepare("INSERT OR REPLACE INTO registry_meta(key, value) VALUES (?, ?)").run(
      "embedding_model_id",
      embeddingProvider.modelId,
    );
    db.prepare("INSERT OR REPLACE INTO registry_meta(key, value) VALUES (?, ?)").run(
      "embedding_dimension",
      String(embeddingProvider.dimension),
    );
  }

  reportIncompleteRebuild(db);

  return new SqliteRegistry(
    db,
    embeddingProvider,
    options?.autoRebuild ?? false,
    options?.commonsSubmit,
  );
}

/** Set by `recreateEmbeddingsTable`; cleared by the first open at which every block has a vector. */
const REBUILD_PENDING_KEY = "embeddings_rebuild_pending";

/**
 * A rebuild empties the vectors first (`storeBlock` embeds only a spec with none), so one cut off
 * midway leaves blocks a search cannot find. Each open after it says how many, until a rebuild
 * completes; then the marker is removed (the steward, #1667 12-26 14:45). Costs one key lookup on
 * a registry with no rebuild pending.
 */
function reportIncompleteRebuild(db: Database.Database): void {
  const pending = db
    .prepare<[string], { value: string }>("SELECT value FROM registry_meta WHERE key = ?")
    .get(REBUILD_PENDING_KEY);
  if (pending === undefined) return;
  const missing =
    db
      .prepare<[], { n: number }>(
        "SELECT COUNT(*) AS n FROM blocks b WHERE NOT EXISTS (SELECT 1 FROM contract_embeddings e WHERE e.spec_hash = b.spec_hash)",
      )
      .get()?.n ?? 0;
  if (missing === 0) {
    db.prepare("DELETE FROM registry_meta WHERE key = ?").run(REBUILD_PENDING_KEY);
    return;
  }
  process.stderr.write(
    `yakcc: rebuild incomplete: ${missing} block${missing === 1 ? " has" : "s have"} no vector; run \`yakcc registry rebuild\` again\n`,
  );
}

// ---------------------------------------------------------------------------
// Internal re-export for schema inspection (tests only)
// ---------------------------------------------------------------------------

export { canonicalize };

interface NoticeDbRow {
  pkg: string;
  file: string | null;
  text: string | null;
  copyright: string;
  author: string | null;
}

/** A stored notice row. A copyright column that is not a list of strings is refused, not read as none. */
function noticeOf(r: NoticeDbRow): PackageNoticeRow {
  const v = JSON.parse(r.copyright) as unknown;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string"))
    throw new Error(`package_notices: the copyright of ${r.pkg} is not a list of strings`);
  return { file: r.file, text: r.text, copyright: v as string[], author: r.author };
}
