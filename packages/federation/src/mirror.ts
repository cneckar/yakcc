// SPDX-License-Identifier: Apache-2.0
// @decision DEC-MIRROR-REPORT-020: mirrorRegistry orchestrates the Slice D mirror walk.
// Status: decided (WI-020 Dispatch D, MASTER_PLAN.md)
// Title: mirror.ts — spec-hierarchy mirror with idempotency and partial-failure resilience
// Rationale:
//   The v2 mirror walks by spec→block hierarchy (listSpecs → listBlocks) rather than
//   a flat catalog page walk. This maps cleanly onto the registry's selectBlocks(specHash)
//   authority and enables per-spec idempotency checks via registry.getBlock(merkleRoot).
//
//   Schema-version gate: getSchemaVersion() is called FIRST, before any insert. If the
//   remote schema version exceeds the local SCHEMA_VERSION, mirrorRegistry throws
//   SchemaVersionMismatchError immediately — no rows are touched (DEC-TRANSPORT-SCHEMA-VERSION-020).
//
//   Integrity gate: every block goes through pullBlock → deserializeWireBlockTriplet.
//   No inline merkle helper; @yakcc/contracts is the single authority for block identity
//   (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002, DEC-CONTRACTS-AUTHORITY-001).
//
//   Partial failure resilience: a failure on any single block is captured in
//   MirrorReport.failures and the walk continues. The operation is never aborted
//   mid-run except for the schema-version hard abort (FEDERATION_PROTOCOL.md §10).
//
// @decision DEC-V1-FEDERATION-WIRE-ARTIFACTS-002: NO new merkle helper inside federation.
// Status: decided (MASTER_PLAN.md)
// Rationale: Integrity is handled entirely by pullBlock → deserializeWireBlockTriplet →
// @yakcc/contracts.blockMerkleRoot. No direct @noble/hashes import; no blockMerkleRootFromRow.
//
// @decision DEC-NO-OWNERSHIP-011: No ownership fields anywhere.
// Status: decided (MASTER_PLAN.md DEC-NO-OWNERSHIP-011)
//
// @decision DEC-V1-WAVE-1-SCOPE-001: F1 read-only mirror only.
// Status: decided (MASTER_PLAN.md DEC-V1-WAVE-1-SCOPE-001)

import type { BlockMerkleRoot, SpecHash } from "@yakcc/contracts";
import type { Registry } from "@yakcc/registry";
import { SCHEMA_VERSION } from "@yakcc/registry";
import { pullBlock } from "./pull.js";
import type { CatalogPage, MirrorReport, RemotePeer, Transport } from "./types.js";
import { SchemaVersionMismatchError } from "./types.js";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/**
 * Options for mirrorRegistry.
 */
export interface MirrorOptions {
  /**
   * Optional clock override for deterministic tests.
   * Default: () => new Date()
   *
   * Injecting this makes timestamp assertions in tests deterministic without
   * mocking global Date.
   */
  readonly clock?: () => Date;
  /**
   * When to stop (ms since the epoch, as Date.now()): no new block is started after it, the ones
   * under way finish, and the report says `complete: false`. Run again to resume: what is held is
   * skipped. Default: none.
   */
  readonly deadline?: number;
  /** Blocks pulled at once (default 8). */
  readonly concurrency?: number;
}

/** Remote catalog page size: the server's maximum (serve.ts MAX_CATALOG_LIMIT). */
const CATALOG_PAGE = 1000;

/**
 * Runs `fn` over `items`, `n` at a time, in order of start; stops starting new ones once `stop()`
 * says so. Resolves when every started one has finished.
 */
export async function eachConcurrently<T>(
  items: readonly T[],
  n: number,
  fn: (item: T) => Promise<void>,
  stop: () => boolean = () => false,
): Promise<{ started: number }> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && !stop()) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return { started: next };
}

/** Every block root a peer's catalog lists, page by page; undefined when it has no catalog. */
async function remoteCatalog(
  transport: Transport,
  serveUrl: RemotePeer,
): Promise<BlockMerkleRoot[] | undefined> {
  const out: BlockMerkleRoot[] = [];
  let after: BlockMerkleRoot | null = null;
  try {
    for (;;) {
      const page: CatalogPage = await transport.fetchCatalogPage(serveUrl, after, CATALOG_PAGE);
      out.push(...page.blocks);
      if (page.nextCursor === null || page.blocks.length === 0) return out;
      after = page.nextCursor;
    }
  } catch {
    // A peer without GET /v1/blocks (before WI-792): walked by spec instead.
    return undefined;
  }
}

/** Every block root the local registry holds. */
async function localCatalog(registry: Registry): Promise<Set<string>> {
  const held = new Set<string>();
  let after: BlockMerkleRoot | null = null;
  for (;;) {
    const page = await registry.listCatalogPage(after, CATALOG_PAGE);
    for (const b of page.blocks) held.add(b);
    if (page.nextCursor === null || page.blocks.length === 0) return held;
    after = page.nextCursor;
  }
}

// ---------------------------------------------------------------------------
// mirrorRegistry
// ---------------------------------------------------------------------------

