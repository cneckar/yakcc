// SPDX-License-Identifier: Apache-2.0
// The pinned seed asset (DEC-BOOTSTRAP-SEED-ASSET-001, #1656): a seed file raw or Brotli-compressed,
// a download verified by both sha256s, and a seed that copies the corpus graphs, links and module
// records as well as its blocks.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { brotliCompressSync } from "node:zlib";
import { blockMerkleRoot, createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { type Registry, openRegistry } from "@yakcc/registry";
import { seedRegistry } from "@yakcc/seeds";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedYakccCorpus } from "./commands/seed-yakcc.js";
import { CollectingLogger } from "./index.js";
import { type SeedAsset, downloadSeedAsset, materializeSeedFile } from "./seed-asset.js";

const embeddings = createOfflineEmbeddingProvider();
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

let dir: string;
let corpus: string; // a registry with the 20 seed blocks, one graph implementation and a module
let corpusBr: string;
let blockCount: number;
let graphKeyedRoot: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "yakcc-seed-asset-"));
  corpus = join(dir, "corpus.sqlite");
  const reg = await openRegistry(corpus, { embeddings });
  blockCount = (await seedRegistry(reg)).stored;
  await reg.storeDucImplementation({
    specHash: "spec-a",
    specCanonicalBytes: new TextEncoder().encode('{"name":"a"}'),
    graphIdentity: "graph-1",
    graphRoot: "root-1",
    formatVersion: 3,
    lifterVersion: 1,
    structure: new Uint8Array([1, 2, 3]),
    links: [{ reason: "free-identifier", symbol: "helper", spec: "spec-h" }],
    signature: "ops + +",
  });
  await reg.storeDucModule({ moduleRoot: "module-1", record: '{"id":"index.js"}' });
  // A block keyed on its graph root (#1656): the seed copies it under the same root.
  const text = await reg.getBlock((await reg.exportManifest())[0]?.blockMerkleRoot as never);
  if (text === null) throw new Error("fixture: no seed block");
  graphKeyedRoot = blockMerkleRoot({
    spec: JSON.parse(new TextDecoder().decode(text.specCanonicalBytes)),
    implSource: "export const lowered = 1;",
    manifest: JSON.parse(text.proofManifestJson),
    artifacts: text.artifacts as Map<string, Uint8Array>,
    graphRoot: "ab".repeat(32),
  });
  await reg.storeBlock({
    ...text,
    blockMerkleRoot: graphKeyedRoot as never,
    implSource: "export const lowered = 1;",
    graphRoot: "ab".repeat(32),
  });
  blockCount++;
  await reg.close();
  corpusBr = join(dir, "corpus.sqlite.br");
  writeFileSync(corpusBr, brotliCompressSync(readFileSync(corpus)));
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function freshTarget(): Promise<{ reg: Registry; path: string }> {
  const path = join(mkdtempSync(join(dir, "target-")), "registry.sqlite");
  return { reg: await openRegistry(path, { embeddings }), path };
}

describe("seed file", () => {
  it("a raw registry is used in place; a Brotli one is decompressed into the cache", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    expect(await materializeSeedFile(corpus, cache)).toBe(corpus);
    const out = await materializeSeedFile(corpusBr, cache);
    expect(out.startsWith(cache)).toBe(true);
    expect(sha256(readFileSync(out))).toBe(sha256(readFileSync(corpus)));
  });

  it("seeds blocks, graph implementations with their links and signature, and module records", async () => {
    const { reg } = await freshTarget();
    const logger = new CollectingLogger();
    const result = await seedYakccCorpus(
      reg,
      { embeddings, seedFile: corpusBr, cacheDir: mkdtempSync(join(dir, "cache-")) },
      logger,
    );
    expect(result).toEqual({ status: "seeded", count: blockCount });
    const impl = await reg.getDucImplementation("spec-a", "root-1");
    expect(impl?.links).toEqual([{ reason: "free-identifier", symbol: "helper", spec: "spec-h" }]);
    expect(impl?.signature).toBe("ops + +");
    expect(await reg.getDucContract("spec-a")).toEqual(new TextEncoder().encode('{"name":"a"}'));
    expect((await reg.getDucModule("module-1"))?.record).toBe('{"id":"index.js"}');
    expect((await reg.findDucGraphsBySignature("ops + +", 1))[0]?.graphIdentity).toBe("graph-1");
    expect((await reg.getBlock(graphKeyedRoot as never))?.graphRoot).toBe("ab".repeat(32));
    await reg.close();
  }, 120_000);

  it("a seed file that does not exist is an error, not an absent corpus", async () => {
    const { reg } = await freshTarget();
    await expect(
      seedYakccCorpus(
        reg,
        { embeddings, seedFile: join(dir, "missing.br") },
        new CollectingLogger(),
      ),
    ).rejects.toThrow(/does not exist/);
    await reg.close();
  });
});

