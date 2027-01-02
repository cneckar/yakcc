// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: Apache-2.0
// @decision DEC-STORAGE-009: SQLite + sqlite-vec for registry storage.
// Status: decided (MASTER_PLAN.md DEC-STORAGE-009)
// Rationale: Single-file local store; vector index (vec0 virtual table) in the
// same DB; embeds cleanly into a CLI. Federation in v1 layers on top, not under.

// @decision DEC-NO-OWNERSHIP-011: No author, author_email, signature, or any
// ownership-shaped column in any table. This is a hard project invariant.
// Status: decided (MASTER_PLAN.md DEC-NO-OWNERSHIP-011)

// @decision DEC-SCHEMA-VEC0-001: Use sqlite-vec vec0 virtual table for the
// vector index. Status: decided (WI-003)
// Rationale: vec0 supports arbitrary-length FLOAT vectors and KNN queries
// via "WHERE embedding MATCH ? AND k = N ORDER BY distance". It co-locates the
// vector index with the relational tables in one file, which is the v0 goal.

// @decision DEC-SCHEMA-MIGRATION-002: Migration 1→2 is a clean re-create.
// Status: decided (WI-T03, MASTER_PLAN.md DEC-TRIPLET-IDENTITY-020)
// Rationale: The seed corpus has not been published externally, so re-deriving
// BlockMerkleRoot is acceptable. The v0 `contracts` and `implementations` tables
// are dropped entirely; no transition view or dual-table coexistence is allowed
// (Sacred Practice #12, Evaluation Contract forbidden shortcuts).

/**
 * @decision DEC-V2-FOREIGN-BLOCK-SCHEMA-001 (sub-A: column-on-blocks form)
 * @status decided (WI-V2-04 L2)
 * @rationale Foreign blocks live as discriminated rows on the existing blocks
 *            table per Sacred Practice #12 (single source of truth) — NO
 *            parallel foreign_blocks table (I-X6). Foreign-specific fields are
 *            nullable columns; the kind discriminator + storage-layer guard
 *            enforce the invariant: kind='foreign' => foreign_pkg IS NOT NULL
 *            AND foreign_export IS NOT NULL (L2-I3). The DEFAULT 'local' covers
 *            all pre-v6 rows without a backfill UPDATE (forbidden shortcut).
 *            The block_foreign_refs table tracks per-block foreign-dependency
 *            trees for the provenance manifest (L2 schema primitive; population
 *            deferred to L4 CLI policy layer). SCHEMA_VERSION bumped 5 → 6.
 * @scope WI-V2-04 L2; foreign-row insertion paths land in L4 (CLI policy).
 */

/**
 * @decision DEC-V2-REGISTRY-SCHEMA-BUMP-001
 * @title SCHEMA_VERSION 6 → 7 for source-file provenance and workspace-plumbing table
 * @status decided (WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P1)
 * @rationale P1 adds three nullable provenance columns to the blocks table
 *   (source_pkg, source_file, source_offset) and a new workspace_plumbing table.
 *   Migration is single-phase pure DDL (no business-logic backfill): new columns
 *   default to NULL for all pre-v7 rows; canonical-corpus provenance is populated
 *   by the bootstrap re-run, not an in-migration UPDATE statement.
 *   `openRegistry()` runs the migration on schema-version-bump (existing pattern).
 */

/**
 * Current schema version. Increment by 1 whenever a migration is added.
 * The `schema_version` table stores the applied version; `applyMigrations`
 * no-ops when `currentVersion >= SCHEMA_VERSION`.
 *
 * L2-I2 invariant: this constant must equal the highest MIGRATION_N_DDL number
 * (currently 11 after the v10 → v11 migration adding registry_meta table;
 * DEC-EMBED-REGISTRY-META-001 / WI-778-BYO-EMBEDDING / issue #778).
 *
 * @decision DEC-V2-REGISTRY-SCHEMA-BUMP-V9-001
 * @title SCHEMA_VERSION 8 → 9; single-phase additive migration adding block_occurrences table
 * @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
 * @rationale Pure DDL addition; no backfill required (new table starts empty;
 *   bootstrap re-run populates block_occurrences for each file processed).
 *   Atom content (blocks table) stays monotonic with INSERT OR IGNORE.
 *   Atom occurrences (block_occurrences) are refreshed per-file on every
 *   bootstrap pass via atomic delete-then-insert (DEC-V2-OCCURRENCE-DELETE-INSERT-001).
 *
 * @decision DEC-V2-REGISTRY-SCHEMA-BUMP-V10-001
 * @title SCHEMA_VERSION 9 → 10; single-phase additive migration adding source_file_state table
 * @status decided (issue #363 / wi-363-shave-cache)
 * @rationale Pure DDL addition; no backfill required (new table starts empty;
 *   rows accrete on each cache-miss shave write during bootstrap). The table
 *   stores per-file BLAKE3-256 content hashes enabling the bootstrap fast path
 *   to skip re-shaving unchanged files (DEC-V2-SHAVE-CACHE-STORAGE-001).
 *   Two-phase migration is over-engineered: starting empty, no partial-state risk.
 *
 * @decision DEC-EMBED-REGISTRY-META-001
 * @title SCHEMA_VERSION 10 → 11; single-phase additive migration adding registry_meta table
 * @status accepted (WI-778-BYO-EMBEDDING, issue #778)
 * @rationale BYO embedding model (hosted OpenAI/Voyage/OpenAI-compatible) requires the
 *   registry to persistently store which embedding model was used so that:
 *   (a) a mismatch between the stored model and the current provider is detected at
 *       `openRegistry` time (not just at `findCandidatesByQuery` time), and
 *   (b) `yakcc registry rebuild` can update the stored model ID after migrating all
 *       embeddings to a new provider.
 *   The registry_meta table is a generic key-value store (key TEXT PRIMARY KEY,
 *   value TEXT) covering "embedding_model_id" and "embedding_dimension" initially.
 *   Pure DDL addition; no backfill required (openRegistry writes the initial row on
 *   first open; rebuild updates it). CREATE TABLE IF NOT EXISTS is idempotent.
 */
/**
 * @decision DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001
 * @title SCHEMA_VERSION 11 → 12; single-phase additive migration adding submitted_at column
 *        on the blocks table for the commons-push local queue (WI-794 slice 1)
 * @status decided (WI-794 slice 1)
 * @rationale
 *   #794 wires every novel storeBlock to an async POST to registry.yakcc.com. The local
 *   queue is the offline-tolerance mechanism: when the commons is unreachable, the atom
 *   is stored locally with `submitted_at = NULL`. A later CLI invocation that reaches
 *   the network can list unsubmitted blocks and POST them. This slice ships only the
 *   schema column + the two helpers (`listUnsubmittedBlocks`, `markBlockSubmitted`);
 *   the actual push wiring and server endpoint are subsequent slices.
 *
 *   Pure ALTER TABLE ADD COLUMN; SQLite makes this O(1). Default is NULL (= unsubmitted).
 *   Existing rows become valid queue entries — the first run after migration treats every
 *   pre-existing atom as needing submission, matching the issue's "anonymous public
 *   commons accepts all valid atoms" stance.
 *
 *   ALTER TABLE ADD COLUMN is NOT idempotent under "IF NOT EXISTS" syntax (SQLite has no
 *   such clause for ADD COLUMN). The migration guards by checking PRAGMA table_info first.
 *
 * @decision DEC-PROOF-REGISTRY-TABLES-001
 * @title SCHEMA_VERSION 12 → 13; additive migration adding proof incentive marketplace tables
 * @status decided (WI-1081 / issue #1081 / plans/proof-incentive-layer.md §4 Slice B)
 * @rationale
 *   The proof incentive layer (§3 of plans/proof-incentive-layer.md) separates atom identity
 *   (immutable, content-addressed by BlockMerkleRoot) from bounty/stake/attestation state
 *   (mutable, keyed by BlockMerkleRoot). Putting mutable marketplace state inside the atom
 *   triplet would change the atom's BMR on every bounty event — a correctness violation.
 *   Five new tables hold the off-chain marketplace shell:
 *
 *   proof_bounties       — requester posts reward for a formal proof of a theorem against an atom.
 *   proof_claims         — claimant commits then reveals a proof artifact via commit-reveal.
 *   stake_ledger         — per-(account, unit) balance + locked amount for open claims.
 *   verifier_attestations — signed checker results from verifier daemons (Ed25519).
 *   reputation_ledger    — non-transferable per-account score (reputation-track default unit).
 *
 *   All atom-side FKs use atom_bmr (BlockMerkleRoot, TEXT) rather than an integer surrogate,
 *   so superseded atom versions can still resolve their open bounties via BMR history.
 *   Status fields are TEXT enums documented in column comments (not SQL CHECK constraints —
 *   consistent with existing tables in this schema per DEC-STORAGE-009 SQLite style).
 *   stake_ledger uses a composite PRIMARY KEY (account_id, unit) because an account can hold
 *   multiple stake denominations simultaneously.
 *   verifier_attestations.signature stores a base64-encoded Ed25519 signature as TEXT;
 *   signature verification is application-layer (proof-verifier daemon, Slice D).
 *
 *   Migration is pure DDL (CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS);
 *   all tables start empty. No backfill required. Closes #1081.
 *
 * @decision DEC-PROOF-RETRACTION-001
 * @title SCHEMA_VERSION 13 → 14; additive migration adding proof_retractions table
 * @status decided (WI-1087 / issue #1087 / plans/proof-incentive-layer.md §4 Slice F)
 * @rationale
 *   Counter-proof admission (Slice F) requires a new table to track retraction lifecycle
 *   independently of the original proof_claims row. Retractions are a separate economic
 *   event class: they have their own stake (≥2× the original), their own filing window
 *   (T_RETRACTION_MS = 90 days), and their own slash/reward disbursement rules.
 *
 *   WHY a separate table (not a status on proof_claims):
 *     1. A retraction is filed by a DIFFERENT actor than the original claimant, against
 *        a claim that is already in terminal VALID/ACCEPT state. Adding retraction state
 *        to proof_claims would create a dual-authority write on a row owned by a different actor.
 *     2. Multiple concurrent retractions on the same claim are allowed (each independent;
 *        first RETRACTED resolution is canonical). A column on proof_claims cannot represent
 *        N concurrent retractions.
 *     3. Retraction stake, retractor identity, and evidence artifact are distinct from the
 *        original claim's stake and artifact — separate rows avoid nullable-column ambiguity.
 *
 *   CONCURRENT RETRACTION POLICY (DEC-PROOF-RETRACTION-001 sub-decision):
 *     Multiple concurrent retractions on the same original_claim_id are permitted. Each
 *     retraction is an independent economic bet. Resolution: when any retraction resolves
 *     to RETRACTED, the original claim is annotated retracted; subsequent retractions on
 *     the same claim remain in PENDING and will each resolve (RETRACTED or REJECTED)
 *     independently — the first retractor to succeed receives the reward, later retractions
 *     are REJECTED (retractor stake forfeited, since the proof is already retracted).
 *
 *   SLASH DECAY:
 *     Slash fraction = exp(-ln(2) * elapsed_ms / RETRACTION_SLASH_HALF_LIFE_MS).
 *     At elapsed=0: full slash (fraction≈1.0). At elapsed=HALF_LIFE (30 days): slash fraction≈0.5.
 *     Retractor reward = slash_amount × RETRACTION_REWARD_FRACTION (default 0.5 of slashed).
 *     The remaining (1-RETRACTION_REWARD_FRACTION) of slashed amount goes to operator treasury.
 *
 *   Migration is pure DDL (CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS);
 *   table starts empty. No backfill required. Closes #1087.
 */
export const SCHEMA_VERSION = 39;

// ---------------------------------------------------------------------------
// Migration 0 → 1: initial schema (v0)
// ---------------------------------------------------------------------------

/**
 * SQL statements that constitute migration 1 (the initial v0 schema).
 * Applied on fresh DBs to bring them from version 0 to version 1.
 * On a DB that was already at v1, the `IF NOT EXISTS` guards are no-ops;
 * migration 2 then drops the v0 tables and replaces them.
 *
 * No ownership-shaped columns anywhere — DEC-NO-OWNERSHIP-011.
 */
