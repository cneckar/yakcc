// SPDX-License-Identifier: Apache-2.0
//
// seed-yakcc.ts — handler for `yakcc seed --yakcc`
//
// Imports the yakcc bootstrap corpus into the user's local registry. The source
// is `bootstrap/expected-roots.json` plus the bootstrap SQLite at
// `bootstrap/yakcc.registry.sqlite`. These are the real-shaved atoms produced
// by `yakcc bootstrap` — never synthetic (never-synthetic cornerstone).
//
// @decision DEC-CLI-SEED-YAKCC-001
// @title yakcc seed --yakcc: flag-gated bootstrap corpus import
// @status accepted (WI-384 / issue #384)
// @rationale
//   FLAG VS AUTO-SEED: DEC-CLI-INIT-001 explicitly decided "no auto-seed —
//   yakcc init creates an empty registry and prints a next-step hint." This
//   implementation respects that decision: `--yakcc` is an explicit opt-in flag
//   on the existing `seed` command. Users who only want their own project's atoms
//   are unaffected by the default `yakcc seed` path. The flag gates the bootstrap
//   corpus import and is documented in USING_YAKCC.md § 4.
//
//   CORPUS RESOLUTION: see DEC-BOOTSTRAP-SEED-ASSET-001 (src/seed-asset.ts, #1656). A file the
//   user passes, else `bootstrap/yakcc.registry.sqlite` above the CLI (a checkout that ran
//   `yakcc bootstrap`), else the pinned release asset (cached, or downloaded and verified by
//   sha256 unless the install is airgapped).
//
//   GRAPHS AND LINKS (#1656): after the blocks, every DUC implementation of the corpus (its graph,
//   links, contract, annotations, retrieval signature) and every module record is copied, so a
//   seeded registry's `yakcc query` results carry graphs and links.
//
//   PER-ATOM BMR VERIFICATION: `storeBlock()` recomputes `blockMerkleRoot` from
//   the stored spec/impl/proof bytes (DEC-V1-FEDERATION-WIRE-ARTIFACTS-002
//   registry-side integrity gate). `validateOnStore: true` is the default and is
//   preserved here — we do NOT pass `validateOnStore: false`. If any block in the
//   bootstrap corpus fails verification (e.g. corrupted sqlite), the import stops
//   and fails loud. Silently skipping corrupt blocks is a forbidden shortcut.
//
//   IDEMPOTENCY: `storeBlock()` uses INSERT OR IGNORE for the blocks table
//   (DEC-STORAGE-IDEMPOTENT-001). A second `yakcc seed --yakcc` on an already-seeded
//   registry is a no-op for existing blocks; new blocks (if the corpus was updated)
//   are imported.
//
//   EMBEDDING: each imported block is re-embedded using the user's configured
//   embedding provider. The bootstrap sqlite was re-embedded with bge-small-en-v1.5
//   as part of issue #1017 (DEC-1123-SEED-BGE-NATIVE-001, supersedes the old
//   DEC-V2-BOOTSTRAP-EMBEDDING-001 zero-vector scheme). The user's registry gets
//   real bge-small embeddings, enabling semantic `yakcc query` to work correctly.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BlockMerkleRoot } from "@yakcc/contracts";
import {
  canonicalizeText,
  createLocalEmbeddingProvider,
  modeFetches,
  networkMode,
} from "@yakcc/contracts";
import {
  type Registry,
  type RegistryOptions,
  type RootNameRow,
  type ShavedSourceRow,
  openRegistry,
  openRegistrySnapshot,
} from "@yakcc/registry";
import type { Logger } from "../index.js";
import {
  SEED_ASSET,
  type SeedAsset,
  cachedSeedAsset,
  downloadSeedAsset,
  materializeSeedFile,
  seedCacheDir,
} from "../seed-asset.js";

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

