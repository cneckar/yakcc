// SPDX-License-Identifier: Apache-2.0
// init over a registry an earlier version seeded (steward 12-23 17:45, ruling 2): the seed is told
// from the user's atoms by comparing with the seed file, row by row.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalize,
  blockMerkleRoot as computeBlockMerkleRoot,
  createOfflineEmbeddingProvider,
  canonicalAstHash as deriveCanonicalAstHash,
  specHash as deriveSpecHash,
} from "@yakcc/contracts";
import { type BlockTripletRow, type CanonicalAstHash, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type PreviousSeed, compareWithSeed, upgradeFromPreviousSeed } from "./old-seed.js";

const embeddings = createOfflineEmbeddingProvider();
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-old-seed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function row(name: string): BlockTripletRow {
  const spec = {
    name,
    behavior: `Behavior for ${name}`,
    inputs: [{ name: "x", type: "string" }],
    outputs: [{ name: "y", type: "string" }],
    preconditions: [] as string[],
    postconditions: [] as string[],
    invariants: [] as string[],
    effects: [] as string[],
    level: "L0" as const,
  };
  const implSource = `export function ${name}(x: string): string { return x; }`;
  const manifest = { artifacts: [{ kind: "property_tests" as const, path: "props.ts" }] };
  const artifacts = new Map<string, Uint8Array>([["props.ts", new TextEncoder().encode("// t")]]);
  return {
    blockMerkleRoot: computeBlockMerkleRoot({ spec, implSource, manifest, artifacts }),
    specHash: deriveSpecHash(spec),
    specCanonicalBytes: canonicalize(spec as unknown as Parameters<typeof canonicalize>[0]),
    implSource,
    proofManifestJson: JSON.stringify(manifest),
    level: "L0",
    createdAt: Date.now(),
    canonicalAstHash: deriveCanonicalAstHash(implSource) as CanonicalAstHash,
    artifacts,
  };
}

const store = async (path: string, rows: BlockTripletRow[]) => {
  const r = await openRegistry(path, { embeddings });
  for (const x of rows) await r.storeBlock(x);
  await r.close();
};
const roots = async (path: string) => {
  const r = await openRegistry(path, { embeddings });
  const { blocks } = await r.listCatalogPage(null, 100);
  await r.close();
  return [...blocks].sort();
};
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

/** A seed of two atoms, cached as a published version's would be; a project seeded with it. */
async function setup(own: BlockTripletRow[]) {
  const cache = join(dir, "cache");
  mkdirSync(cache);
  const seedFile = join(dir, "seed.sqlite");
  await store(seedFile, [row("seedA"), row("seedB")]);
  const seedSha = sha(seedFile);
  copyFileSync(seedFile, join(cache, `${seedSha}.sqlite`));
  const seeds: PreviousSeed[] = [
    {
      version: "0.0.1-test",
      asset: {
        tag: "t",
        url: "http://127.0.0.1:9/none",
        compressedSha256: "x",
        sqliteSha256: seedSha,
      },
      blocks: 2,
    },
  ];
  mkdirSync(join(dir, ".yakcc"));
  const registry = join(dir, ".yakcc", "registry.sqlite");
  copyFileSync(seedFile, registry);
  if (own.length > 0) await store(registry, own);
  return { cache, seeds, registry, seedFile };
}

describe("upgradeFromPreviousSeed", () => {
  it("a registry that is the seed and nothing else is moved aside", async () => {
    const { cache, seeds, registry } = await setup([]);
    const before = sha(registry);
    const lines = await upgradeFromPreviousSeed(registry, {
      embeddings: async () => embeddings,
      mayFetch: false,
      seeds,
      cacheDir: cache,
    });
    expect(lines.join("\n")).toContain("0.0.1-test's seed and nothing else (2 atoms)");
    expect(existsSync(registry)).toBe(false);
    expect(sha(`${registry}.0.0.1-test`)).toBe(before);
  });

  it("keeps every row of the user's in a new registry, without the seed's, and the old one as it was", async () => {
    const mine = row("mineC");
    const { cache, seeds, registry } = await setup([mine]);
    expect(
      compareWithSeed(registry, join(cache, `${seeds[0]?.asset.sqliteSha256}.sqlite`)),
    ).toMatchObject({
      seedBlocks: 2,
      blocks: [mine.blockMerkleRoot],
    });
    const before = sha(registry);
    const lines = await upgradeFromPreviousSeed(registry, {
      embeddings: async () => embeddings,
      mayFetch: false,
      seeds,
      cacheDir: cache,
    });
    expect(lines.join("\n")).toContain("kept 1 atoms");
    expect(await roots(registry)).toEqual([mine.blockMerkleRoot]);
    expect(sha(`${registry}.0.0.1-test`)).toBe(before);
  });

  it("leaves a registry alone when it holds none of the seed, or the seed is not here to compare", async () => {
    const { cache, seeds, registry } = await setup([]);
    rmSync(registry);
    await store(registry, [row("otherD")]);
    const opts = { embeddings: async () => embeddings, mayFetch: false, seeds, cacheDir: cache };
    expect(await upgradeFromPreviousSeed(registry, opts)).toEqual([]);
    // Not cached and smaller than the seed: not that seed's, nothing fetched.
    rmSync(join(cache, `${seeds[0]?.asset.sqliteSha256}.sqlite`));
    expect(await upgradeFromPreviousSeed(registry, opts)).toEqual([]);
    // Not cached, the seed's size, and nothing may be fetched: kept, and said.
    await store(registry, [row("otherE")]);
    expect((await upgradeFromPreviousSeed(registry, opts)).join("\n")).toContain(
      "nothing may be fetched: it is kept as it is",
    );
    expect(existsSync(registry)).toBe(true);
  });
});