const MIGRATION_1: readonly string[] = [
  // Version tracking table
  `CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL
  )`,

  "INSERT INTO schema_version(version) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM schema_version)",

  // ---------------------------------------------------------------------------
  // contracts — content-addressed contract storage (v0; dropped in migration 2)
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS contracts (
    id              TEXT    PRIMARY KEY,
    canonical_bytes BLOB    NOT NULL,
    spec_json       TEXT    NOT NULL,
    created_at      INTEGER NOT NULL
  )`,

  // ---------------------------------------------------------------------------
  // implementations — basic blocks linked to a contract (v0; dropped in migration 2)
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS implementations (
    id          TEXT    PRIMARY KEY,
    contract_id TEXT    NOT NULL REFERENCES contracts(id),
    source      TEXT    NOT NULL,
    created_at  INTEGER NOT NULL
  )`,

  `CREATE INDEX IF NOT EXISTS idx_implementations_contract_id
    ON implementations(contract_id)`,

  // ---------------------------------------------------------------------------
  // contract_embeddings — sqlite-vec virtual table (vec0) keyed on contract_id
  // Dropped and re-created in migration 2 keyed on spec_hash.
  // ---------------------------------------------------------------------------
  `CREATE VIRTUAL TABLE IF NOT EXISTS contract_embeddings USING vec0(
    contract_id TEXT PRIMARY KEY,
    embedding   FLOAT[384]
  )`,

  // ---------------------------------------------------------------------------
  // test_history — verification evidence per contract (v0 shape; updated in migration 2)
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS test_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id TEXT    NOT NULL REFERENCES contracts(id),
    suite_id    TEXT    NOT NULL,
    passed      INTEGER NOT NULL CHECK(passed IN (0, 1)),
    at          INTEGER NOT NULL
  )`,

  `CREATE INDEX IF NOT EXISTS idx_test_history_contract_id
    ON test_history(contract_id)`,

  // ---------------------------------------------------------------------------
  // runtime_exposure — provenance for runtime/production exposure (v0 shape)
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS runtime_exposure (
    contract_id   TEXT    PRIMARY KEY REFERENCES contracts(id),
    requests_seen INTEGER NOT NULL DEFAULT 0,
    last_seen     INTEGER
  )`,

  // ---------------------------------------------------------------------------
  // strictness_edges — declared partial ordering (v0 shape; updated in migration 2)
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS strictness_edges (
    stricter_id TEXT    NOT NULL REFERENCES contracts(id),
    looser_id   TEXT    NOT NULL REFERENCES contracts(id),
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (stricter_id, looser_id)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_strictness_edges_looser_id
    ON strictness_edges(looser_id)`,
];

// ---------------------------------------------------------------------------
// Migration 1 → 2: replace (contracts, implementations) with blocks
// ---------------------------------------------------------------------------

/**
 * SQL statements for migration 2.
 *
 * This is a clean re-create (DEC-SCHEMA-MIGRATION-002 / Sacred Practice #12):
 * - Drop the v0 `contracts`, `implementations`, and the v0-shaped tables that
 *   referenced them (`test_history`, `runtime_exposure`, `strictness_edges`).
 * - Drop and re-create `contract_embeddings` keyed on `spec_hash` instead of
 *   `contract_id` (two blocks sharing a spec share an embedding).
 * - Create the new `blocks` table keyed by `block_merkle_root`.
 * - Re-create the ancillary tables referencing `block_merkle_root`.
 *
 * Foreign-key enforcement is assumed to be enabled before this migration runs
 * (storage.ts enables it via `PRAGMA foreign_keys = ON`). HOWEVER: we must
 * disable FKs temporarily to drop tables in the correct order, because
 * `strictness_edges`, `test_history`, and `runtime_exposure` reference
 * `contracts` which we want to drop. We use `PRAGMA foreign_keys = OFF` and
 * restore it after so that the drop sequence is order-independent.
 *
 * Execution order:
 *   1. Disable FKs (for drop safety)
 *   2. Drop dependent v0 tables: strictness_edges, test_history, runtime_exposure
 *   3. Drop v0 embeddings virtual table
 *   4. Drop v0 implementations table + index
 *   5. Drop v0 contracts table
 *   6. Create new blocks table + spec_hash index
 *   7. Re-create contract_embeddings keyed on spec_hash
 *   8. Re-create test_history, runtime_exposure, strictness_edges on block_merkle_root
 *   9. Re-enable FKs
 */
const MIGRATION_2: readonly string[] = [
  // Step 1: disable FK enforcement for the drop sequence.
  "PRAGMA foreign_keys = OFF",

  // Step 2: drop ancillary v0 tables that reference contracts.
  "DROP TABLE IF EXISTS strictness_edges",
  "DROP INDEX IF EXISTS idx_strictness_edges_looser_id",
  "DROP TABLE IF EXISTS runtime_exposure",
  "DROP TABLE IF EXISTS test_history",
  "DROP INDEX IF EXISTS idx_test_history_contract_id",

  // Step 3: drop v0 embeddings virtual table.
  "DROP TABLE IF EXISTS contract_embeddings",

  // Step 4: drop v0 implementations table.
  "DROP INDEX IF EXISTS idx_implementations_contract_id",
  "DROP TABLE IF EXISTS implementations",

  // Step 5: drop v0 contracts table.
  "DROP TABLE IF EXISTS contracts",

  // Step 6: create new blocks table.
  // block_merkle_root: BLAKE3(spec_hash || impl_hash || proof_root) — hex, 64 chars.
  // spec_hash:         BLAKE3(canonicalize(spec.yak)) — hex, 64 chars, not unique.
  // spec_canonical_bytes: stored to avoid re-canonicalization on read.
  // impl_source:       impl.ts text.
  // proof_manifest_json: manifest.json serialized.
  // level:             L0/L1/L2/L3 per the block's declared verification level.
  // created_at:        Unix epoch milliseconds.
  // No ownership-shaped columns — DEC-NO-OWNERSHIP-011.
  `CREATE TABLE IF NOT EXISTS blocks (
    block_merkle_root    TEXT    PRIMARY KEY,
    spec_hash            TEXT    NOT NULL,
    spec_canonical_bytes BLOB    NOT NULL,
    impl_source          TEXT    NOT NULL,
    proof_manifest_json  TEXT    NOT NULL,
    level                TEXT    NOT NULL CHECK(level IN ('L0','L1','L2','L3')),
    created_at           INTEGER NOT NULL
  )`,

  "CREATE INDEX IF NOT EXISTS idx_blocks_spec_hash ON blocks(spec_hash)",

  // Step 7: re-create contract_embeddings keyed on spec_hash.
  // Two blocks with the same spec_hash share a spec, so they share an embedding.
  // Embedding dimensionality 384 matches Xenova/all-MiniLM-L6-v2 (DEC-EMBED-010).
  `CREATE VIRTUAL TABLE IF NOT EXISTS contract_embeddings USING vec0(
    spec_hash TEXT PRIMARY KEY,
    embedding FLOAT[384]
  )`,

  // Step 8: re-create ancillary tables referencing block_merkle_root.

  // test_history — verification evidence per block.
  // block_merkle_root: FK → blocks.block_merkle_root.
  `CREATE TABLE IF NOT EXISTS test_history (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    block_merkle_root TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
    suite_id          TEXT    NOT NULL,
    passed            INTEGER NOT NULL CHECK(passed IN (0, 1)),
    at                INTEGER NOT NULL
  )`,

  `CREATE INDEX IF NOT EXISTS idx_test_history_block_merkle_root
    ON test_history(block_merkle_root)`,

  // runtime_exposure — production usage counts per block.
  // block_merkle_root: FK → blocks.block_merkle_root.
  `CREATE TABLE IF NOT EXISTS runtime_exposure (
    block_merkle_root TEXT    PRIMARY KEY REFERENCES blocks(block_merkle_root),
    requests_seen     INTEGER NOT NULL DEFAULT 0,
    last_seen         INTEGER
  )`,

  // strictness_edges — declared partial ordering between block specs.
  // stricter/looser reference block_merkle_root values; the edge means
  // the block at stricter_root satisfies a strictly stronger spec than the
  // block at looser_root.
  `CREATE TABLE IF NOT EXISTS strictness_edges (
    stricter_root TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
    looser_root   TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (stricter_root, looser_root)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_strictness_edges_looser_root
    ON strictness_edges(looser_root)`,

  // Step 9: re-enable FK enforcement.
  "PRAGMA foreign_keys = ON",
];

// ---------------------------------------------------------------------------
// Migration 2 → 3: add canonical_ast_hash column + index
// ---------------------------------------------------------------------------

// @decision DEC-REGISTRY-AST-HASH-002: Add canonical_ast_hash to blocks table.
// Status: decided (WI-012-02)
// Rationale: The canonical AST hash allows deduplication and cross-spec reuse
// detection: two impls that are semantically equivalent under AST
// canonicalization share this hash even if their source text differs. Stored
// as a TEXT column (64 hex chars) with a non-unique index to support
// findByCanonicalAstHash lookups. Default '' on ADD COLUMN is required by
// SQLite (not null columns added via ALTER TABLE must have a default); the
// backfill walk then fills in the real values before bumping the version.
// The migration is idempotent: re-running on a v3 DB is a no-op.

/**
 * SQL statements for migration 3.
 *
 * Adds `canonical_ast_hash TEXT NOT NULL DEFAULT ''` to the `blocks` table
 * and creates a non-unique index on it.
 *
 * SQLite requires a default value for NOT NULL columns added via ALTER TABLE.
 * The empty string default is a sentinel; the backfill in `applyMigrations`
 * immediately walks every existing row and updates it with the real hash
 * before bumping schema_version to 3.
 *
 * On a fresh DB (no existing rows) the backfill walk is a no-op.
 */
const MIGRATION_3_DDL: readonly string[] = [
  `ALTER TABLE blocks ADD COLUMN canonical_ast_hash TEXT NOT NULL DEFAULT ''`,
  "CREATE INDEX IF NOT EXISTS idx_blocks_canonical_ast_hash ON blocks(canonical_ast_hash)",
];

// ---------------------------------------------------------------------------
// Migration 3 → 4: add parent_block_root column + index
// ---------------------------------------------------------------------------

// @decision DEC-REGISTRY-PARENT-BLOCK-004: Add parent_block_root to blocks table.
// Status: decided (WI-014-04)
// Rationale: Provenance manifest must surface parent-block lineage for atoms shaved
// from a recursion tree (v0.7 acceptance item (e)). The column is NULL for root
// blocks (hand-authored seeds, shave's top-level proposals) and non-NULL for
// atoms that were shaved from a parent block. Population (passing parent-block
// hashes through shave persistence) is a follow-up; for now the column always
// stores NULL. Indexed for O(log n) lineage walks.
// The migration is idempotent: a try/catch on the duplicate-column error handles
// partial-migration recovery (crash between ADD COLUMN and the version bump).

/**
 * SQL statements for migration 4.
 *
 * Adds `parent_block_root TEXT NULL` to the `blocks` table and creates a
 * non-unique index on it to support lineage walks.
 *
 * NULL means "this block is the root of its recursion tree" (e.g. hand-authored
 * seed blocks, or shave's top-level proposal). A non-NULL value is the
 * BlockMerkleRoot of the recursion-tree parent from which this atom was shaved.
 *
 * Unlike migration 3 (which requires a backfill via a business-logic function),
 * migration 4 is purely DDL — the column defaults to NULL for all existing rows,
 * which is the correct sentinel value. No backfill is needed, so `applyMigrations`
 * bumps `schema_version` to 4 directly (no two-phase split like migration 3).
 */
const MIGRATION_4_DDL: readonly string[] = [
  // parent_block_root: BlockMerkleRoot of the recursion-tree parent for shaved atoms.
  // NULL means "this is the root of its recursion tree" (e.g. hand-authored seed
  // blocks, or shave's top-level proposal). Indexed for quick lineage walks.
  "ALTER TABLE blocks ADD COLUMN parent_block_root TEXT NULL",
  "CREATE INDEX IF NOT EXISTS idx_blocks_parent_block_root ON blocks(parent_block_root)",
];

// ---------------------------------------------------------------------------
// Migration 4 → 5: add block_artifacts table (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002)
// ---------------------------------------------------------------------------

// @decision DEC-V1-FEDERATION-WIRE-ARTIFACTS-002: Add block_artifacts table.
// Status: decided (MASTER_PLAN.md WI-022)
// Rationale: BlockTripletRow.artifacts closes the gap between the contracts
// blockMerkleRoot() formula (which has folded artifact bytes since v0.6) and
// the storage/shave persist path (which computed the formula with bytes but
// then dropped them). The table is keyed by (block_merkle_root, path) with a
// composite PRIMARY KEY, matching the manifest's declared path set.
// declaration_index preserves manifest order for deterministic Map hydration.
//
// Migration note: pre-WI-022 rows had their merkle root computed against
// whatever artifact bytes the persister had at write time. Back-deriving bytes
// for those rows risks producing a different Map and invalidating the stored
// root. The migration therefore backfills zero rows per pre-existing block
// (empty Map at hydrate time). Pre-WI-022 rows are NOT federation-eligible
// by construction (wire integrity gate will reject them); they are NOT
// corrupted in the local registry.
//
// Idempotency note: CREATE TABLE IF NOT EXISTS is used, so the migration is
// naturally idempotent — no try/catch needed for the CREATE TABLE statement
// itself. The version bump to 5 is the only state change that needs recovery
// semantics (a crash between the CREATE TABLE and the version bump leaves
// table present at version=4; re-entry runs CREATE TABLE IF NOT EXISTS as a
// no-op and bumps to 5 normally).

/**
 * SQL statements for migration 5.
 *
 * Creates the `block_artifacts` table that stores one row per artifact
 * entry of a block's proof manifest. Each row holds:
 *   - block_merkle_root: FK → blocks.block_merkle_root
 *   - path: the manifest-declared artifact path (e.g. "property_tests.ts")
 *   - bytes: the raw artifact bytes (BLOB)
 *   - declaration_index: position in manifest.artifacts array (0-based),
 *     used to reconstruct the Map in declaration order on hydration.
 *
 * Composite PRIMARY KEY (block_merkle_root, path) enforces uniqueness per
 * block+path combination and provides the idempotency guarantee for re-stores.
 *
 * No ownership-shaped columns — DEC-NO-OWNERSHIP-011.
 */
const MIGRATION_5_DDL: readonly string[] = [
  // block_artifacts: one row per artifact entry per block.
  // block_merkle_root: FK → blocks(block_merkle_root).
  // path: manifest-declared artifact path (e.g. "property_tests.ts").
  // bytes: raw artifact bytes, BLOB.
  // declaration_index: manifest.artifacts array position (0-based).
  // Composite PK enforces uniqueness; declaration_index enables ordered hydration.
  // No ownership columns — DEC-NO-OWNERSHIP-011.
  `CREATE TABLE IF NOT EXISTS block_artifacts (
    block_merkle_root TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
    path              TEXT    NOT NULL,
    bytes             BLOB    NOT NULL,
    declaration_index INTEGER NOT NULL,
    PRIMARY KEY (block_merkle_root, path)
  )`,
  // Non-unique index on block_merkle_root for efficient artifact hydration
  // (ORDER BY declaration_index) when loading all artifacts for a given block.
  "CREATE INDEX IF NOT EXISTS idx_block_artifacts_block_merkle_root ON block_artifacts(block_merkle_root)",
];

// ---------------------------------------------------------------------------
// Migration 5 → 6: add kind discriminator + foreign columns + block_foreign_refs
// (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 sub-A / WI-V2-04 L2)
// ---------------------------------------------------------------------------

// @decision DEC-V2-FOREIGN-BLOCK-SCHEMA-001 (sub-A: column-on-blocks form)
// Status: decided (WI-V2-04 L2)
// Rationale: See top-of-file annotation. Foreign blocks are discriminated rows
// on the existing blocks table. The four ADD COLUMN statements below are
// idempotent via try/catch (duplicate-column-name swallowed, as in migration 3/4).
// block_foreign_refs is a new table — CREATE TABLE IF NOT EXISTS is naturally
// idempotent. All FK references use blocks.block_merkle_root (L2-I1: no other
// package issues ALTER TABLE against blocks; this is the single authority).

/**
 * SQL statements for migration 6.
 *
 * 1. `kind TEXT NOT NULL DEFAULT 'local'` — discriminator column on blocks.
 *    DEFAULT 'local' ensures every pre-v6 row is correctly labelled without a
 *    backfill UPDATE. kind='foreign' requires foreign_pkg/foreign_export IS NOT
 *    NULL (enforced at the storage-layer guard in storage.ts, not in SQL, because
 *    SQLite CHECK with cross-column NOT NULL requires a constraint that is awkward
 *    to add after the fact; the application-level guard is the authority per L2-I3).
 *
 * 2. `foreign_pkg TEXT` — nullable; npm package or Node built-in specifier.
 *    Non-NULL only when kind='foreign'.
 *
 * 3. `foreign_export TEXT` — nullable; exported symbol name at the use site.
 *    Non-NULL only when kind='foreign'.
 *
 * 4. `foreign_dts_hash TEXT` — nullable; optional BLAKE3 of the .d.ts declaration
 *    text. Absent for blocks that did not snapshot their d.ts at storage time.
 *
 * 5. `block_foreign_refs` table — tracks the foreign-dependency tree of each
 *    non-foreign block. One row per foreign atom referenced at declaration_index N
 *    in a parent block's impl/spec. Keyed by (parent_block_root, declaration_index).
 *    FKs reference blocks.block_merkle_root so orphaned refs are rejected.
 *
 * Idempotency:
 *   - The four ADD COLUMN statements use try/catch (not IF NOT EXISTS — SQLite
 *     lacks that for ALTER TABLE). Matches migration 3/4 pattern.
 *   - CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS are naturally idempotent.
 *   - A crash between any statement and the version bump (in applyMigrations) is safe:
 *     re-entry absorbs duplicate-column errors, re-runs the CREATE TABLE/INDEX as
 *     no-ops, and bumps the version.
 *
 * No ownership-shaped columns — DEC-NO-OWNERSHIP-011.
 */
const MIGRATION_6_DDL: readonly string[] = [
  // Column 1: kind discriminator — 'local' (default) or 'foreign'.
  "ALTER TABLE blocks ADD COLUMN kind TEXT NOT NULL DEFAULT 'local'",

  // Column 2: npm package name / Node built-in specifier (foreign blocks only).
  "ALTER TABLE blocks ADD COLUMN foreign_pkg TEXT",

  // Column 3: exported symbol name at the use site (foreign blocks only).
  "ALTER TABLE blocks ADD COLUMN foreign_export TEXT",

  // Column 4: optional BLAKE3 of the .d.ts declaration text (foreign blocks only).
  "ALTER TABLE blocks ADD COLUMN foreign_dts_hash TEXT",

  // Table 5: per-block foreign-dependency manifest.
  // parent_block_root: FK → blocks.block_merkle_root (the non-foreign owner block).
  // foreign_block_root: FK → blocks.block_merkle_root (the foreign atom it references).
  // declaration_index: 0-based position of this foreign ref in the block's impl/spec.
  // Composite PK (parent_block_root, declaration_index) enforces at-most-one foreign
  // ref per position per block and provides the uniqueness contract for idempotent inserts.
  // No ownership columns — DEC-NO-OWNERSHIP-011.
  `CREATE TABLE IF NOT EXISTS block_foreign_refs (
    parent_block_root  TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
    foreign_block_root TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
    declaration_index  INTEGER NOT NULL,
    PRIMARY KEY (parent_block_root, declaration_index)
  )`,

  // Non-unique index on parent_block_root for getForeignRefs(merkleRoot) lookups
  // (ORDER BY declaration_index for deterministic hydration order).
  "CREATE INDEX IF NOT EXISTS idx_block_foreign_refs_parent ON block_foreign_refs(parent_block_root)",
];

// ---------------------------------------------------------------------------
// Migration 6 → 7: add source-file provenance columns + workspace_plumbing table
// (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001 /
//  DEC-V2-REGISTRY-SCHEMA-BUMP-001 / WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P1)
// ---------------------------------------------------------------------------

/**
 * @decision DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001
 * @title Three nullable provenance columns on blocks — source_pkg, source_file, source_offset
 * @status decided (WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P1)
 * @rationale Provenance is 1:1 with the FIRST observed atom occurrence. Nullable columns on
 *   the keyed row (not a side table) are consistent with the foreign-block pattern
 *   (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 sub-A). First-observed-wins via the existing
 *   INSERT OR IGNORE path in storeBlock — no UPDATE on conflict (forbidden shortcut per
 *   evaluation contract). NULL is correct for foreign atoms (kind='foreign') and for
 *   seed blocks, which have no workspace source. source_pkg is the workspace package dir
 *   (e.g. 'packages/cli'). source_file is the workspace-relative path of the originating
 *   .ts file. source_offset is the byte offset of the atom's implSource within source_file.
 *   These fields are NOT folded into blockMerkleRoot — provenance is metadata only.
 *
 * @decision DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001
 * @title Registry owns workspace_plumbing storage (option a)
 * @status decided (WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P1)
 * @rationale The registry is already the canonical authority for everything reproducible
 *   from `yakcc bootstrap` (Sacred Practice #12). A workspace_plumbing table makes the
 *   full workspace shape recoverable from the registry alone, preserving the
 *   "compile-self is content-addressed" property. P1 CREATES the table empty;
 *   P2 populates and consumes it. Options (b) copy-from-canonical and (c)
 *   commit-fixtures were rejected as parallel-authority violations.
 */
const MIGRATION_7_DDL: readonly string[] = [
  // Column 1: source package directory (e.g. 'packages/cli'). NULL for foreign atoms
  // and seed blocks. Non-NULL only for local blocks shaved during bootstrap.
  "ALTER TABLE blocks ADD COLUMN source_pkg TEXT",

  // Column 2: workspace-relative path of the originating .ts file
  // (e.g. 'packages/cli/src/commands/compile.ts'). NULL for foreign atoms and seed blocks.
  "ALTER TABLE blocks ADD COLUMN source_file TEXT",

  // Column 3: byte offset of the atom's implSource within source_file.
  // NULL when unknown. Used to order multiple atoms from the same file when
  // reconstructing source. NOT folded into blockMerkleRoot.
  "ALTER TABLE blocks ADD COLUMN source_offset INTEGER",

  // Table: workspace_plumbing — records files needed to make a compiled output bootable.
  // workspace_path: workspace-relative path, PRIMARY KEY (e.g. 'package.json').
  // content_bytes:  raw file bytes, BLOB.
  // content_hash:   BLAKE3(content_bytes), hex — indexed for dedup/integrity checks.
  // created_at:     Unix epoch milliseconds of insertion.
  //
  // P1 CREATES the table empty. P2 populates it during bootstrap and consumes it
  // in compile-self to materialise the workspace shape in the output directory.
  // No ownership columns — DEC-NO-OWNERSHIP-011.
  `CREATE TABLE IF NOT EXISTS workspace_plumbing (
    workspace_path TEXT    PRIMARY KEY,
    content_bytes  BLOB    NOT NULL,
    content_hash   TEXT    NOT NULL,
    created_at     INTEGER NOT NULL DEFAULT 0
  )`,

  // Non-unique index on content_hash for deduplication checks.
  "CREATE INDEX IF NOT EXISTS idx_workspace_plumbing_hash ON workspace_plumbing(content_hash)",
];

// ---------------------------------------------------------------------------
// Migration 7 → 8: add source_file_glue table
// (DEC-V2-GLUE-CAPTURE-AUTHORITY-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V8-001 /
//  WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333)
// ---------------------------------------------------------------------------

/**
 * @decision DEC-V2-GLUE-CAPTURE-AUTHORITY-001
 * @title Per-file glue lives in a new source_file_glue table (option b); single
 *   concatenated blob per (source_pkg, source_file); boundaries derived from
 *   blocks.source_offset at consume time
 * @status decided (WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333)
 * @rationale
 *   Glue is the byte content of every source file that is NOT covered by any atom's
 *   implSource. It is stored as a single concatenated blob (not per-region rows)
 *   because the atom offsets are already authoritative in blocks.source_offset —
 *   storing region boundaries again would create a dual-authority violation
 *   (Sacred Practice #12). The consumer (compile-self) derives glue region boundaries
 *   from blocks.source_offset at reconstruction time.
 *
 *   Options rejected:
 *   (a) Extend workspace_plumbing — would create dual-authority for source .ts files
 *       (both plumbing whole-file row and atom rows). Sacred Practice #12 violation.
 *   (c) Promote glue to atoms — glue has no contract (no spec.yak); cannot be
 *       content-addressed in the BlockMerkleRoot formula. DEC-V2-GLUE-AWARE-SHAVE-001
 *       explicitly keeps glue project-local.
 *
 *   No ownership columns — DEC-NO-OWNERSHIP-011.
 *   No merkle-root column — glue is workspace-reconstruction metadata, not a
 *   registry citizen. content_hash is for dedup/integrity only (not a merkle root).
 *
 * @decision DEC-V2-REGISTRY-SCHEMA-BUMP-V8-001
 * @title SCHEMA_VERSION 7 → 8; single-phase additive migration matching the
 *   MIGRATION_7 pattern (CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS)
 * @status decided (WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333)
 * @rationale Pure DDL addition; no backfill required (new table starts empty;
 *   bootstrap re-run populates it). Same idempotent pattern as every prior migration.
 *   Existing tables and columns are unchanged. Schema bumped from 7 to 8.
 */
const MIGRATION_8_DDL: readonly string[] = [
  // source_file_glue: one row per source file, capturing all non-atom byte regions
  // as a single concatenated blob.
  //
  // source_pkg:    workspace package directory (e.g. 'packages/cli'). Part of PK.
  // source_file:   workspace-relative path (e.g. 'packages/cli/src/commands/foo.ts'). Part of PK.
  // content_hash:  BLAKE3-256 hex of content_blob — for integrity checks and dedup.
  // content_blob:  concatenated bytes of all non-atom regions in source order.
  //                Byte-spans (glue regions) are: [0, A1.start) ++ [A1.end, A2.start) ++ ...
  //                ++ [An.end, fileLen). The consumer reconstructs the original file by
  //                interleaving this blob with atom implSources using blocks.source_offset.
  // created_at:    Unix epoch milliseconds of first insertion.
  //
  // PRIMARY KEY (source_pkg, source_file): one row per source file.
  // INSERT OR REPLACE semantics for idempotent re-bootstrap.
  // No ownership columns — DEC-NO-OWNERSHIP-011.
  // No merkle-root column — DEC-V2-GLUE-AWARE-SHAVE-001 glue-stays-local invariant.
  `CREATE TABLE IF NOT EXISTS source_file_glue (
    source_pkg    TEXT    NOT NULL,
    source_file   TEXT    NOT NULL,
    content_hash  TEXT    NOT NULL,
    content_blob  BLOB    NOT NULL,
    created_at    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (source_pkg, source_file)
  )`,

  // Non-unique index on content_hash for deduplication checks and integrity scans.
  "CREATE INDEX IF NOT EXISTS idx_source_file_glue_hash ON source_file_glue(content_hash)",
];

// ---------------------------------------------------------------------------
// Migration 8 → 9: add block_occurrences table + indexes
// (DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001 / DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001 /
//  DEC-V2-REGISTRY-SCHEMA-BUMP-V9-001 / WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
// ---------------------------------------------------------------------------

/**
 * @decision DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001
 * @title Option (b): block_occurrences table replaces blocks.source_* per-occurrence semantics
 * @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
 * @rationale
 *   DEC-STORAGE-IDEMPOTENT-001 made storeBlock() use INSERT OR IGNORE keyed on
 *   block_merkle_root. After P1 added source_pkg/source_file/source_offset columns to
 *   the same row, first-observed-wins became load-bearing for location as well as
 *   content. That is the bug: block_merkle_root (content-identity) is correct as
 *   INSERT OR IGNORE; source_offset (per-occurrence position) is NOT correct as
 *   first-observed-wins when source files are edited and atoms shift.
 *
 *   Atom content (blocks) and atom occurrence (block_occurrences) are now two
 *   independently authoritative tables. The blocks.source_* columns become a
 *   write-once shim driven from the first occurrence observed; block_occurrences
 *   is the authoritative read source for per-file ranges.
 *
 *   Supersedes DEC-STORAGE-IDEMPOTENT-001 for occurrence semantics only.
 *   Content-identity semantics (INSERT OR IGNORE on blocks keyed by block_merkle_root)
 *   are unchanged.
 *
 * @decision DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001
 * @title block_occurrences table shape: PK (source_pkg, source_file, source_offset),
 *   FK on blocks(block_merkle_root), length materialized for reconstruction
 * @status decided (WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355)
 * @rationale
 *   PK (source_pkg, source_file, source_offset) makes each occurrence uniquely
 *   identifiable and supports the per-file delete-then-insert refresh pattern.
 *   FK on block_merkle_root enforces that an occurrence cannot reference a block
 *   that has not yet been stored (bootstrap order: storeBlock first, then
 *   replaceSourceFileOccurrences).
 *   length is materialized (not derived) so reconstruction does not need a join
 *   against blocks to compute range extents.
 *   Two indexes cover the two dominant read patterns:
 *     idx_block_occurrences_root — by block (cross-file sharing introspection)
 *     idx_block_occurrences_file — by file (reconstruction / glue computation)
 */
const MIGRATION_9_DDL: readonly string[] = [
  // block_occurrences: one row per occurrence of a block atom in a source file.
  //
  // source_pkg:        Workspace package directory (e.g. 'packages/cli').
  // source_file:       Workspace-relative path of the source file. Part of PK.
  // source_offset:     Byte offset of the atom's implSource within source_file.
  //                    Together with source_pkg and source_file, forms the PK.
  // length:            Byte length of the atom's implSource at write time.
  //                    Materialized so reconstruction does not need a join.
  // block_merkle_root: FK → blocks(block_merkle_root). The atom's content address.
  //                    Must be stored first (storeBlock before storeBlockOccurrence).
  //
  // PRIMARY KEY (source_pkg, source_file, source_offset): one row per atom position.
  // FOREIGN KEY (block_merkle_root) enforces referential integrity.
  // No ownership columns — DEC-NO-OWNERSHIP-011.
  `CREATE TABLE IF NOT EXISTS block_occurrences (
    source_pkg        TEXT    NOT NULL,
    source_file       TEXT    NOT NULL,
    source_offset     INTEGER NOT NULL,
    length            INTEGER NOT NULL,
    block_merkle_root TEXT    NOT NULL,
    PRIMARY KEY (source_pkg, source_file, source_offset),
    FOREIGN KEY (block_merkle_root) REFERENCES blocks(block_merkle_root)
  )`,

  // Index for cross-file sharing introspection: given a block_merkle_root,
  // find all files that contain it.
  "CREATE INDEX IF NOT EXISTS idx_block_occurrences_root ON block_occurrences(block_merkle_root)",

  // Index for reconstruction / glue computation: given (source_pkg, source_file),
  // find all occurrences sorted by offset for interleaving.
  "CREATE INDEX IF NOT EXISTS idx_block_occurrences_file ON block_occurrences(source_pkg, source_file)",
];

// ---------------------------------------------------------------------------
// Migration 9 → 10: add source_file_state table + index
// (DEC-V2-SHAVE-CACHE-STORAGE-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V10-001 /
//  issue #363 / wi-363-shave-cache)
// ---------------------------------------------------------------------------

/**
 * @decision DEC-V2-SHAVE-CACHE-STORAGE-001
 * @title New source_file_state table (Option B) — NOT a new column on source_file_glue
 * @status decided (issue #363 / wi-363-shave-cache)
 * @rationale source_file_glue.content_hash already stores BLAKE3 of the glue blob,
 *   a different domain from per-source-file content. Single-authority-per-fact
 *   (Sacred Practice #12) requires these two domains to live in separate tables.
 *   Reusing the column creates a dual-meaning cell: glue-blob hash for glue rows,
 *   source-file-content hash for a cache hit — both keyed identically, different
 *   semantics. The extra CREATE TABLE is cheap compared to the correctness risk.
 *   Option A (ALTER TABLE source_file_glue ADD COLUMN) was rejected because:
 *     (a) files with zero atoms have a glue row but would need the cache column
 *         for different reasons, blurring the row invariant,
 *     (b) the dual-meaning cell violates Sacred Practice #12.
 *
 * @decision DEC-V2-REGISTRY-SCHEMA-BUMP-V10-001
 * @title SCHEMA_VERSION 9 → 10; single-phase additive migration adding source_file_state table
 * @status decided (issue #363 / wi-363-shave-cache)
 * @rationale Pure DDL addition; no backfill required (table starts empty; rows
 *   accrete on each cache-miss bootstrap pass). Same idempotent pattern as
 *   migrations 8 and 9. No partial-state risk because there are no rows to migrate.
 */
const MIGRATION_10_DDL: readonly string[] = [
  // source_file_state: one row per source file, storing the BLAKE3-256 hex content
  // hash of the file's UTF-8 bytes at the time of the most recent successful shave.
  //
  // source_pkg:      Workspace package directory (e.g. 'packages/cli'). Part of PK.
  // source_file:     Workspace-relative path (e.g. 'packages/cli/src/commands/foo.ts').
  //                  Part of PK. Must be workspace-relative, not absolute.
  // content_hash:    BLAKE3-256 hex of the source file's UTF-8 bytes at shave time.
  //                  Compared on next bootstrap: match = cache hit, skip shave.
  //                  NOT the same as source_file_glue.content_hash (which is
  //                  BLAKE3 of the glue blob — a different domain entirely).
  // last_shave_time: Unix epoch milliseconds of the last successful shave write.
  //                  Informational only; not used in cache-key comparison.
  //
  // PRIMARY KEY (source_pkg, source_file): one row per source file.
  // INSERT OR REPLACE semantics for idempotent re-bootstrap (storeSourceFileContentHash).
  // No ownership columns — DEC-NO-OWNERSHIP-011.
  `CREATE TABLE IF NOT EXISTS source_file_state (
    source_pkg      TEXT    NOT NULL,
    source_file     TEXT    NOT NULL,
    content_hash    TEXT    NOT NULL,
    last_shave_time INTEGER NOT NULL,
    PRIMARY KEY (source_pkg, source_file)
  )`,

  // Non-unique index on content_hash for future dedup/scan use (e.g. finding all
  // files that share the same content hash, or bulk invalidation by hash prefix).
  "CREATE INDEX IF NOT EXISTS idx_source_file_state_hash ON source_file_state(content_hash)",
];

// ---------------------------------------------------------------------------
// Migration 10 → 11: add registry_meta table for embedding model metadata
// (DEC-EMBED-REGISTRY-META-001 / WI-778-BYO-EMBEDDING / issue #778)
// ---------------------------------------------------------------------------

/**
 * SQL statements for migration 11.
 *
 * Creates the `registry_meta` table — a generic key-value store for registry-level
 * metadata. Initially stores "embedding_model_id" and "embedding_dimension" to
 * enable cross-session model-mismatch detection (BYO embedding model, issue #778).
 *
 * Schema:
 *   key   TEXT PRIMARY KEY — metadata key (e.g. "embedding_model_id")
 *   value TEXT NOT NULL    — serialized value (always a string; numeric values are
 *                            stored as their decimal string representation)
 *
 * Pure DDL addition; CREATE TABLE IF NOT EXISTS is naturally idempotent.
 * No backfill required: openRegistry writes the initial row on first open after
 * migration; rebuild updates it when the provider changes.
 *
 * No ownership columns — DEC-NO-OWNERSHIP-011.
 */
const MIGRATION_11_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS registry_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

// ---------------------------------------------------------------------------
// Migration 11 → 12: add submitted_at column to blocks
// (DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001 / WI-794 slice 1 / issue #794)
// ---------------------------------------------------------------------------
// (DDL is inline in applyMigrations — this migration is a single ALTER TABLE
//  ADD COLUMN statement with no CREATE TABLE. See migration driver below.)

// ---------------------------------------------------------------------------
// Migration 12 → 13: add proof incentive marketplace tables
// (DEC-PROOF-REGISTRY-TABLES-001 / WI-1081 / plans/proof-incentive-layer.md §4 Slice B)
// ---------------------------------------------------------------------------

/**
 * SQL statements for migration 13.
 *
 * Creates five new tables for the off-chain proof incentive marketplace.
 * All are pure CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS.
 * No backfill required — all tables start empty; application logic populates them.
 *
 * Tables:
 *   proof_bounties       — requester posts a reward against (atom_bmr, theorem_statement_hash).
 *   proof_claims         — claimant commit-reveal cycle for a specific bounty.
 *   stake_ledger         — per-(account, unit) balance + locked amount.
 *   verifier_attestations — signed checker results from verifier daemons.
 *   reputation_ledger    — non-transferable per-account reputation score.
 *
 * No ownership columns — DEC-NO-OWNERSHIP-011.
 * Status fields are TEXT (not CHECK constraints) — consistent with existing tables.
 */
const MIGRATION_13_DDL: readonly string[] = [
  // ---------------------------------------------------------------------------
  // proof_bounties — a requester's offer: prove theorem T about atom A, earn reward R.
  //
  // bounty_id:              PRIMARY KEY (opaque TEXT; application supplies e.g. UUIDv4 or BLAKE3).
  // atom_bmr:               BlockMerkleRoot of the target atom (TEXT, indexed).
  //                         Keyed by BMR so superseded atom versions can still resolve bounties.
  // theorem_statement_hash: BLAKE3 of the formal theorem statement (identifies WHAT to prove).
  // reward_amount:          Integer amount of the reward (denomination in reward_unit).
  // reward_unit:            TEXT enum — 'reputation_credit' | 'erc20_<addr>' | 'native_eth' | ...
  //                         (open-ended; application validates; no SQL CHECK per schema style).
  // requester_id:           Account that posted the bounty.
  // status:                 TEXT enum — 'OPEN' | 'COMMIT' | 'REVEAL' | 'CHECK' | 'ACCEPT' | 'REJECT'.
  //                         'OPEN'   = bounty posted, no commits yet.
  //                         'COMMIT' = T_commit window open; accepting commits.
  //                         'REVEAL' = T_commit closed; reveal window open.
  //                         'CHECK'  = verifier daemons running.
  //                         'ACCEPT' = at least one valid proof accepted; reward distributed.
  //                         'REJECT' = no valid proofs; reward returned.
  // created_at:             Unix epoch milliseconds of bounty creation.
  // t_commit_close:         Unix epoch milliseconds when the COMMIT window closes (nullable until set).
  // t_reveal_close:         Unix epoch milliseconds when the REVEAL window closes (nullable until set).
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS proof_bounties (
    bounty_id              TEXT    PRIMARY KEY,
    atom_bmr               TEXT    NOT NULL,
    theorem_statement_hash TEXT    NOT NULL,
    reward_amount          INTEGER NOT NULL,
    reward_unit            TEXT    NOT NULL,
    requester_id           TEXT    NOT NULL,
    status                 TEXT    NOT NULL,
    created_at             INTEGER NOT NULL,
    t_commit_close         INTEGER,
    t_reveal_close         INTEGER
  )`,

  // Index for lookup-by-atom: "which bounties exist for this atom?"
  "CREATE INDEX IF NOT EXISTS idx_proof_bounties_atom_bmr ON proof_bounties(atom_bmr)",

  // Index for status scans: "which bounties are currently OPEN?"
  "CREATE INDEX IF NOT EXISTS idx_proof_bounties_status ON proof_bounties(status)",

  // ---------------------------------------------------------------------------
  // proof_claims — a claimant's commit-reveal entry for a specific bounty.
  //
  // claim_id:               PRIMARY KEY (opaque TEXT; application supplies).
  // bounty_id:              FK → proof_bounties.bounty_id.
  // claimant_id:            Account that submitted this claim.
  // commit_hash:            BLAKE3(artifact_hash || nonce || claimant_id) — commitment.
  //                         Reveal must match this hash; prevents front-running.
  // stake_amount:           Integer stake locked by this claim.
  // stake_unit:             Denomination of the stake (TEXT, same enum space as reward_unit).
  // revealed_artifact_hash: BLAKE3 of the actual proof artifact (NULL until reveal phase).
  // status:                 TEXT enum — 'COMMITTED' | 'REVEALED' | 'VALID' | 'INVALID' | 'LAPSED'.
  //                         'COMMITTED' = commit hash submitted, artifact not yet revealed.
  //                         'REVEALED'  = artifact revealed and hash verified.
  //                         'VALID'     = verifier attestations confirm correctness.
  //                         'INVALID'   = verifier attestations reject the proof.
  //                         'LAPSED'    = claimant did not reveal within T_reveal; stake forfeited.
  // committed_at:           Unix epoch milliseconds of the commit submission.
  // revealed_at:            Unix epoch milliseconds of the reveal (NULL until revealed).
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS proof_claims (
    claim_id               TEXT    PRIMARY KEY,
    bounty_id              TEXT    NOT NULL REFERENCES proof_bounties(bounty_id),
    claimant_id            TEXT    NOT NULL,
    commit_hash            TEXT    NOT NULL,
    stake_amount           INTEGER NOT NULL,
    stake_unit             TEXT    NOT NULL,
    revealed_artifact_hash TEXT,
    status                 TEXT    NOT NULL,
    committed_at           INTEGER NOT NULL,
    revealed_at            INTEGER
  )`,

  // Index for claims-for-bounty: "which claims exist for this bounty?"
  "CREATE INDEX IF NOT EXISTS idx_proof_claims_bounty_id ON proof_claims(bounty_id)",

  // Index for claims-by-claimant: "which claims has this account submitted?"
  "CREATE INDEX IF NOT EXISTS idx_proof_claims_claimant_id ON proof_claims(claimant_id)",

  // ---------------------------------------------------------------------------
  // stake_ledger — per-(account, unit) balance tracking.
  //
  // account_id:    Account identifier (TEXT). Composite PRIMARY KEY part.
  // unit:          Stake denomination (TEXT; same enum space as reward_unit). Composite PK part.
  // balance:       Total balance held by this account in this unit (INTEGER).
  // locked_amount: Amount currently locked in open claims (INTEGER; <= balance).
  // updated_at:    Unix epoch milliseconds of the last balance update.
  //
  // Composite PRIMARY KEY (account_id, unit) because one account can hold multiple
  // stake denominations simultaneously (e.g. reputation_credit + native_eth).
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS stake_ledger (
    account_id    TEXT    NOT NULL,
    unit          TEXT    NOT NULL,
    balance       INTEGER NOT NULL DEFAULT 0,
    locked_amount INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL,
    PRIMARY KEY (account_id, unit)
  )`,

  // Index on account_id for "show me all balances for this account" queries.
  // The composite PK already covers exact (account_id, unit) lookups; this
  // index covers prefix scans on account_id alone.
  "CREATE INDEX IF NOT EXISTS idx_stake_ledger_account_id ON stake_ledger(account_id)",

  // ---------------------------------------------------------------------------
  // verifier_attestations — signed checker results from verifier daemons.
  //
  // attestation_id:        PRIMARY KEY (opaque TEXT).
  // claim_id:              FK → proof_claims.claim_id.
  // verifier_id:           Identity of the verifier daemon that produced this attestation.
  // result:                TEXT enum — 'valid' | 'invalid'.
  //                        'valid'   = checker accepted the proof artifact.
  //                        'invalid' = checker rejected the proof artifact.
  // toolchain_version_hash: BLAKE3 of the pinned checker toolchain spec string
  //                        (e.g. BLAKE3("lean4@4.7.0")). Part of the signed statement
  //                        so a verifier cannot claim validity without committing to
  //                        the exact checker version it ran.
  // signature:             Base64-encoded Ed25519 signature over
  //                        (claim_id || result || attested_at || toolchain_version_hash).
  //                        Signature verification is application-layer (proof-verifier daemon,
  //                        Slice D). Stored here as TEXT for audit / supermajority aggregation.
  // attested_at:           Unix epoch milliseconds of attestation emission.
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS verifier_attestations (
    attestation_id         TEXT    PRIMARY KEY,
    claim_id               TEXT    NOT NULL REFERENCES proof_claims(claim_id),
    verifier_id            TEXT    NOT NULL,
    result                 TEXT    NOT NULL,
    toolchain_version_hash TEXT    NOT NULL,
    signature              TEXT    NOT NULL,
    attested_at            INTEGER NOT NULL
  )`,

  // Index for "which attestations exist for this claim?" — supermajority aggregation.
  "CREATE INDEX IF NOT EXISTS idx_verifier_attestations_claim_id ON verifier_attestations(claim_id)",

  // ---------------------------------------------------------------------------
  // reputation_ledger — non-transferable per-account reputation score.
  //
  // account_id:    Account identifier (TEXT), PRIMARY KEY.
  // score:         Current reputation score (INTEGER; accumulates from accepted work).
  //                Non-transferable: slashed reputation is deleted, not transferred.
  // last_event_at: Unix epoch milliseconds of the last score-changing event (accrual or slash).
  //                Used by decay rules (Slice E) and for audit trails.
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS reputation_ledger (
    account_id    TEXT    PRIMARY KEY,
    score         INTEGER NOT NULL DEFAULT 0,
    last_event_at INTEGER NOT NULL
  )`,
  // reputation_ledger has no extra index — account_id is the PRIMARY KEY and
  // all common access patterns are by account_id lookup.
];

// ---------------------------------------------------------------------------
// Migration 13 → 14: add proof_retractions table
// (DEC-PROOF-RETRACTION-001 / WI-1087 / plans/proof-incentive-layer.md §4 Slice F)
// ---------------------------------------------------------------------------

/**
 * SQL statements for migration 14.
 *
 * Creates the `proof_retractions` table — tracks counter-proof admission events
 * that challenge an already-ACCEPTED proof claim. Each retraction is an independent
 * economic bet by a retractor who believes the original proof is unsound.
 *
 * See @decision DEC-PROOF-RETRACTION-001 (top-of-file) for the full rationale.
 *
 * Pure DDL (CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS); naturally
 * idempotent. Table starts empty. No backfill required. Closes #1087.
 *
 * No ownership columns — DEC-NO-OWNERSHIP-011.
 */
const MIGRATION_14_DDL: readonly string[] = [
  // ---------------------------------------------------------------------------
  // proof_retractions — one row per retraction attempt against an accepted claim.
  //
  // retraction_id:         PRIMARY KEY (opaque TEXT; application supplies e.g. BLAKE3-based ID).
  // original_claim_id:     FK → proof_claims.claim_id. The accepted claim being challenged.
  //                        Indexed for "which retractions exist for this claim?" queries.
  // retractor_id:          Account that filed the retraction. NOT the original claimant.
  // stake_amount:          Integer stake locked by this retraction (must be >= 2× original stake).
  // stake_unit:            Denomination (TEXT; same enum space as proof_claims.stake_unit).
  // evidence_artifact_hash: BLAKE3 of the counter-proof artifact (counterexample, proof-of-falshood).
  //                         NULL if the retraction was filed without an evidence hash (pre-reveal).
  // status:                TEXT enum — 'PENDING' | 'RETRACTED' | 'REJECTED'.
  //                         'PENDING'   = retraction filed, awaiting verifier resolution.
  //                         'RETRACTED' = counter-proof accepted; original claim overturned.
  //                         'REJECTED'  = counter-proof rejected; retractor stake forfeited.
  // filed_at:              Unix epoch milliseconds when the retraction was filed.
  // resolved_at:           Unix epoch milliseconds when the retraction was resolved (NULL until resolved).
  // ---------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS proof_retractions (
    retraction_id          TEXT    PRIMARY KEY,
    original_claim_id      TEXT    NOT NULL REFERENCES proof_claims(claim_id),
    retractor_id           TEXT    NOT NULL,
    stake_amount           INTEGER NOT NULL,
    stake_unit             TEXT    NOT NULL,
    evidence_artifact_hash TEXT,
    status                 TEXT    NOT NULL,
    filed_at               INTEGER NOT NULL,
    resolved_at            INTEGER
  )`,

  // Index for "which retractions exist for this claim?" — retraction status queries.
  "CREATE INDEX IF NOT EXISTS idx_proof_retractions_claim ON proof_retractions(original_claim_id)",
];

// ---------------------------------------------------------------------------
// Migration driver
// ---------------------------------------------------------------------------

/**
 * Minimal interface for what applyMigrations needs from the DB.
 * Avoids importing better-sqlite3 types in this module; the storage layer
 * passes a concrete Database instance.
 */
export interface MigrationsDb {
  exec(sql: string): void;
  prepare(sql: string): {
    // better-sqlite3 Statement.get() always takes binding parameters
    // (zero or more), so the signature must accept rest args to remain
    // compatible with the concrete Statement<P, R> types the library returns.
    get(...params: unknown[]): unknown;
    run(...args: unknown[]): unknown;
  };
}

/**
 * Ensure `schema_version` exists and holds exactly one row (#2674).
 *
 * The table has no key, and until #2674 the bootstrap inserted its row with `INSERT OR IGNORE`,
 * which never ignored anything: every open appended a `version 0` row (a seed held 923), so a
 * registry's bytes depended on how often it was opened. This keeps the row with the highest
 * version (every `UPDATE schema_version SET version = ?` set all rows, so it is the version the
 * registry was migrated to), drops the rest, and inserts `0` only into an empty table. On a
 * registry with one row it changes nothing. Safe on any DB state; the only unconditional DDL.
 */
export function ensureSchemaVersionRow(db: MigrationsDb): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  db.exec(
    "DELETE FROM schema_version WHERE rowid <> (SELECT rowid FROM schema_version ORDER BY version DESC, rowid LIMIT 1)",
  );
  db.exec(
    "INSERT INTO schema_version(version) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM schema_version)",
  );
}

/** The registry's schema version: its one `schema_version` row, or 0 (#2674). */
export function readSchemaVersion(db: MigrationsDb): number {
  const row = db
    .prepare("SELECT version FROM schema_version ORDER BY version DESC LIMIT 1")
    .get() as { version: number } | undefined;
  return row?.version ?? 0;
}

/**
 * Apply all pending schema migrations up to `SCHEMA_VERSION`.
 *
 * Idempotent: calling this function on a DB that is already at `SCHEMA_VERSION`
 * is a no-op. Each migration is guarded by checking `currentVersion` before
 * applying, so partial re-runs from a crash are safe.
 *
 * Migration sequence:
 *   0 → 1: initial v0 schema (contracts, implementations, v0 ancillaries).
 *   1 → 2: clean re-create as blocks table (DEC-SCHEMA-MIGRATION-002).
 *   2 → 3: add canonical_ast_hash column + non-unique index (DEC-REGISTRY-AST-HASH-002).
 *   3 → 4: add parent_block_root column + non-unique index (DEC-REGISTRY-PARENT-BLOCK-004).
 *   4 → 5: add block_artifacts table + index (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002).
 *   5 → 6: add kind/foreign_* columns + block_foreign_refs table (DEC-V2-FOREIGN-BLOCK-SCHEMA-001).
 *   6 → 7: add source_pkg/source_file/source_offset columns + workspace_plumbing table
 *           (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001).
 *   7 → 8: add source_file_glue table + hash index
 *           (DEC-V2-GLUE-CAPTURE-AUTHORITY-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V8-001).
 *   8 → 9: add block_occurrences table + indexes for per-occurrence offset tracking
 *           (DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001 / DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001 /
 *            DEC-V2-REGISTRY-SCHEMA-BUMP-V9-001).
 *   9 → 10: add source_file_state table + content_hash index for per-file content-hash caching
 *            (DEC-V2-SHAVE-CACHE-STORAGE-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V10-001 / issue #363).
 *   10 → 11: add registry_meta key-value table for embedding model metadata
 *            (DEC-EMBED-REGISTRY-META-001 / WI-778-BYO-EMBEDDING / issue #778).
 *   11 → 12: add submitted_at column to blocks table for the commons-push local queue
 *            (DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001 / WI-794 slice 1 / issue #794).
 *   12 → 13: add proof incentive marketplace tables: proof_bounties, proof_claims,
 *            stake_ledger, verifier_attestations, reputation_ledger
 *            (DEC-PROOF-REGISTRY-TABLES-001 / WI-1081 / issue #1081).
 *   13 → 14: add proof_retractions table for counter-proof admission (Slice F)
 *            (DEC-PROOF-RETRACTION-001 / WI-1087 / issue #1087).
 *   ...
 *   19 → 20: add blocks.graph_root: a block keyed on its DUC graph (#1656, DEC-DUC-GRAPH-ROOT-001).
 *   20 → 21: add root_names: the root catalog of shaved packages (#1657, #1309).
 *
 * TWO-PHASE INVARIANT FOR MIGRATION 2 → 3:
 *   `applyMigrations` (this function, in schema.ts) owns the DDL phase only:
 *   it adds the `canonical_ast_hash` column with default '' and creates the
 *   index. It does NOT bump `schema_version` to 3.
 *
 *   `openRegistry` in storage.ts owns the backfill + version-bump phase: after
 *   calling `applyMigrations`, it walks every row with `canonical_ast_hash = ''`
 *   and fills in the real hash via `canonicalAstHash(impl_source)` from
 *   `@yakcc/contracts`, then bumps `schema_version` to 3.
 *
 *   This split exists because schema.ts is pure DDL — it has no dependency on
 *   `@yakcc/contracts` and must remain free of business logic. Callers that
 *   invoke `applyMigrations` directly (without going through `openRegistry`)
 *   will therefore leave `schema_version` at 2, because the version bump
 *   requires `canonicalAstHash` which schema.ts does not import.
 *
 *   The try/catch on the duplicate-column error makes DDL re-entry safe
 *   regardless of caller path: if a crash occurs between the ADD COLUMN and the
 *   caller's version bump, the next open will see version=2 but the column
 *   already present. The catch absorbs that case and the backfill + bump
 *   complete normally.
 *
 *   Future migrations should follow the same two-phase pattern (DDL here,
 *   backfill + bump in storage.ts) OR import their backfill helpers into
 *   schema.ts to keep the invariant single-phase, whichever is appropriate for
 *   the migration's dependency footprint.
 *
 * Idempotency design:
 *   Bootstrap step creates schema_version with no-op semantics if absent.
 *   Version is read once after bootstrap. Migrations are only applied when
 *   currentVersion < their target version. On a fully-migrated DB this means
 *   neither MIGRATION_1 nor MIGRATION_2 is re-run, so there is no risk of
 *   re-executing DDL that references tables already dropped by a later migration.
 *
 * @param db - An open SQLite database with the sqlite-vec extension loaded.
 */
export function applyMigrations(db: MigrationsDb): void {
  // Bootstrap: ensure schema_version table and its one row exist. We do NOT run the rest of
  // MIGRATION_1 here.
  ensureSchemaVersionRow(db);

  // Read the current version. If the DB is fresh, this returns 0.
  const currentVersion = readSchemaVersion(db);

  // Migration 0 → 1: install the v0 schema (contracts, implementations, v0 ancillaries).
  // Only applied on a genuinely fresh DB (version 0).
  if (currentVersion < 1) {
    for (const sql of MIGRATION_1) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(1);
  }

  // Migration 1 → 2: drop v0 tables, create blocks table and new ancillaries.
  if (currentVersion < 2) {
    for (const sql of MIGRATION_2) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(2);
  }

  // Migration 2 → 3: add canonical_ast_hash column + index (DEC-REGISTRY-AST-HASH-002).
  // The backfill of existing rows is performed by the caller (storage.ts openRegistry)
  // because it requires the canonicalAstHash function from @yakcc/contracts, which
  // this schema module does not import (schema.ts is pure DDL — no business logic).
  //
  // Idempotency note: SQLite has no ADD COLUMN IF NOT EXISTS. If a crash occurs
  // between the ADD COLUMN and the caller's schema_version bump (which happens
  // after the backfill), re-entry would see version=2 but the column already
  // present. We catch the "duplicate column name" error specifically to handle
  // this partial-migration recovery path. Any other DDL error is re-thrown.
  // MIGRATION_3_DDL[1] (CREATE INDEX IF NOT EXISTS) is already idempotent and
  // runs unconditionally within the if block.
  if (currentVersion < 3) {
    // Wrap the ALTER TABLE in a try/catch: ADD COLUMN is not idempotent in
    // SQLite, but a crash between this DDL and the version bump leaves us with
    // the column present at version=2. On re-entry we must not throw.
    try {
      db.exec(MIGRATION_3_DDL[0] as string); // ALTER TABLE ... ADD COLUMN canonical_ast_hash
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name: canonical_ast_hash/i.test(msg)) {
        throw err;
      }
      // Column already exists (partial migration recovery) — continue normally.
    }
    // CREATE INDEX IF NOT EXISTS is already idempotent; always safe to re-run.
    db.exec(MIGRATION_3_DDL[1] as string);
    // NOTE: schema_version is bumped to 3 by the caller AFTER it performs the
    // backfill, not here. This lets openRegistry detect a partial migration
    // (version still 2, column now added) and complete the backfill safely.
    // On a fresh DB (version 0 → 3 path), currentVersion will be 0 here after
    // migrations 1 and 2 ran above, so we run the DDL but the caller still does
    // the backfill (which is a no-op on an empty table) and bumps to 3.
  }
  // Migration 3 → 4: add parent_block_root column + index (DEC-REGISTRY-PARENT-BLOCK-004).
  // Unlike migration 3, no backfill is needed: NULL is the correct default for all
  // existing rows (every pre-existing block is the root of its own recursion tree).
  // applyMigrations therefore bumps schema_version to 4 directly.
  //
  // Idempotency note: SQLite has no ADD COLUMN IF NOT EXISTS. If a crash occurs
  // between the ADD COLUMN and the version bump, re-entry sees version=3 but the
  // column already present. We catch the "duplicate column name" error specifically
  // to handle this partial-migration recovery path. Any other DDL error is re-thrown.
  // MIGRATION_4_DDL[1] (CREATE INDEX IF NOT EXISTS) is already idempotent.
  if (currentVersion < 4) {
    try {
      db.exec(MIGRATION_4_DDL[0] as string); // ALTER TABLE ... ADD COLUMN parent_block_root
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name: parent_block_root/i.test(msg)) {
        throw err;
      }
      // Column already exists (partial migration recovery) — continue normally.
    }
    // CREATE INDEX IF NOT EXISTS is already idempotent; always safe to re-run.
    db.exec(MIGRATION_4_DDL[1] as string);
    // Bump version: no backfill required (NULL is the correct default).
    db.prepare("UPDATE schema_version SET version = ?").run(4);
  }

  // Migration 4 → 5: add block_artifacts table + index (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002).
  // CREATE TABLE IF NOT EXISTS is naturally idempotent — no try/catch needed for the DDL.
  // A crash between CREATE TABLE and the version bump leaves the table present at version=4;
  // re-entry runs CREATE TABLE IF NOT EXISTS as a no-op and bumps to 5 normally.
  // CREATE INDEX IF NOT EXISTS is always idempotent.
  //
  // No backfill: pre-WI-022 blocks get zero rows in block_artifacts (empty Map at hydrate
  // time). Back-deriving artifact bytes would invalidate pre-existing blockMerkleRoot values
  // (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002 migration note — forbidden shortcut).
  if (currentVersion < 5) {
    db.exec(MIGRATION_5_DDL[0] as string); // CREATE TABLE IF NOT EXISTS block_artifacts
    db.exec(MIGRATION_5_DDL[1] as string); // CREATE INDEX IF NOT EXISTS idx_block_artifacts_*
    db.prepare("UPDATE schema_version SET version = ?").run(5);
  }
  // Migration 5 → 6: add foreign-block columns + block_foreign_refs table
  // (DEC-V2-FOREIGN-BLOCK-SCHEMA-001 sub-A / WI-V2-04 L2).
  //
  // Column additions use ADD COLUMN — idempotency handled by try/catch on
  // "duplicate column name" errors, matching the MIGRATION_3/MIGRATION_4 pattern.
  // CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS are naturally
  // idempotent; no try/catch needed for those statements.
  //
  // No backfill: DEFAULT 'local' covers all pre-v6 rows for `kind` (correct
  // sentinel — every existing row is a local block). foreign_pkg, foreign_export,
  // foreign_dts_hash are all NULL for pre-v6 rows (also correct — they have no
  // foreign identity fields). No UPDATE SET is performed (forbidden shortcut per
  // I-X6 / Evaluation Contract).
  if (currentVersion < 6) {
    for (const sql of MIGRATION_6_DDL) {
      try {
        db.exec(sql);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Absorb duplicate-column-name errors (partial migration recovery).
        // All other errors are re-thrown.
        if (!/duplicate column name:/i.test(msg)) {
          throw err;
        }
        // Column already exists — continue normally.
      }
    }
    db.prepare("UPDATE schema_version SET version = ?").run(6);
  }

  // Migration 6 → 7: add source-file provenance columns + workspace_plumbing table
  // (DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001 / DEC-V2-WORKSPACE-PLUMBING-AUTHORITY-001 /
  //  DEC-V2-REGISTRY-SCHEMA-BUMP-001 / WI-V2-REGISTRY-SOURCE-FILE-PROVENANCE P1).
  //
  // Three ADD COLUMN statements for source_pkg, source_file, source_offset — all nullable,
  // so no backfill is required. Provenance for existing rows is populated by re-running
  // `yakcc bootstrap`, not by an in-migration UPDATE (forbidden shortcut #4 in evaluation
  // contract). NULL is the correct sentinel for pre-v7 rows that predate provenance tracking.
  //
  // workspace_plumbing table: CREATE TABLE IF NOT EXISTS is naturally idempotent.
  // P1 creates the table empty; P2 populates it during bootstrap.
  //
  // Idempotency: the three ADD COLUMN statements use try/catch to absorb
  // "duplicate column name" errors — matching the MIGRATION_3/4/6 pattern.
  // CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS are naturally idempotent.
  if (currentVersion < 7) {
    for (const sql of MIGRATION_7_DDL) {
      try {
        db.exec(sql);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Absorb duplicate-column-name errors (partial migration recovery for
        // ADD COLUMN statements). CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS
        // never throw on re-entry, so those statements do not reach this branch.
        // All other errors are re-thrown.
        if (!/duplicate column name:/i.test(msg)) {
          throw err;
        }
        // Column already exists (partial migration recovery) — continue normally.
      }
    }
    db.prepare("UPDATE schema_version SET version = ?").run(7);
  }

  // Migration 7 → 8: add source_file_glue table + index
  // (DEC-V2-GLUE-CAPTURE-AUTHORITY-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V8-001 /
  //  WI-V2-WORKSPACE-PLUMBING-GLUE-CAPTURE #333).
  //
  // Pure DDL — CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS are both
  // naturally idempotent. No ADD COLUMN statements, no try/catch needed.
  // No backfill: the new table starts empty; `yakcc bootstrap` populates it.
  // A crash between the first DDL statement and the version bump leaves the table
  // present at version=7; re-entry runs CREATE TABLE IF NOT EXISTS as a no-op
  // and bumps to 8 normally.
  if (currentVersion < 8) {
    for (const sql of MIGRATION_8_DDL) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(8);
  }

  // Migration 8 → 9: add block_occurrences table + indexes
  // (DEC-V2-STORAGE-IDEMPOTENT-RECOMPILE-001 / DEC-V2-BLOCK-OCCURRENCES-SCHEMA-001 /
  //  DEC-V2-REGISTRY-SCHEMA-BUMP-V9-001 / WI-V2-STORAGE-IDEMPOTENT-RECOMPILE #355).
  //
  // Pure DDL — CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS are both
  // naturally idempotent. No ADD COLUMN statements, no try/catch needed.
  // No backfill: block_occurrences starts empty; the next `yakcc bootstrap` run
  // calls replaceSourceFileOccurrences() for each file and populates it from scratch.
  // A crash between the first DDL statement and the version bump leaves the table
  // present at version=8; re-entry runs CREATE TABLE IF NOT EXISTS as a no-op
  // and bumps to 9 normally.
  if (currentVersion < 9) {
    for (const sql of MIGRATION_9_DDL) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(9);
  }

  // Migration 9 → 10: add source_file_state table + content_hash index
  // (DEC-V2-SHAVE-CACHE-STORAGE-001 / DEC-V2-REGISTRY-SCHEMA-BUMP-V10-001 / issue #363).
  //
  // Pure DDL — CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS are both
  // naturally idempotent. No ADD COLUMN statements, no try/catch needed.
  // No backfill: source_file_state starts empty; rows accrete on each cache-miss
  // bootstrap pass via storeSourceFileContentHash() after a successful shave.
  // A crash between the first DDL statement and the version bump leaves the table
  // present at version=9; re-entry runs CREATE TABLE IF NOT EXISTS as a no-op
  // and bumps to 10 normally.
  if (currentVersion < 10) {
    for (const sql of MIGRATION_10_DDL) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(10);
  }

  // Migration 10 → 11: add registry_meta table
  // (DEC-EMBED-REGISTRY-META-001 / WI-778-BYO-EMBEDDING / issue #778).
  //
  // Pure DDL — CREATE TABLE IF NOT EXISTS is naturally idempotent.
  // No backfill required: openRegistry writes the first row on first open.
  // A crash between the DDL and the version bump leaves the table present at
  // version=10; re-entry runs CREATE TABLE IF NOT EXISTS as a no-op and bumps
  // to 11 normally.
  if (currentVersion < 11) {
    for (const sql of MIGRATION_11_DDL) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(11);
  }

  // Migration 11 → 12: add submitted_at column to blocks
  // (DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001 / WI-794 slice 1 / issue #794).
  //
  // SQLite has no ADD COLUMN IF NOT EXISTS. Wrap the ALTER in try/catch so the
  // migration is recoverable: a crash between ADD COLUMN and the version bump
  // leaves the column present at version=11; re-entry catches the
  // "duplicate column name" SQLite error, treats it as a no-op, and proceeds
  // to bump the version normally.
  if (currentVersion < 12) {
    try {
      db.exec("ALTER TABLE blocks ADD COLUMN submitted_at INTEGER NULL");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // SQLite emits "duplicate column name: submitted_at" when the column
      // already exists. Any other error is a real failure and must propagate.
      if (!/duplicate column name/i.test(msg)) {
        throw err;
      }
    }
    db.prepare("UPDATE schema_version SET version = ?").run(12);
  }

  // Migration 12 → 13: add proof incentive marketplace tables
  // (DEC-PROOF-REGISTRY-TABLES-001 / WI-1081 / plans/proof-incentive-layer.md §4 Slice B).
  //
  // Pure DDL — all statements are CREATE TABLE IF NOT EXISTS or
  // CREATE INDEX IF NOT EXISTS, which are naturally idempotent.
  // No ADD COLUMN statements, no try/catch needed.
  // No backfill required: all five tables start empty and are populated by
  // application logic in subsequent slices (C-G of the proof incentive plan).
  //
  // A crash between any DDL statement and the version bump leaves one or more
  // tables present at version=12; re-entry runs CREATE TABLE/INDEX IF NOT EXISTS
  // as no-ops and bumps the version normally.
  if (currentVersion < 13) {
    for (const sql of MIGRATION_13_DDL) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(13);
  }

  // Migration 13 → 14: add proof_retractions table
  // (DEC-PROOF-RETRACTION-001 / WI-1087 / plans/proof-incentive-layer.md §4 Slice F).
  //
  // Pure DDL — CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS are both
  // naturally idempotent. No ADD COLUMN statements, no try/catch needed.
  // No backfill required: table starts empty; retraction.ts populates it.
  //
  // A crash between any DDL statement and the version bump leaves the table
  // present at version=13; re-entry runs CREATE TABLE/INDEX IF NOT EXISTS as
  // no-ops and bumps to 14 normally.
  if (currentVersion < 14) {
    for (const sql of MIGRATION_14_DDL) {
      db.exec(sql);
    }
    db.prepare("UPDATE schema_version SET version = ?").run(14);
  }

  // Migration 14 → 15: add duc_usupp column to blocks
  // (DEC-DUC-USUPP-PROVENANCE-001 / WI-DUC-02 / GH #1163).
  //
  // SQLite has no ADD COLUMN IF NOT EXISTS. Wrap the ALTER in try/catch so the
  // migration is recoverable: a crash between ADD COLUMN and the version bump
  // leaves the column present at version=14; re-entry catches the
  // "duplicate column name" SQLite error, treats it as a no-op, and proceeds
  // to bump the version normally. Matches the MIGRATION_12 (submitted_at) pattern.
  //
  // No backfill: NULL is the correct sentinel for all pre-v15 rows (the DUC
  // conservation gate had not run when they were shaved). duc_usupp is
  // provenance metadata only — NOT folded into blockMerkleRoot.
  if (currentVersion < 15) {
    try {
      db.exec("ALTER TABLE blocks ADD COLUMN duc_usupp TEXT NULL");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // SQLite emits "duplicate column name: duc_usupp" when the column already
      // exists. Any other error is a real failure and must propagate.
      if (!/duplicate column name/i.test(msg)) {
        throw err;
      }
    }
    db.prepare("UPDATE schema_version SET version = ?").run(15);
  }

  // Migration 15 → 16: add derivation_json column to blocks
  // (DEC-RETRIEVAL-DERIVATION-001 / WI-REUSE B2 / GH #1259).
  //
  // Records how a block's corpus artifact was derived: human-written, tool-extracted,
  // or AI-derived. The SEAM finding is that an agent-maintained cache can cost more
  // than it saves, so consumers must be able to filter by derivation. Same
  // duplicate-column recovery as migration 15 (MIGRATION_12 pattern).
  //
  // No backfill: NULL is the sentinel for pre-v16 rows, meaning derivation was not
  // recorded. It is provenance metadata only and is NOT folded into blockMerkleRoot.
  if (currentVersion < 16) {
    try {
      db.exec("ALTER TABLE blocks ADD COLUMN derivation_json TEXT NULL");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name/i.test(msg)) {
        throw err;
      }
    }
    db.prepare("UPDATE schema_version SET version = ?").run(16);
  }

  // Migrations 16 → 17 and 17 → 18 created provisional DUC tables (#1279, #1280). Migration 19
  // replaces them with the final form; a database that never had them only moves its version on.
  if (currentVersion < 17) db.prepare("UPDATE schema_version SET version = ?").run(17);
  if (currentVersion < 18) db.prepare("UPDATE schema_version SET version = ?").run(18);

  // Migration 18 → 19: the DUC atom form (#1291, DEC-DUC-FORMAT-001, DEC-DUC-GRAPH-ROOT-001).
  //
  // - duc_graphs: each graph structure once, by its identity (the structural key).
  // - duc_implementations: an implementation of a contract by its graph root, which commits to the
  //   identity, the links and the format version. Provenance (lifter version, the block it was
  //   shaved as), the receiver's trust level, its evidence and the TypeScript cache are attached.
  // - duc_links: what each reference of a root calls, by contract; indexed by target for reverse
  //   lookups.
  // - duc_annotations: origin annotations of an implementation.
  // - duc_signatures: each graph's retrieval signature and its vector (#1280).
  // - duc_contracts: the contract of an implementation received without a block.
  // - duc_modules: module records (#1290), by the hash of their canonical JSON.
  //
  // The provisional tables held only rows re-derivable by a shave, and nothing was ever stored in
  // the committed bootstrap registry: they are dropped, not migrated.
  if (currentVersion < 19) {
    for (const table of PROVISIONAL_DUC_TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const ddl of MIGRATION_19_DDL) db.exec(ddl);
    db.prepare("UPDATE schema_version SET version = ?").run(19);
  }

  // Migration 19 → 20: a block's root commits to its graph (#1656, DEC-DUC-GRAPH-ROOT-001).
  //
  // blocks.graph_root is the root of the DUC implementation the block is keyed on: for such a block
  // block_merkle_root = BLAKE3(spec_hash ‖ graph_root ‖ proof_root), and impl_source is the graph's
  // TypeScript lowering (a cache). NULL for a block whose source does not lift, and for every block
  // stored before this version: its root stays the text root BLAKE3(spec_hash ‖ BLAKE3(impl) ‖
  // proof_root), which storeBlock still accepts. No row is rewritten; a new shave re-keys.
  if (currentVersion < 20) {
    try {
      db.exec("ALTER TABLE blocks ADD COLUMN graph_root TEXT NULL");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name/i.test(msg)) throw err;
    }
    db.exec("CREATE INDEX IF NOT EXISTS idx_blocks_graph_root ON blocks(graph_root)");
    db.prepare("UPDATE schema_version SET version = ?").run(20);
  }

  // Migration 20 → 21: the root catalog (#1657, #1309, DEC-SHAVE-ROOT-NAMES-001).
  //
  // root_names holds a shaved package's top-level definitions by (package, `file#name`): the
  // graph root of the atom that covers it when there is one, whether it is exported, its closure
  // size, the naming rules' version, the structured name record (JSON), its rendered text, which
  // search indexes, and the definition's source text (what a reader of the root gets). A re-shave of the package replaces its rows. Metadata only: no graph's identity
  // or block's root depends on it.
  if (currentVersion < 21) {
    db.exec(`CREATE TABLE IF NOT EXISTS root_names (
      pkg           TEXT    NOT NULL,
      id            TEXT    NOT NULL,
      name          TEXT    NOT NULL,
      file          TEXT    NOT NULL,
      exported      INTEGER NOT NULL,
      graph_root    TEXT    NULL,
      closure_size  INTEGER NOT NULL,
      closure_chars INTEGER NOT NULL,
      version       INTEGER NOT NULL,
      record        TEXT    NOT NULL,
      rendered      TEXT    NOT NULL,
      source        TEXT    NOT NULL,
      created_at    INTEGER NOT NULL,
      PRIMARY KEY (pkg, id)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_root_names_graph_root ON root_names(graph_root)");
    db.prepare("UPDATE schema_version SET version = ?").run(21);
  }

  // Migration 21 → 22: behavior fingerprints (#1658).
  //
  // behavior_fragments holds, per shaved package, the behavior index fragment that
  // yakcc_check_duplicates reads (DEC-MCP-BEHAVIOR-001): each exported callable root's outputs on
  // the fixed probe inputs for its arity, and the package's stored code (CommonJS, relative
  // requires resolved within the package) so stored roots can be run on a caller's examples.
  // Written at `yakcc shave` time; a re-shave replaces the package's fragment. Metadata only: no
  // graph's identity or block's root depends on it.
  if (currentVersion < 22) {
    db.exec(`CREATE TABLE IF NOT EXISTS behavior_fragments (
      pkg         TEXT    NOT NULL PRIMARY KEY,
      version     INTEGER NOT NULL,
      entries     TEXT    NOT NULL,
      files       TEXT    NOT NULL,
      created_at  INTEGER NOT NULL
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(22);
  }

  // Migration 22 → 23: source identity and supersession (#1570, DEC-REGISTRY-SOURCE-IDENTITY-001).
  //
  // shaved_sources records, per shaved package and source file, where it came from and what it
  // was: the package version (package.json), the repository commit when the package is in a git
  // checkout, the SHA-256 of the file as shaved, when, and the directory it was shaved from. A
  // staleness check compares the recorded hash with the file now on disk.
  //
  // superseded_roots records, when a re-shave gives a root catalog entry a new graph root, the old
  // root and its successor. The old root stays addressable; readers prefer the successor.
  //
  // Metadata only, outside every block and graph root (like DEC-V2-REGISTRY-SOURCE-FILE-PROVENANCE-001).
  if (currentVersion < 23) {
    db.exec(`CREATE TABLE IF NOT EXISTS shaved_sources (
      pkg         TEXT    NOT NULL,
      file        TEXT    NOT NULL,
      version     TEXT    NULL,
      commit_sha  TEXT    NULL,
      sha256      TEXT    NOT NULL,
      shaved_at   INTEGER NOT NULL,
      root_path   TEXT    NOT NULL,
      PRIMARY KEY (pkg, file)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS superseded_roots (
      old_root    TEXT    NOT NULL PRIMARY KEY,
      new_root    TEXT    NOT NULL,
      pkg         TEXT    NOT NULL,
      id          TEXT    NOT NULL,
      at          INTEGER NOT NULL
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(23);
  }

  // Migration 23 → 24: observed equivalence between blocks (#1342, DEC-REGISTRY-EQUIVALENCE-001).
  //
  // equivalence_links holds, for an unordered pair of blocks (a_root < b_root), what running both
  // on the same inputs observed: `equivalent` (they agreed on every input run) or `near` (they
  // disagreed on some, listed as counterexamples), the inputs run, how many agreed, and who ran
  // them. Metadata only, outside every block and graph root: it links implementations of one
  // behavior so search can group them and a caller can choose among them.
  if (currentVersion < 24) {
    db.exec(`CREATE TABLE IF NOT EXISTS equivalence_links (
      a_root          TEXT    NOT NULL,
      b_root          TEXT    NOT NULL,
      verdict         TEXT    NOT NULL CHECK (verdict IN ('equivalent', 'near')),
      agreed          INTEGER NOT NULL,
      ran             INTEGER NOT NULL,
      inputs          TEXT    NOT NULL,
      counterexamples TEXT    NOT NULL,
      observed_by     TEXT    NOT NULL,
      created_at      INTEGER NOT NULL,
      PRIMARY KEY (a_root, b_root)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS equivalence_links_b ON equivalence_links(b_root)");
    db.prepare("UPDATE schema_version SET version = ?").run(24);
  }

  // Migration 24 → 25: the commons state of graph implementations and module records
  // (DEC-COMMONS-FEED-GRAPHS-001). Each has the three states a block's `submitted_at` has (NULL never
  // offered, 0 queued, a time accepted) and a fourth, -1, refused by the commons' checks. Same
  // duplicate-column recovery as migration 12. No backfill: NULL is "never offered".
  if (currentVersion < 25) {
    for (const table of ["duc_implementations", "duc_modules"]) {
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN submitted_at INTEGER NULL`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/duplicate column name/i.test(msg)) throw err;
      }
    }
    db.prepare("UPDATE schema_version SET version = ?").run(25);
  }

  // Migration 25 → 26: the commons state of each package's root catalog
  // (DEC-COMMONS-FEED-CATALOGS-001). One row per package whose catalog was replaced while the
  // project sent to the commons: 0 queued, a time once the commons answered every part. A package
  // with no row was never offered and is never sent later. No backfill.
  if (currentVersion < 26) {
    db.exec(`CREATE TABLE IF NOT EXISTS root_catalog_sends (
      pkg          TEXT    PRIMARY KEY,
      submitted_at INTEGER NOT NULL
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(26);
  }

  // Migration 26 → 27: drop runtime_exposure (#1838). Migration 2 created it and nothing ever wrote
  // it, so it holds no rows anywhere; the Provenance field that read it is gone with it.
  if (currentVersion < 27) {
    db.exec("DROP TABLE IF EXISTS runtime_exposure");
    db.prepare("UPDATE schema_version SET version = ?").run(27);
  }

  // Migration 27 → 28: how fast each side of an equivalence link ran on the same inputs (#1342,
  // DEC-REGISTRY-EQUIVALENCE-001), so search can rank equivalent implementations by speed. JSON
  // `{ inputs, aMs, bMs }`, sides in the row's a/b order; NULL when the pair was not timed. Same
  // duplicate-column recovery as migration 12. No backfill: older links were not timed.
  if (currentVersion < 28) {
    try {
      db.exec("ALTER TABLE equivalence_links ADD COLUMN timing TEXT NULL");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name/i.test(msg)) throw err;
    }
    db.prepare("UPDATE schema_version SET version = ?").run(28);
  }

  // Migration 28 → 29: L2 verdicts (#1421). Shave runs the SMT verifier on an atom whose contract
  // states conditions and keeps what it decided here, by block: the verdict, the record
  // (`yakcc-l2-record/1`, canonical JSON: obligations, outcomes, query hashes, encoder, solver,
  // budgets) and its BLAKE3. Outside the block's identity, as `test_history` is: a verdict depends
  // on the solver and its time bound, the block does not. One row per block and record; a timeout
  // or `unknown` is kept as such, never as proven. Pure DDL, no backfill.
  if (currentVersion < 29) {
    db.exec(`CREATE TABLE IF NOT EXISTS l2_verdicts (
      block_merkle_root TEXT    NOT NULL REFERENCES blocks(block_merkle_root),
      verdict           TEXT    NOT NULL,
      record            TEXT    NOT NULL,
      record_hash       TEXT    NOT NULL,
      at                INTEGER NOT NULL,
      PRIMARY KEY (block_merkle_root, record_hash)
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(29);
  }

  // Migration 29 → 30: improvements (#1694, DEC-IMPROVEMENTS-001). A root registered as an
  // improvement of another: the record, content-addressed (improvement_id = BLAKE3 of its canonical
  // JSON without status and time), never deleted. `improves` is indexed: what a project could take
  // is read by the roots it uses. Pure DDL, no backfill.
  if (currentVersion < 30) {
    db.exec(`CREATE TABLE IF NOT EXISTS improvements (
      improvement_id TEXT    PRIMARY KEY,
      improves       TEXT    NOT NULL,
      by_root        TEXT    NOT NULL,
      kinds          TEXT    NOT NULL,
      claims         TEXT    NOT NULL,
      evidence       TEXT    NOT NULL,
      status         TEXT    NOT NULL CHECK (status IN ('claimed', 'checked', 'proved', 'refuted')),
      created_at     INTEGER NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS improvements_improves ON improvements(improves)");
    db.prepare("UPDATE schema_version SET version = ?").run(30);
  }

  // Migration 30 → 31: specializations (#2022, DEC-SPECIALIZE-001). A stored root derived from
  // another by binding parameters to literals and reducing: the root it came from, the bindings
  // (canonical JSON of { <parameter index>: <literal> }) and the reducer that derived it. Outside
  // every identity, like equivalence_links; a receiver re-derives `root` from the other three.
  // `from_root` is indexed: the specializations of a root are read by it. Pure DDL, no backfill.
  if (currentVersion < 31) {
    db.exec(`CREATE TABLE IF NOT EXISTS specializations (
      root        TEXT    PRIMARY KEY,
      from_root   TEXT    NOT NULL,
      bindings    TEXT    NOT NULL,
      derived_by  TEXT    NOT NULL,
      evidence    TEXT    NOT NULL,
      created_at  INTEGER NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS specializations_from ON specializations(from_root)");
    db.prepare("UPDATE schema_version SET version = ?").run(31);
  }

  // Migration 31 → 32: findings (#1693, docs/FINDINGS.md). A finding is stored once, by its id (the
  // hash of what is checked), with the status its check gave; findings are added, never changed.
  // finding_subjects names each implementation a finding is about (`subject`) or was checked with
  // (`probe`), so an audit finds them by graph root. Metadata only, outside every block and graph
  // root. No backfill.
  if (currentVersion < 32) {
    db.exec(`CREATE TABLE IF NOT EXISTS findings (
      id         TEXT    PRIMARY KEY,
      record     TEXT    NOT NULL,
      status     TEXT    NOT NULL CHECK (status IN ('claimed', 'reproduced', 'proved', 'refuted', 'resolved')),
      checked_by TEXT    NULL,
      created_at INTEGER NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS finding_subjects (
      finding_id TEXT NOT NULL REFERENCES findings(id),
      spec_hash  TEXT NOT NULL,
      graph_root TEXT NOT NULL,
      role       TEXT NOT NULL CHECK (role IN ('subject', 'probe')),
      PRIMARY KEY (finding_id, graph_root, role)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS finding_subjects_root ON finding_subjects(graph_root)");
    db.prepare("UPDATE schema_version SET version = ?").run(32);
  }

  // Migration 32 → 33: L2 verdicts of named roots (DEC-FINDINGS-PHASE2-001 §1). verify-l2 run on a
  // root's linked graph against a contract the root implements, with the contracts of the roots it
  // links assumed at their calls: the calls between functions, which no block holds. Kept by graph
  // root and contract, shaped as `l2_verdicts`, outside every identity. Pure DDL, no backfill.
  if (currentVersion < 33) {
    db.exec(`CREATE TABLE IF NOT EXISTS l2_root_verdicts (
      graph_root  TEXT    NOT NULL,
      spec_hash   TEXT    NOT NULL,
      verdict     TEXT    NOT NULL,
      record      TEXT    NOT NULL,
      record_hash TEXT    NOT NULL,
      at          INTEGER NOT NULL,
      PRIMARY KEY (graph_root, spec_hash, record_hash)
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(33);
  }

  // Migration 33 → 34: the licence of a shaved package (#2130 ask 3, DEC-COMMONS-BREADTH-001). The
  // `license` its package.json declares, as an SPDX expression, kept beside the version in
  // shaved_sources and shown wherever a module of the package is offered. Metadata, outside every
  // identity. Pure DDL: rows shaved before it read null (unknown) until the package is shaved again.
  if (currentVersion < 34) {
    // No ADD COLUMN IF NOT EXISTS: a column already there (a migration cut short) is kept.
    try {
      db.exec("ALTER TABLE shaved_sources ADD COLUMN licence TEXT NULL");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name: licence/i.test(msg)) throw err;
    }
    db.prepare("UPDATE schema_version SET version = ?").run(34);
  }

  // Migration 34 → 35: implementations lifted from sloppy-mode source that do something whose
  // meaning differs by mode (#2348, the steward's (a) on #1667, 00:55 UTC 12-22). Every emit is
  // strict, so the emit refuses such an implementation with the reason kept here. Kept by
  // (spec_hash, graph_root), never removed: the same graph from strict source is refused too, which
  // is safe. Outside every identity. Pure DDL, no backfill.
  if (currentVersion < 35) {
    db.exec(`CREATE TABLE IF NOT EXISTS duc_sloppy (
      spec_hash  TEXT NOT NULL,
      graph_root TEXT NOT NULL,
      reason     TEXT NOT NULL,
      PRIMARY KEY (spec_hash, graph_root)
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(35);
  }

  // Migration 35 → 36: the module record an implementation was accepted under, when it named one
  // (#2306, the steward's ruling 3 on #1667, 17:45 UTC 12-23). A root's or a callee's own graph is
  // not its module's statement; it claims that the names it reads free resolve in this record, and
  // a receiver that accepted it on that claim keeps it and serves it with the implementation, so a
  // mirror recomputes check 5 the same way. Kept by (spec_hash, graph_root); the first claim stays.
  // Outside every identity. Pure DDL, no backfill.
  if (currentVersion < 36) {
    db.exec(`CREATE TABLE IF NOT EXISTS duc_module_claims (
      spec_hash  TEXT NOT NULL,
      graph_root TEXT NOT NULL,
      module     TEXT NOT NULL,
      PRIMARY KEY (spec_hash, graph_root)
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(36);
  }

  // Migration 36 → 37: a root's declared types, beside its contract (DEC-CONTRACT-DECLARATIONS-001;
  // the steward's ruling 1 on #1667, 09:45 UTC 12-27). Keyed by the contract's spec hash: the
  // declared signature and the type declarations it names, checked against the contract before it
  // is stored (`declarationsRefusal`). Outside every identity. Pure DDL, no backfill.
  if (currentVersion < 37) {
    db.exec(`CREATE TABLE IF NOT EXISTS duc_declarations (
      spec_hash  TEXT    PRIMARY KEY,
      record     TEXT    NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(37);
  }

  // Migration 37 → 38: why an atom was written instead of an existing one (#2793 P5,
  // DEC-REGISTRY-WRITTEN-INSTEAD-OF-001). A directed link from the atom written (`new_root`) to each
  // atom it was written instead of (`declined_root`), with the reason code given, and for a reason
  // about behaviour the example on which the two differ and what each returns there. `verified`
  // only when both were run on that example and differed; otherwise `unverified` (sets 4 and 5:
  // a stated reason was false in about one decline in four). Metadata only, outside every block,
  // graph root and contract hash, like equivalence_links. Pure DDL, no backfill.
  if (currentVersion < 38) {
    db.exec(`CREATE TABLE IF NOT EXISTS written_instead_of (
      new_root      TEXT    NOT NULL,
      declined_root TEXT    NOT NULL,
      reason        TEXT    NOT NULL,
      status        TEXT    NOT NULL CHECK (status IN ('verified', 'unverified')),
      example       TEXT    NULL,
      new_out       TEXT    NULL,
      declined_out  TEXT    NULL,
      detail        TEXT    NULL,
      observed_by   TEXT    NOT NULL,
      created_at    INTEGER NOT NULL,
      PRIMARY KEY (new_root, declined_root)
    )`);
    db.exec(
      "CREATE INDEX IF NOT EXISTS written_instead_of_declined ON written_instead_of(declined_root)",
    );
    db.prepare("UPDATE schema_version SET version = ?").run(38);
  }

  // Migration 38 → 39: what a copy of a shaved package's code must carry (#2960 row 6,
  // DEC-COMMONS-BREADTH-001). One row per package: its licence file's name and text, the copyright
  // lines its LICENSE/NOTICE files state (a JSON array, empty when they state none) and the author
  // its package.json names, read at the shave and written by `yakcc_get_module` into the fetched
  // file's header and the project's THIRD-PARTY-NOTICES.md. Nothing is made up: a package whose
  // files state no copyright line has none recorded. Metadata, outside every identity. Pure DDL:
  // packages shaved before it have no row until they are shaved again.
  if (currentVersion < 39) {
    db.exec(`CREATE TABLE IF NOT EXISTS package_notices (
      pkg       TEXT NOT NULL PRIMARY KEY,
      file      TEXT NULL,
      text      TEXT NULL,
      copyright TEXT NOT NULL,
      author    TEXT NULL
    )`);
    db.prepare("UPDATE schema_version SET version = ?").run(39);
  }
}

const PROVISIONAL_DUC_TABLES = [
  "duc_signatures",
  "duc_annotations",
  "duc_links",
  "duc_implementations",
  "duc_graphs",
] as const;

const MIGRATION_19_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS duc_graphs (
    graph_identity TEXT    PRIMARY KEY,
    format_version INTEGER NOT NULL,
    structure      BLOB    NOT NULL,
    created_at     INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS duc_implementations (
    spec_hash         TEXT    NOT NULL,
    graph_root        TEXT    NOT NULL,
    graph_identity    TEXT    NOT NULL REFERENCES duc_graphs(graph_identity),
    format_version    INTEGER NOT NULL,
    lifter_version    INTEGER NOT NULL,
    block_root        TEXT    NULL,
    block_merkle_root TEXT    NULL,
    trust_level       TEXT    NULL CHECK (trust_level IN ('claimed', 'conforming', 'corroborated')),
    evidence          TEXT    NULL,
    base_set          TEXT    NULL,
    ts_cache          TEXT    NULL,
    created_at        INTEGER NOT NULL,
    PRIMARY KEY (spec_hash, graph_root)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_duc_implementations_graph ON duc_implementations(graph_identity)",
  "CREATE INDEX IF NOT EXISTS idx_duc_implementations_root ON duc_implementations(graph_root)",
  `CREATE TABLE IF NOT EXISTS duc_links (
    graph_root  TEXT NOT NULL,
    reason      TEXT NOT NULL,
    symbol      TEXT NOT NULL,
    module      TEXT NOT NULL DEFAULT '',
    target_spec TEXT NOT NULL,
    PRIMARY KEY (graph_root, reason, symbol, module)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_duc_links_target ON duc_links(target_spec)",
  `CREATE TABLE IF NOT EXISTS duc_annotations (
    spec_hash   TEXT NOT NULL,
    graph_root  TEXT NOT NULL,
    annotations BLOB NOT NULL,
    PRIMARY KEY (spec_hash, graph_root)
  )`,
  `CREATE TABLE IF NOT EXISTS duc_signatures (
    graph_identity TEXT    PRIMARY KEY REFERENCES duc_graphs(graph_identity),
    signature      TEXT    NOT NULL,
    dimension      INTEGER NOT NULL,
    embedding      BLOB    NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_duc_signatures_dimension ON duc_signatures(dimension)",
  `CREATE TABLE IF NOT EXISTS duc_contracts (
    spec_hash            TEXT    PRIMARY KEY,
    spec_canonical_bytes BLOB    NOT NULL,
    created_at           INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS duc_modules (
    module_root TEXT    PRIMARY KEY,
    record      TEXT    NOT NULL,
    created_at  INTEGER NOT NULL
  )`,
];