/**
 * Mirror all blocks from a remote peer's registry into the local registry.
 *
 * Production sequence (DEC-MIRROR-REPORT-020):
 *   1. Capture startedAt = clock().toISOString().
 *   2. getSchemaVersion(serveUrl): if remote > local SCHEMA_VERSION → throw
 *      SchemaVersionMismatchError IMMEDIATELY. No rows touched.
 *   3. listSpecs(serveUrl): for each spec hash,
 *      listBlocks(serveUrl, specHash): for each block merkle root,
 *        - increment blocksConsidered.
 *        - idempotency check: if registry.getBlock(root) returns non-null → skip, increment blocksSkipped.
 *        - pullBlock(serveUrl, root, { transport }): integrity gate via deserializeWireBlockTriplet.
 *        - registry.storeBlock(row): persist.
 *        - increment blocksInserted.
 *        - on any error: push failure entry, continue.
 *      - increment specsWalked after each spec (success or partial failure).
 *   4. Capture finishedAt = clock().toISOString().
 *   5. Return MirrorReport.
 *
 * Authority invariants:
 *   - Integrity: pullBlock → deserializeWireBlockTriplet → @yakcc/contracts blockMerkleRoot().
 *     No new merkle helper in this file (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002).
 *   - No ownership fields (DEC-NO-OWNERSHIP-011).
 *   - No F2 publishing (DEC-V1-WAVE-1-SCOPE-001).
 *
 * @param serveUrl  - The remote peer's mirror URL (RemotePeer).
 * @param registry  - The local registry to mirror blocks into.
 * @param transport - The Transport implementation for all remote calls.
 * @param options   - Optional: clock override for deterministic timestamps in tests.
 * @returns         A MirrorReport describing the completed mirror operation.
 * @throws SchemaVersionMismatchError if the remote schema version exceeds SCHEMA_VERSION.
 */
export async function mirrorRegistry(
  serveUrl: RemotePeer,
  registry: Registry,
  transport: Transport,
  options?: MirrorOptions,
): Promise<MirrorReport> {
  const clock = options?.clock ?? (() => new Date());

  // Step 1: capture start time.
  const startedAt = clock().toISOString();

  // Step 2: schema-version gate — MUST run before any insert.
  // Per DEC-TRANSPORT-SCHEMA-VERSION-020: if remote schemaVersion > local SCHEMA_VERSION,
  // throw immediately. No rows are written before this check.
  const { schemaVersion: remoteSchemaVersion } = await transport.getSchemaVersion(serveUrl);
  if (remoteSchemaVersion > SCHEMA_VERSION) {
    throw new SchemaVersionMismatchError({
      remoteSchemaVersion,
      localSchemaVersion: SCHEMA_VERSION,
    });
  }

  // Step 3: the blocks the peer holds and this registry does not, pulled several at a time (#1862).
  // The peer's catalog (GET /v1/blocks, 1000 a page) against the local one: a registry seeded
  // with most of the peer's blocks asks for the rest only, in a few dozen requests. A peer with no
  // catalog is walked by spec (listSpecs → listBlocks), as before.
  const deadline = options?.deadline;
  const stop = (): boolean => deadline !== undefined && Date.now() >= deadline;
  let blocksConsidered = 0;
  let blocksInserted = 0;
  let blocksSkipped = 0;
  const failures: Array<{
    readonly specHash: string;
    readonly blockMerkleRoot: string | null;
    readonly reason: string;
    readonly at: string;
  }> = [];
  const reasonOf = (err: unknown): string =>
    err instanceof Error ? err.message : typeof err === "string" ? err : "unknown error";

  const specHashes = await transport.listSpecs(serveUrl);
  const remote = await remoteCatalog(transport, serveUrl);
  // (spec, root) pairs to consider: the spec is known on the spec walk, and read from the block on
  // the catalog's.
  let wanted: { specHash: string; root: BlockMerkleRoot }[];
  if (remote !== undefined) {
    const held = await localCatalog(registry);
    blocksConsidered = remote.length;
    wanted = [];
    for (const root of remote) {
      if (held.has(root)) blocksSkipped++;
      else wanted.push({ specHash: "", root });
    }
  } else {
    wanted = [];
    for (const specHash of specHashes as SpecHash[]) {
      if (stop()) break;
      for (const root of await transport.listBlocks(serveUrl, specHash)) {
        blocksConsidered++;
        // Idempotency check: if the row already exists, skip it.
        if ((await registry.getBlock(root)) !== null) blocksSkipped++;
        else wanted.push({ specHash, root });
      }
    }
  }

  const { started } = await eachConcurrently(
    wanted,
    options?.concurrency ?? 8,
    async ({ specHash, root }) => {
      try {
        // Pull and integrity-check via pullBlock → deserializeWireBlockTriplet: the authority
        // path, no inline merkle computation (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002).
        const row = await pullBlock(serveUrl, root, { transport });
        await registry.storeBlock(row);
        blocksInserted++;
      } catch (err: unknown) {
        // Per FEDERATION_PROTOCOL.md §10: individual block failures are loud, partial, and
        // recoverable. Capture and continue — do not abort the walk.
        failures.push({
          specHash,
          blockMerkleRoot: root,
          reason: reasonOf(err),
          at: clock().toISOString(),
        });
      }
    },
    stop,
  );
  const complete = started === wanted.length && !(remote === undefined && stop());
  // Every spec the peer lists was walked, unless the deadline cut the walk short.
  const specsWalked = complete ? specHashes.length : 0;

  // Step 4: capture finish time.
  const finishedAt = clock().toISOString();

  // Step 5: return the report.
  return {
    serveUrl,
    schemaVersion: remoteSchemaVersion,
    startedAt,
    finishedAt,
    specsWalked,
    blocksConsidered,
    blocksInserted,
    blocksSkipped,
    failures,
    ...(complete ? {} : { complete: false }),
  };
}