// @decision DEC-CLI-INIT-SEED-LOUD-001
// @title Split seedYakccCorpus failure into absent (quiet) vs present-throwing (loud)
// @status accepted (WI-1111 / issue #1111)
// @rationale
//   PROBLEM: the previous implementation threw for BOTH "corpus file not found"
//   and "corpus exists but is broken". init.ts caught all throws with a single
//   non-fatal warning, silently leaving new users with an empty registry when a
//   broken corpus file was present.
//
//   SPLIT: introduce SeedResult discriminated union so the caller can distinguish:
//     - { status: "absent" }  → corpus file was not found on disk (deliberate
//       fallback, e.g. binary dist without bundled corpus). init stays quiet, exits 0.
//     - { status: "seeded" }  → success path; count is atoms processed.
//   Any throw from seedYakccCorpus now unambiguously means "corpus file EXISTS
//   but the seed operation failed" — a correctness failure that init must surface
//   loudly (non-zero exit, stderr banner).
//
//   CALLER CONTRACT: init.ts branches on SeedResult. Absent → warning only.
//   Seeded → existing count handling. Caught throw → loud banner + exit 1.
//
//   BACKWARD COMPAT: callers that only use seedYakccCorpus directly (e.g. the
//   `seed --yakcc` command handler) must be updated to handle the new return type.
//   seed.ts already checks the returned count, so it receives { status: "seeded",
//   count: N } and uses count — no behavior change for that path.

/**
 * Discriminated result returned by seedYakccCorpus.
 *
 * `absent` — the bootstrap corpus sqlite was not found on disk. This is a
 *   deliberate fallback (e.g. binary distribution without bundled corpus).
 *   The caller should emit a quiet warning and continue without error.
 *
 * `seeded` — corpus was found and imported successfully. `count` is the number
 *   of atoms processed (INSERT OR IGNORE; existing atoms count as 0 new imports).
 */
export type SeedResult =
  | { status: "absent"; reason: string }
  | {
      status: "seeded";
      count: number;
      /**
       * The seed's readable texts by key (build-seed.mjs, the steward #2348 12-26 01:10): what
       * `yakcc emit --target ts --strict` writes for each pinned root. `init` writes them beside
       * the registry, where a fetch serves one only under the key it computes.
       */
      readableTexts?: Record<string, string>;
    };

/**
 * Options for seedYakccCorpus. Mirrors SeedOptions in seed.ts for consistency.
 */
export interface SeedYakccOptions {
  /** Embedding provider forwarded to openRegistry. Tests inject offline provider. */
  embeddings?: RegistryOptions["embeddings"];
  /**
   * Override the path to the bootstrap corpus sqlite.
   *
   * Production: omit — resolved automatically by findBootstrapSqlite().
   * Tests (worktree): pass the real path since the worktree has a different
   * root from the main repo checkout where bootstrap/ lives.
   *
   * @decision DEC-CLI-SEED-YAKCC-001: corpusPath override is the injection seam
   *   for test isolation in git worktrees. It does NOT change the production
   *   resolution path (import.meta.url-relative walk to repo root).
   */
  corpusPath?: string;
  /**
   * A seed file the user passed (`--seed-file`, or YAKCC_SEED_FILE when this is omitted): a
   * registry, raw or Brotli-compressed. Unlike corpusPath, a missing file is an error.
   */
  seedFile?: string;
  /** Do not download the seed asset (`--airgapped`; when omitted, the project's mode decides). */
  offline?: boolean;
  /**
   * The target registry's provider cache (DEC-SEED-REUSE-VECTORS-001): when the corpus was embedded
   * with the target's model, its vectors are put here, keyed by the text they embed, so the target
   * does not embed them again.
   */
  vectorCache?: { readonly cache: Map<string, Float32Array>; readonly modelId: string };
  /** Look for `bootstrap/yakcc.registry.sqlite` above the CLI (default true). */
  searchCheckout?: boolean;
  /** Test seams for the download: the asset, its cache directory and fetch. */
  asset?: SeedAsset;
  cacheDir?: string;
  fetchImpl?: typeof fetch;
}

