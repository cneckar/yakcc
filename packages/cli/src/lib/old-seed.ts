// SPDX-License-Identifier: Apache-2.0
/**
 * `init` over a registry an earlier version seeded (the steward's ruling of 12-23 17:45 on #1667,
 * ruling 2): the old seed is told from the user's atoms exactly, not guessed.
 *
 * Each published version pinned one seed file, with its sha256. That file is the list: every row
 * of the registry that is in it came from the seed; every other row is the user's. Rows compared:
 * blocks, graph implementations, module records and catalog names, by their keys.
 *
 * - Every row is the seed's: the registry is moved aside (`registry.sqlite.<version>`) and `init`
 *   seeds the starter pack in its place.
 * - Some rows are the user's: the registry is moved aside unchanged, and those rows are copied into
 *   a new registry, which `init` then seeds with the pack. Nothing of the user's is deleted, and the
 *   old seed's roots are not in the search.
 *
 * The seed is read from the cache, where that version's `init` left it; when it is not there and the
 * registry is the size of that seed, it is downloaded once (not when nothing may be fetched).
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { EmbeddingProvider } from "@yakcc/contracts";
import { openRegistry, openRegistrySnapshot } from "@yakcc/registry";
import Database from "better-sqlite3";
import { type SeedAsset, cachedSeedAsset, downloadSeedAsset } from "../seed-asset.js";

/** A seed an earlier published version pinned, and how many blocks it holds. */
export interface PreviousSeed {
  readonly version: string;
  readonly asset: SeedAsset;
  readonly blocks: number;
}

/** Read from the published 0.8.0-alpha.0 tarball's bundled SEED_ASSET. */
export const PREVIOUS_SEEDS: readonly PreviousSeed[] = [
  {
    version: "0.8.0-alpha.0",
    asset: {
      tag: "bootstrap-registry-2026-12-13-49077857797",
      url: "https://github.com/cneckar/yakcc/releases/download/bootstrap-registry-2026-12-13-49077857797/yakcc.registry.sqlite.br",
      compressedSha256: "747c1b800cf8c61e892684207f3da73b534c358c8c49ea28866938c6cca2ea31",
      sqliteSha256: "3de5af1c53a1f0c023c2afa8bd8e5057de6e63d6588546a006df6d34247cf0dd",
    },
    blocks: 25033,
  },
];

/** The registry's rows that are not the seed's, by key; and how many of its blocks are. */
export interface SeedComparison {
  readonly seedBlocks: number;
  readonly blocks: readonly string[];
  readonly implementations: readonly { specHash: string; graphRoot: string }[];
  readonly modules: readonly string[];
  readonly rootNames: readonly { pkg: string; id: string }[];
}

const hasTable = (db: Database.Database, schema: string, table: string): boolean =>
  db
    .prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) !== undefined;

/** Compares a registry with a seed file, row by row, reading both and writing neither. */
export function compareWithSeed(registryPath: string, seedPath: string): SeedComparison {
  const db = new Database(registryPath, { readonly: true, fileMustExist: true });
  try {
    db.prepare("ATTACH DATABASE ? AS seed").run(seedPath);
    const rows = <T>(table: string, keys: string[]): T[] => {
      if (!hasTable(db, "main", table)) return [];
      const cols = keys.join(", ");
      if (!hasTable(db, "seed", table))
        return db.prepare(`SELECT ${cols} FROM main.${table}`).all() as T[];
      return db
        .prepare(`SELECT ${cols} FROM main.${table} EXCEPT SELECT ${cols} FROM seed.${table}`)
        .all() as T[];
    };
    const seedBlocks = hasTable(db, "seed", "blocks")
      ? (
          db
            .prepare(
              "SELECT count(*) AS n FROM main.blocks WHERE block_merkle_root IN (SELECT block_merkle_root FROM seed.blocks)",
            )
            .get() as { n: number }
        ).n
      : 0;
    return {
      seedBlocks,
      blocks: rows<{ block_merkle_root: string }>("blocks", ["block_merkle_root"]).map(
        (r) => r.block_merkle_root,
      ),
      implementations: rows<{ spec_hash: string; graph_root: string }>("duc_implementations", [
        "spec_hash",
        "graph_root",
      ]).map((r) => ({ specHash: r.spec_hash, graphRoot: r.graph_root })),
      modules: rows<{ module_root: string }>("duc_modules", ["module_root"]).map(
        (r) => r.module_root,
      ),
      rootNames: rows<{ pkg: string; id: string }>("root_names", ["pkg", "id"]),
    };
  } finally {
    db.close();
  }
}

const blockCount = (registryPath: string): number => {
  const db = new Database(registryPath, { readonly: true, fileMustExist: true });
  try {
    return hasTable(db, "main", "blocks")
      ? (db.prepare("SELECT count(*) AS n FROM blocks").get() as { n: number }).n
      : 0;
  } finally {
    db.close();
  }
};