describe("pinned asset", () => {
  const bytes = (): Uint8Array => readFileSync(corpusBr);
  const assetFor = (over: Partial<SeedAsset> = {}): SeedAsset => ({
    tag: "bootstrap-registry-test",
    url: "https://example.invalid/yakcc.registry.sqlite.br",
    compressedSha256: sha256(bytes()),
    sqliteSha256: sha256(readFileSync(corpus)),
    ...over,
  });
  const serve = (body: Uint8Array, status = 200): typeof fetch =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;

  it("downloads, verifies both hashes, and is cached by the registry's hash", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const asset = assetFor();
    const out = await downloadSeedAsset(asset, cache, serve(bytes()));
    expect(out).toBe(join(cache, `${asset.sqliteSha256}.sqlite`));
    expect(sha256(readFileSync(out))).toBe(asset.sqliteSha256);
  });

  it("a download that does not match its pinned hash is discarded", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    await expect(
      downloadSeedAsset(assetFor({ compressedSha256: "0".repeat(64) }), cache, serve(bytes())),
    ).rejects.toThrow(/does not match its pinned sha256/);
    expect(readdirSync(cache)).toEqual([]);
  });

  it("init seeds from the download, then from the cache without fetching", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const asset = assetFor();
    let fetches = 0;
    const fetchImpl = (async () => {
      fetches++;
      return new Response(bytes());
    }) as unknown as typeof fetch;
    for (let i = 0; i < 2; i++) {
      const { reg } = await freshTarget();
      const opts = {
        embeddings,
        asset,
        cacheDir: cache,
        fetchImpl,
        searchCheckout: false,
        offline: false, // (independent of YAKCC_AIRGAP in the environment)
      };
      expect((await seedYakccCorpus(reg, opts, new CollectingLogger())).status).toBe("seeded");
      await reg.close();
    }
    expect(fetches).toBe(1);
  }, 120_000);

  it("offline with nothing cached, the corpus is absent and the reason says how to pass the file", async () => {
    const { reg } = await freshTarget();
    const result = await seedYakccCorpus(
      reg,
      {
        embeddings,
        asset: assetFor(),
        cacheDir: mkdtempSync(join(dir, "cache-")),
        offline: true,
        searchCheckout: false,
        fetchImpl: (() => {
          throw new Error("must not fetch");
        }) as unknown as typeof fetch,
      },
      new CollectingLogger(),
    );
    expect(result.status).toBe("absent");
    if (result.status === "absent") expect(result.reason).toMatch(/--seed-file/);
    await reg.close();
  });

  // A host that stops answering is given up, not waited on (#1667, 12-23): before the response,
  // and in the middle of the body.
  const neverAnswers = (): typeof fetch =>
    ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
  const stopsAfterOneChunk = (): typeof fetch =>
    (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes().subarray(0, 64));
          },
        }),
      )) as unknown as typeof fetch;

  it("a host that never answers is given up after the stall bound, with the reason", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const t0 = Date.now();
    await expect(downloadSeedAsset(assetFor(), cache, neverAnswers(), 200)).rejects.toThrow(
      /no data from https:\/\/example\.invalid\/yakcc\.registry\.sqlite\.br for 0 s; gave up/,
    );
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  });

  it("a body that stops arriving is given up after the stall bound, and leaves nothing", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const t0 = Date.now();
    await expect(downloadSeedAsset(assetFor(), cache, stopsAfterOneChunk(), 200)).rejects.toThrow(
      /gave up/,
    );
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  });

  it("an HTTP error fails loud and leaves nothing in the cache", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    await expect(
      downloadSeedAsset(assetFor(), cache, serve(new Uint8Array(), 404)),
    ).rejects.toThrow(/HTTP 404/);
    expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  });

  /** A host answering each request with the next status in turn, the last one again after. */
  const answers = (statuses: number[]): { fetchImpl: typeof fetch; calls: () => number } => {
    let n = 0;
    const fetchImpl = (async () => {
      const status = statuses[Math.min(n, statuses.length - 1)] as number;
      n++;
      return status === 200
        ? new Response(bytes(), { status })
        : new Response("rate limited", { status });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls: () => n };
  };

  it("a 403 and then a 200 is downloaded on the second attempt", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const asset = assetFor();
    const host = answers([403, 200]);
    const out = await downloadSeedAsset(asset, cache, host.fetchImpl, 5_000, [1, 1]);
    expect(host.calls()).toBe(2);
    expect(sha256(readFileSync(out))).toBe(asset.sqliteSha256);
  });

  it("429 and 5xx are tried again too; the third attempt is the last", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const host = answers([429, 503, 200]);
    await downloadSeedAsset(assetFor(), cache, host.fetchImpl, 5_000, [1, 1]);
    expect(host.calls()).toBe(3);
  });

  it("three 403s fail loud, naming each attempt's status, and leave nothing", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const host = answers([403]);
    await expect(
      downloadSeedAsset(assetFor(), cache, host.fetchImpl, 5_000, [1, 1]),
    ).rejects.toThrow(
      "GET https://example.invalid/yakcc.registry.sqlite.br: 3 attempts, HTTP 403, HTTP 403, HTTP 403",
    );
    expect(host.calls()).toBe(3);
    expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  });

  it("a 404 is final at once", async () => {
    const cache = mkdtempSync(join(dir, "cache-"));
    const host = answers([404, 200]);
    await expect(
      downloadSeedAsset(assetFor(), cache, host.fetchImpl, 5_000, [1, 1]),
    ).rejects.toThrow(/: HTTP 404$/);
    expect(host.calls()).toBe(1);
  });
});