/** Where the seed registry comes from: a path on disk, or absent with the reason. */
async function resolveSeedSource(
  opts: SeedYakccOptions,
  logger: Logger,
): Promise<{ path: string } | { absent: string }> {
  // An explicit corpusPath (tests, export tooling) keeps its old meaning: absent when missing.
  if (opts.corpusPath !== undefined) {
    return existsSync(opts.corpusPath)
      ? { path: opts.corpusPath }
      : { absent: `bootstrap corpus not found at ${opts.corpusPath}` };
  }
  const cacheDir = opts.cacheDir ?? seedCacheDir();
  const seedFile = opts.seedFile ?? nonEmpty(process.env.YAKCC_SEED_FILE);
  if (seedFile !== undefined) {
    if (!existsSync(seedFile))
      throw new Error(`yakcc seed --yakcc: seed file ${seedFile} does not exist`);
    return { path: await materializeSeedFile(seedFile, cacheDir) };
  }
  const local = opts.searchCheckout === false ? null : findBootstrapSqlite();
  if (local !== null) return { path: local };
  const asset = opts.asset ?? SEED_ASSET;
  const cached = cachedSeedAsset(asset, cacheDir);
  if (cached !== null) return { path: cached };
  const offline = opts.offline ?? !modeFetches(networkMode());
  const howToPass = `Download ${asset.url} on a connected machine and pass it with --seed-file <file> (or YAKCC_SEED_FILE).`;
  if (offline) {
    return { absent: `bootstrap corpus not available offline. ${howToPass}` };
  }
  if (asset.sqliteSha256 === "") {
    return { absent: "no bootstrap corpus is pinned in this build of yakcc" };
  }
  logger.log(`yakcc seed --yakcc: downloading the bootstrap registry (${asset.tag})...`);
  try {
    return { path: await downloadSeedAsset(asset, cacheDir, opts.fetchImpl ?? fetch) };
  } catch (err) {
    throw new Error(
      `yakcc seed --yakcc: could not fetch the bootstrap registry: ${String(err)}. ${howToPass}`,
    );
  }
}

function nonEmpty(v: string | undefined): string | undefined {
  return v === undefined || v === "" ? undefined : v;
}

// ---------------------------------------------------------------------------
// findBootstrapSqlite — locate bootstrap/yakcc.registry.sqlite
//
// @decision DEC-CLI-SEED-YAKCC-001 (corpus resolution)
// Walks upward from this file's location checking each ancestor directory for
// `bootstrap/yakcc.registry.sqlite`. This handles both the production case
// (CLI running from packages/cli/dist/ inside the main checkout) and the git
// worktree development case (CLI running inside .worktrees/<name>/ while
// bootstrap/ lives in the main checkout above .worktrees/).
//
// The direct-walk approach is more robust than finding a "repo root" first,
// because git worktrees have their own pnpm-workspace.yaml (identical copy)
// while the bootstrap corpus is not duplicated into the worktree.
// ---------------------------------------------------------------------------

/**
 * Resolve the bootstrap SQLite path from the CLI module location.
 *
 * Walks upward from this compiled file's directory, checking each ancestor
 * for `bootstrap/yakcc.registry.sqlite`. Handles both:
 *   - Main checkout: `packages/cli/dist/` → walk up → repo root has `bootstrap/`
 *   - Git worktree: `.worktrees/<name>/packages/cli/dist/` → walk further up →
 *     main checkout root (above `.worktrees/`) has `bootstrap/`
 *
 * @returns Absolute path to the bootstrap SQLite, or null if not found.
 */