/** A free path for the old registry beside the new one: `<file>.<version>`, then `.2`, `.3`. */
const asidePath = (registryPath: string, version: string): string => {
  const base = `${registryPath}.${version}`;
  let path = base;
  for (let i = 2; existsSync(path); i++) path = `${base}.${i}`;
  return path;
};

export interface UpgradeOptions {
  /** The provider the registry was stored with; asked for only when rows of the user's are copied. */
  readonly embeddings: () => Promise<EmbeddingProvider>;
  /** Whether the seed may be downloaded when it is not cached (false when nothing may be fetched). */
  readonly mayFetch: boolean;
  readonly seeds?: readonly PreviousSeed[];
  readonly cacheDir?: string;
  readonly download?: (asset: SeedAsset) => Promise<string>;
}

/**
 * Moves an earlier version's seed out of the registry at `registryPath`, keeping every row of the
 * user's. Returns what it did, as lines for `init` to print; none when the registry is not one an
 * earlier version seeded.
 */
export async function upgradeFromPreviousSeed(
  registryPath: string,
  opts: UpgradeOptions,
): Promise<string[]> {
  if (!existsSync(registryPath)) return [];
  const rel = (p: string) => `.yakcc/${basename(p)}`;
  for (const prev of opts.seeds ?? PREVIOUS_SEEDS) {
    let seedPath = cachedSeedAsset(prev.asset, opts.cacheDir);
    if (seedPath === null) {
      // Not cached: fetched only for a registry the size of that seed.
      if (blockCount(registryPath) < prev.blocks) continue;
      if (!opts.mayFetch)
        return [
          `This registry looks seeded by ${prev.version}, whose seed is not on this machine to compare with, and nothing may be fetched: it is kept as it is.`,
        ];
      try {
        seedPath = await (opts.download ?? ((a: SeedAsset) => downloadSeedAsset(a, opts.cacheDir)))(
          prev.asset,
        );
      } catch (err) {
        return [
          `This registry looks seeded by ${prev.version}; its seed could not be fetched to compare with (${String(err).slice(0, 200)}): it is kept as it is.`,
        ];
      }
    }
    const cmp = compareWithSeed(registryPath, seedPath);
    if (cmp.seedBlocks === 0) continue;
    const own =
      cmp.blocks.length + cmp.implementations.length + cmp.modules.length + cmp.rootNames.length;
    const aside = asidePath(registryPath, prev.version);
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(`${registryPath}${suffix}`))
        renameSync(`${registryPath}${suffix}`, `${aside}${suffix}`);
    // The old catalog's index would be read for the new registry's searches.
    rmSync(join(dirname(registryPath), "module-index.cache.json"), { force: true });
    if (own === 0)
      return [
        `The registry was ${prev.version}'s seed and nothing else (${cmp.seedBlocks} atoms): moved aside to ${rel(aside)}, and the starter pack is seeded in its place.`,
      ];
    // The user's rows, into a new registry; the old one is read from a copy and kept as it was.
    const embeddings = await opts.embeddings();
    const from = await openRegistrySnapshot(aside, { embeddings });
    const to = await openRegistry(registryPath, { embeddings });
    try {
      for (const root of cmp.blocks) {
        const row = await from.getBlock(root as Parameters<typeof from.getBlock>[0]);
        if (row !== null) await to.storeBlock(row);
      }
      for (const { specHash, graphRoot } of cmp.implementations) {
        const row = await from.getDucImplementation(specHash, graphRoot);
        if (row !== null) await to.storeDucImplementation(row);
      }
      for (const root of cmp.modules) {
        const row = await from.getDucModule(root);
        if (row !== null) await to.storeDucModule(row);
      }
      for (const pkg of new Set(cmp.rootNames.map((r) => r.pkg))) {
        const ids = new Set(cmp.rootNames.filter((r) => r.pkg === pkg).map((r) => r.id));
        const mine = (await from.listRootNames(pkg)).filter((r) => ids.has(r.id));
        const present = (await to.listRootNames(pkg)).filter((r) => !ids.has(r.id));
        await to.replaceRootNames(pkg, [...present, ...mine]);
      }
    } finally {
      await from.close();
      await to.close();
    }
    return [
      `The registry held ${prev.version}'s seed (${cmp.seedBlocks} atoms) and atoms of your own: kept ${cmp.blocks.length} atoms, ${cmp.implementations.length} graphs, ${cmp.modules.length} module records and ${cmp.rootNames.length} catalog names of yours in a new registry, which the starter pack is seeded beside; the old seed is not in it. The old registry, as it was, is at ${rel(aside)}.`,
    ];
  }
  return [];
}