/** A registry's blocks, their distinct specs, and its graphs with a signature row (and so a vector). */
function counts(path: string): { blocks: number; specs: number; signatures: number } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const n = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
    return {
      blocks: n("SELECT count(*) AS n FROM blocks"),
      specs: n("SELECT count(DISTINCT spec_hash) AS n FROM blocks"),
      signatures: n(
        "SELECT count(*) AS n FROM duc_signatures WHERE graph_identity IN (SELECT graph_identity FROM duc_implementations)",
      ),
    };
  } finally {
    db.close();
  }
}

describe("the seed reuses the corpus's vectors for the same model (DEC-SEED-REUSE-VECTORS-001)", () => {
  it("embeds no block text or signature again; a different model embeds them all", async () => {
    const { cachingProvider } = await import("./seed-vectors.js");
    let calls = 0;
    const counting = {
      dimension: embeddings.dimension,
      modelId: embeddings.modelId,
      embed: async (t: string) => {
        calls++;
        return embeddings.embed(t);
      },
    };
    const provider = cachingProvider(counting);
    const path = join(mkdtempSync(join(dir, "reuse-")), "registry.sqlite");
    const reg = await openRegistry(path, { embeddings: provider });
    const r = await seedYakccCorpus(
      reg,
      {
        embeddings,
        seedFile: corpus,
        vectorCache: { cache: provider.cache, modelId: provider.modelId },
      },
      new CollectingLogger(),
    );
    expect(r.status).toBe("seeded");
    expect(calls).toBe(0);
    // One vector a spec and one a signature, each from the cache (since cneckar/yakcc#2677 a spec two
    // blocks share, as the graph-keyed fixture block does, is embedded once): exact, not "more than
    // the blocks", and every graph the corpus gives a signature has its row, which carries the
    // vector (the steward, #1667 12-26 19:10).
    const corpusCounts = counts(corpus);
    expect(corpusCounts.blocks).toBe(blockCount);
    expect(corpusCounts.specs).toBeLessThan(blockCount);
    expect(provider.hits()).toBe(corpusCounts.specs + corpusCounts.signatures);
    await reg.close();
    expect(counts(path)).toEqual(corpusCounts);

    let otherCalls = 0;
    const other = cachingProvider({
      dimension: embeddings.dimension,
      modelId: "another/model",
      embed: async (t: string) => {
        otherCalls++;
        return embeddings.embed(t);
      },
    });
    const path2 = join(mkdtempSync(join(dir, "reuse-")), "registry.sqlite");
    const reg2 = await openRegistry(path2, { embeddings: other });
    await seedYakccCorpus(
      reg2,
      { embeddings, seedFile: corpus, vectorCache: { cache: other.cache, modelId: other.modelId } },
      new CollectingLogger(),
    );
    expect(other.hits()).toBe(0);
    expect(otherCalls).toBe(corpusCounts.specs + corpusCounts.signatures);
    await reg2.close();
  }, 120_000);
});