function findBootstrapSqlite(): string | null {
  let dir = dirname(fileURLToPath(import.meta.url));
  // Walk up to 30 levels — enough to reach the repo root from any nested path.
  for (let i = 0; i < 30; i++) {
    const candidate = join(dir, "bootstrap", "yakcc.registry.sqlite");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break; // filesystem root reached
    dir = parent;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bootstrap provider selection
//
// @decision DEC-1123-SEED-BGE-NATIVE-001 (supersedes DEC-V2-BOOTSTRAP-EMBEDDING-001)
// The bootstrap corpus (bootstrap/yakcc.registry.sqlite) was re-embedded with
// bge-small-en-v1.5 as part of issue #1017. registry_meta.embedding_model_id is
// 'Xenova/bge-small-en-v1.5'. Opening with a null-zero provider triggers the
// DEC-EMBED-REGISTRY-META-001 mismatch guard. The bootstrap read path uses
// createLocalEmbeddingProvider() (imported above) so modelId matches.
//
// The old makeZeroEmbeddingProvider() function has been removed — it was the
// single caller of the mismatching null-zero path. Deletion-first: no parallel
// authorities. Tests that need offline isolation inject createOfflineEmbeddingProvider()
// via opts.embeddings (which has a modelId that matches an offline/test registry,
// not the real bootstrap db).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// seedYakccCorpus — public command handler
// ---------------------------------------------------------------------------

/**
 * Import the yakcc bootstrap corpus into the target registry.
 *
 * Resolves the bootstrap SQLite, exports its manifest, hydrates each block via
 * getBlock(), and stores it into the user's registry via storeBlock(). All
 * blocks are subject to the storeBlock integrity gate (BMR recompute,
 * validateOnStore: true). Fails loud on the first corrupted block.
 *
 * The target registry MUST already be open (initialized) — this function does
 * not open or close it; the caller owns the registry lifecycle.
 *
 * Return contract (DEC-CLI-INIT-SEED-LOUD-001):
 *   - `{ status: "absent" }` — corpus sqlite was NOT found on disk. The caller
 *     MUST treat this as a quiet fallback (exit 0, warning only). This is NOT
 *     an error — binary distributions intentionally ship without a bundled corpus.
 *   - `{ status: "seeded", count }` — corpus found and imported successfully.
 *   - throws — corpus sqlite EXISTS but the seed operation failed (e.g. schema
 *     mismatch, IO error, BMR integrity failure). The caller MUST surface this
 *     loudly: non-zero exit + stderr banner.
 *
 * @param registry - Open, initialized target registry.
 * @param opts     - Options (embedding provider for the source bootstrap db).
 * @param logger   - Output sink.
 * @returns SeedResult discriminated union (see above).
 */
export async function seedYakccCorpus(
  registry: Registry,
  opts: SeedYakccOptions,
  logger: Logger,
): Promise<SeedResult> {
  // Locate the bootstrap sqlite (DEC-BOOTSTRAP-SEED-ASSET-001). A path that does not exist is
  // "absent", never opened: SQLite would silently create an empty file.
  const source = await resolveSeedSource(opts, logger);
  if ("absent" in source) {
    // Corpus absent — a quiet fallback for `init`, an error for an explicit `seed --yakcc`.
    // (DEC-CLI-INIT-SEED-LOUD-001)
    return { status: "absent", reason: source.absent };
  }
  const sqlitePath = source.path;

  logger.log(`yakcc seed --yakcc: loading corpus from ${sqlitePath}`);

  // Open the bootstrap sqlite as a READ source.
  //
  // @decision DEC-1123-SEED-BGE-NATIVE-001 (supersedes DEC-V2-BOOTSTRAP-EMBEDDING-001)
  // The bootstrap corpus was re-embedded with bge-small-en-v1.5 as part of issue #1017.
  // registry_meta.embedding_model_id is 'Xenova/bge-small-en-v1.5' with embCount > 0.
  // Opening with the old zero provider (modelId='bootstrap/null-zero') triggers the
  // DEC-EMBED-REGISTRY-META-001/002 mismatch guard and throws embedding_model_mismatch.
  // Fix: open with createLocalEmbeddingProvider() so modelId matches the stored value.
  // null-zero is retained ONLY for :memory:/verify paths where no real embeddings exist.
  //
  // If the caller passed an explicit embeddings override (test injection seam), use it —
  // tests that need offline isolation inject createOfflineEmbeddingProvider() via opts.embeddings.
  // Production uses the real bge provider (may load model from cache on first call).
  const bootstrapProvider: RegistryOptions["embeddings"] =
    opts.embeddings ?? createLocalEmbeddingProvider();

  let sourceRegistry: Registry;
  try {
    // The corpus is a source: read from a copy, so opening (which migrates) never writes it (#1291).
    sourceRegistry = await openRegistrySnapshot(sqlitePath, {
      embeddings: bootstrapProvider,
    });
  } catch (err) {
    throw new Error(
      `yakcc seed --yakcc: failed to open bootstrap corpus at ${sqlitePath}: ${String(err)}`,
    );
  }

  // Export the manifest — returns all blockMerkleRoots in the bootstrap db.
  let manifest: readonly { blockMerkleRoot: string }[];
  try {
    manifest = await sourceRegistry.exportManifest();
  } catch (err) {
    await sourceRegistry.close();
    throw new Error(
      `yakcc seed --yakcc: failed to export manifest from bootstrap corpus: ${String(err)}`,
    );
  }

  // A corpus that holds nothing a seed copies is not a corpus (#2853): an empty or foreign registry
  // at the corpus path would otherwise "seed" 0 atoms and report success. Refuse it by name.
  if (
    manifest.length === 0 &&
    (await sourceRegistry.enumerateDucSpecs()).length === 0 &&
    (await sourceRegistry.listDucModules()).length === 0 &&
    (await sourceRegistry.listRootNames()).length === 0 &&
    ((await sourceRegistry.listSources?.()) ?? []).length === 0
  ) {
    await sourceRegistry.close();
    throw new Error(
      `yakcc seed --yakcc: the bootstrap corpus at ${sqlitePath} holds nothing to seed (no blocks, graphs, modules, catalog entries or source rows), so it is not a corpus \`yakcc bootstrap\` wrote: an empty or foreign registry at that path. Remove it, or pass the corpus with --seed-file <file>.`,
    );
  }

  logger.log(`yakcc seed --yakcc: manifest has ${manifest.length} entries — importing...`);

  // The corpus's vectors, when its model is the target's (DEC-SEED-REUSE-VECTORS-001).
  const reuse =
    opts.vectorCache !== undefined &&
    (await sourceRegistry.getStoredEmbeddingModelId()) === opts.vectorCache.modelId;
  const specVectors = new Map<string, Float32Array>();
  if (reuse)
    for (const e of await sourceRegistry.exportAllEmbeddings())
      specVectors.set(e.specHash, Float32Array.from(e.vector));

  let imported = 0;
  const skipped = 0;

  for (const entry of manifest) {
    const merkleRoot = entry.blockMerkleRoot as BlockMerkleRoot;

    // Hydrate the full block triplet from the source registry.
    let block: Awaited<ReturnType<typeof sourceRegistry.getBlock>>;
    try {
      block = await sourceRegistry.getBlock(merkleRoot);
    } catch (err) {
      await sourceRegistry.close();
      throw new Error(
        `yakcc seed --yakcc: failed to read block ${merkleRoot} from bootstrap corpus: ${String(err)}`,
      );
    }

    if (block === null) {
      // This should not happen (manifest entries should all be in the db), but
      // if it does, fail loud — silently skipping is a forbidden shortcut.
      await sourceRegistry.close();
      throw new Error(
        `yakcc seed --yakcc: manifest entry ${merkleRoot} not found in bootstrap corpus db. The corpus may be corrupted. Do not weaken this check.`,
      );
    }

    // Store into the user's registry.
    // storeBlock() runs validateOnStore: true by default — this is the per-atom
    // BMR verification required by the issue (DEC-CLI-SEED-YAKCC-001).
    // If validation fails, the error propagates up and the import stops loudly.
    if (reuse && opts.vectorCache !== undefined) {
      const v = specVectors.get(block.specHash);
      if (v !== undefined) {
        const spec = JSON.parse(new TextDecoder().decode(block.specCanonicalBytes));
        opts.vectorCache.cache.set(canonicalizeText(spec), v);
      }
    }
    try {
      await registry.storeBlock(block);
      imported++;
    } catch (err) {
      const e = err as Error & { reason?: string };
      if (e.reason === "integrity_failed") {
        // Block failed BMR recompute — corrupted in the bootstrap corpus.
        // Fail loud immediately (forbidden shortcut: silent skip).
        await sourceRegistry.close();
        throw new Error(
          `yakcc seed --yakcc: BMR integrity check failed for block ${merkleRoot}. The bootstrap corpus may be corrupted. Import aborted. Original error: ${e.message}`,
        );
      }
      // Other errors (e.g. DB write failure) also propagate loudly.
      await sourceRegistry.close();
      throw new Error(`yakcc seed --yakcc: failed to store block ${merkleRoot}: ${String(err)}`);
    }
  }

  // The graphs, links and module records (#1656). storeDucImplementation is idempotent on the
  // (contract, root) pair, and re-embeds each graph's retrieval signature with this registry's
  // provider.
  let graphs = 0;
  let modules = 0;
  let roots = 0;
  try {
    if (reuse && opts.vectorCache !== undefined)
      for (const sv of await sourceRegistry.exportDucSignatureVectors())
        opts.vectorCache.cache.set(sv.signature, sv.vector);
    for (const spec of await sourceRegistry.enumerateDucSpecs()) {
      const contract = await sourceRegistry.getDucContract(spec);
      for (const root of await sourceRegistry.listDucImplementations(spec)) {
        const row = await sourceRegistry.getDucImplementation(spec, root);
        if (row === null) continue;
        await registry.storeDucImplementation({ ...row, specCanonicalBytes: contract });
        graphs++;
      }
    }
    for (const m of await sourceRegistry.listDucModules()) {
      await registry.storeDucModule(m);
      modules++;
    }
    // Each root's declarations record (DEC-CONTRACT-DECLARATIONS-001), checked again against its
    // contract as it is stored here: the seed carries the records for the roots it carries.
    for (const d of await sourceRegistry.listDucDeclarations())
      await registry.storeDucDeclarations(d.specHash, d.record);
    // The root catalog of yakcc's own packages (#1871), so module search has a library offline.
    // A package the project already catalogs keeps its own entries: the corpus's are added beside
    // them, never in their place.
    const byPkg = new Map<string, RootNameRow[]>();
    for (const r of await sourceRegistry.listRootNames())
      byPkg.set(r.pkg, [...(byPkg.get(r.pkg) ?? []), r]);
    for (const [pkg, rows] of byPkg) {
      if ((await registry.listRootNames(pkg)).length === 0)
        await registry.replaceRootNames(pkg, rows);
      else if (registry.addRootNames !== undefined) await registry.addRootNames(pkg, rows);
      else continue;
      roots += rows.length;
    }
    // Each package's source rows, for the licence its package.json declares (#2130 ask 3, #2634):
    // a module's licence is read from them, and without them every seeded module said `unknown`.
    // They were shaved elsewhere, so their directory is none here (`rootPath` ""): `yakcc stale`
    // checks only what this machine shaved. A package the project shaved itself keeps its own.
    if (sourceRegistry.listSources !== undefined && registry.replaceSources !== undefined) {
      const sourcesByPkg = new Map<string, ShavedSourceRow[]>();
      for (const r of await sourceRegistry.listSources())
        sourcesByPkg.set(r.pkg, [...(sourcesByPkg.get(r.pkg) ?? []), { ...r, rootPath: "" }]);
      for (const [pkg, rows] of sourcesByPkg)
        if (((await registry.listSources?.(pkg)) ?? []).length === 0)
          await registry.replaceSources(pkg, rows);
    }
    // Each package's notice (#2960 row 6, schema 39): the licence text and copyright lines a
    // fetched module's header and THIRD-PARTY-NOTICES.md carry. A package the project shaved
    // itself keeps its own.
    if (sourceRegistry.listNotices !== undefined && registry.replaceNotice !== undefined)
      for (const [pkg, notice] of await sourceRegistry.listNotices())
        if (((await registry.getNotice?.(pkg)) ?? null) === null)
          await registry.replaceNotice(pkg, notice);
  } catch (err) {
    await sourceRegistry.close();
    throw new Error(`yakcc seed --yakcc: failed to copy the corpus graphs: ${String(err)}`);
  }
  logger.log(
    `yakcc seed --yakcc: imported ${graphs} graph implementations, ${modules} module records and ${roots} root catalog entries`,
  );

  await sourceRegistry.close();

  // storeBlock uses INSERT OR IGNORE, so `imported` counts all store calls that
  // succeeded (including no-ops for already-present blocks). We can't distinguish
  // new vs existing without a pre-check, but that's acceptable — the idempotency
  // guarantee is that re-running produces the same registry state (DEC-STORAGE-IDEMPOTENT-001).
  // The count shown is "processed" atoms from the bootstrap corpus.
  logger.log(
    `yakcc seed --yakcc: imported ${imported} atoms from bootstrap corpus (${skipped} skipped)`,
  );
  // Return discriminated "seeded" result. Any throw above means the corpus EXISTS
  // but is broken — the caller handles that loudly. (DEC-CLI-INIT-SEED-LOUD-001)
  const readableTexts = seedReadableTexts(sqlitePath);
  return {
    status: "seeded",
    count: imported,
    ...(readableTexts !== undefined ? { readableTexts } : {}),
  };
}

/** The seed's `seed_readable_texts` rows by key, or undefined when it has none (an older seed). */
export function seedReadableTexts(sqlitePath: string): Record<string, string> | undefined {
  try {
    const Database = createRequire(import.meta.url)("better-sqlite3") as new (
      path: string,
      options: { readonly: boolean },
    ) => {
      prepare(sql: string): { all(): unknown[] };
      close(): void;
    };
    const db = new Database(sqlitePath, { readonly: true });
    try {
      const rows = db.prepare("SELECT key, text FROM seed_readable_texts").all() as {
        key: string;
        text: string;
      }[];
      return Object.fromEntries(rows.map((r) => [r.key, r.text]));
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
