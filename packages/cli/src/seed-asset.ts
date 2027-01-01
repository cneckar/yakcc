// SPDX-License-Identifier: Apache-2.0
//
// seed-asset.ts — the pinned bootstrap registry that `yakcc init` / `yakcc seed --yakcc` seed from.
//
// @decision DEC-BOOTSTRAP-SEED-ASSET-001
// @title Seed from a pinned release asset, verified by sha256; offline installs pass the file
// @status accepted (#1656)
// @rationale
//   The bootstrap registry at the current schema (blocks with their DUC graphs, links and module
//   records) is about 156 MB, too large to commit; a committed extract with only what seeding
//   needs would still add 35–40 MB to git history every time it is regenerated. So it is not in
//   the repository or the npm package. It is published as a release asset under an immutable tag:
//   since 2026-12-22 the starter pack, by the starter-seed workflow (DEC-STARTER-SEED-001), before
//   that yakcc's own shaved source, by the nightly bootstrap-accumulate job. This file pins one by
//   tag, URL and the sha256 of both the compressed and the decompressed bytes. The seed resolves, in order:
//     1. a file the user passes (`--seed-file`, or YAKCC_SEED_FILE), raw or Brotli-compressed;
//     2. `bootstrap/yakcc.registry.sqlite` above the CLI, a checkout that ran `yakcc bootstrap`;
//     3. the pinned asset in the user cache, once downloaded and verified;
//     4. a download of the pinned asset, unless the install is airgapped (`--airgapped`,
//        YAKCC_AIRGAP=1), when the seed is absent and says how to pass the file.
//   A download that does not match either sha256 is discarded and the seed fails loud. The fetch
//   reads one public file and publishes nothing. The pinned tag is never pruned by the nightly job.
//   Updating the seed is one change here: a new tag and its hashes.

import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress } from "node:zlib";

/** The release asset a seed downloads. */
export interface SeedAsset {
  /** The immutable release tag that holds the asset. */
  readonly tag: string;
  /** The asset's download URL. */
  readonly url: string;
  /** sha256 (hex) of the Brotli-compressed asset. */
  readonly compressedSha256: string;
  /** sha256 (hex) of the decompressed registry. */
  readonly sqliteSha256: string;
  /**
   * sha256 (hex) of `bench/starter-pack/seeded.json`: `admitted.json` as it was at the commit the
   * pinned pack was built from, the roots the seed holds (#2348, the steward 12-25 17:40). The
   * gate's `seed-has-catalog` holds the seed to that list; the pin's pull request makes the file
   * equal `admitted.json`, and the nightly fails while they differ. Absent on older pins.
   */
  readonly seededSha256?: string;
  /**
   * `READABLE_VERSION` of the pinned seed's readable texts (`seed_readable_texts.readable_version`),
   * recorded beside the pin (the steward, #1667 12-26 12:30). The gate's `first-fetch-fast` holds
   * the seed's rows to it and is expected to pass exactly when it is the build's; the nightly's
   * `seeded-check.mjs --equal` fails while they differ. Absent on older pins.
   */
  readonly readableVersion?: string;
}

/** The pinned seed: the starter pack (DEC-BOOTSTRAP-SEED-ASSET-001, DEC-STARTER-SEED-001). */
export const SEED_ASSET: SeedAsset = {
  tag: "starter-pack-2026-12-31-c78ddb0ab248",
  url: "https://github.com/cneckar/yakcc/releases/download/starter-pack-2026-12-31-c78ddb0ab248/yakcc.registry.sqlite.br",
  compressedSha256: "5dbb9ab6944c57231a3ad1d7e498e7f563bf9b33a604bc141b6eaa39710249ef",
  sqliteSha256: "4f6190c96846a54b6ad06b2f6ec2c92026282523cd702043480e2cb64a3b0e09",
  seededSha256: "e66326fbb62feb0bbd4623114b4e48339780030c6fe50af7c3f46e20bc85873b",
  readableVersion: "d59310aaf2ac7a5776a6bfbefb5c298cfea77a0e6832737b6c724bb04c0bfc69",
};

/** The directory downloaded seeds are kept in: `$XDG_CACHE_HOME/yakcc/seed`, else `~/.cache/yakcc/seed`. */
export function seedCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const base =
    env.XDG_CACHE_HOME !== undefined && env.XDG_CACHE_HOME !== ""
      ? env.XDG_CACHE_HOME
      : join(homedir(), ".cache");
  return join(base, "yakcc", "seed");
}

/** sha256 (hex) of a file's bytes. */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** A pass-through stream that hashes what flows through it. */
function hashing(hash: ReturnType<typeof createHash>): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
}

/** Whether a file starts with the SQLite header (otherwise it is taken to be Brotli). */
async function isSqlite(path: string): Promise<boolean> {
  const header = Buffer.alloc(16);
  const { open } = await import("node:fs/promises");
  const fh = await open(path, "r");
  try {
    await fh.read(header, 0, 16, 0);
  } finally {
    await fh.close();
  }
  return header.toString("latin1") === "SQLite format 3\u0000";
}

/**
 * A user-supplied seed file as a registry path: a raw SQLite file is used as is; a Brotli-compressed
 * one is decompressed into the cache directory (keyed by its sha256) and that path is returned.
 */
export async function materializeSeedFile(
  path: string,
  cacheDir = seedCacheDir(),
): Promise<string> {
  if (await isSqlite(path)) return path;
  const digest = await sha256File(path);
  const out = join(cacheDir, `file-${digest}.sqlite`);
  if (existsSync(out)) return out;
  mkdirSync(cacheDir, { recursive: true });
  const tmp = `${out}.part-${process.pid}`;
  try {
    await pipeline(createReadStream(path), createBrotliDecompress(), createWriteStream(tmp));
    renameSync(tmp, out);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(
      `seed file ${path} is neither a SQLite registry nor Brotli-compressed: ${String(err)}`,
    );
  }
  return out;
}

/** The cached copy of an asset, when it was downloaded and verified before; else null. */
export function cachedSeedAsset(
  asset: SeedAsset = SEED_ASSET,
  cacheDir = seedCacheDir(),
): string | null {
  if (asset.sqliteSha256 === "") return null;
  const path = join(cacheDir, `${asset.sqliteSha256}.sqlite`);
  return existsSync(path) ? path : null;
}

/**
 * How long the download may go without a byte, from the request on, before it is given up
 * (#1667, 12-23): with none, a host that stopped answering held `init` until undici's own
 * timeouts (five minutes for the headers, five more for each stalled read). A slow link that keeps
 * sending is not cut off; only silence is.
 */
export const SEED_STALL_MS = 30_000;

/**
 * The waits between attempts at the download (#1667, the steward 12-30 15:26): GitHub's release
 * host answers a shared address or a proxy now and then with 403, 429 or a 5xx, and one such answer
 * left `init` with an empty registry. Three attempts, 1 s and then 4 s apart; another status (404)
 * is final at once.
 */
export const SEED_RETRY_DELAYS_MS: readonly number[] = [1_000, 4_000];

/** A status a later attempt may not get: rate limiting or refusal (403, 429) and server errors. */
export function seedStatusRetried(status: number): boolean {
  return status === 403 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Download an asset, decompress it and verify both sha256s, into the cache directory. Returns the
 * registry's path. A 403, 429 or 5xx is tried again after each of `retryDelaysMs`. Throws, leaving
 * nothing behind, when the download fails (naming each attempt's status), goes `stallMs` without a
 * byte, or a hash differs.
 */
export async function downloadSeedAsset(
  asset: SeedAsset = SEED_ASSET,
  cacheDir = seedCacheDir(),
  fetchImpl: typeof fetch = fetch,
  stallMs: number = SEED_STALL_MS,
  retryDelaysMs: readonly number[] = SEED_RETRY_DELAYS_MS,
): Promise<string> {
  if (asset.sqliteSha256 === "" || asset.compressedSha256 === "") {
    throw new Error("no seed asset is pinned in this build of yakcc");
  }
  const out = join(cacheDir, `${asset.sqliteSha256}.sqlite`);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.part-${process.pid}`;
  const compressed = createHash("sha256");
  const decompressed = createHash("sha256");
  // Armed at the request and again at each chunk; when it fires, the request (or the body being
  // read) is aborted with the reason.
  const stall = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        stall.abort(
          new Error(`no data from ${asset.url} for ${Math.round(stallMs / 1000)} s; gave up`),
        ),
      stallMs,
    );
  };
  try {
    const statuses: number[] = [];
    let res: Response;
    for (;;) {
      arm();
      res = await fetchImpl(asset.url, { signal: stall.signal });
      if (res.ok && res.body !== null) break;
      statuses.push(res.status);
      const wait = retryDelaysMs[statuses.length - 1];
      if (!seedStatusRetried(res.status) || wait === undefined) {
        const said =
          statuses.length === 1
            ? `HTTP ${res.status}`
            : `${statuses.length} attempts, HTTP ${statuses.join(", HTTP ")}`;
        throw new Error(`GET ${asset.url}: ${said}`);
      }
      // The refused answer's body is not read; the stall bound does not run while waiting.
      await res.body?.cancel().catch(() => {});
      clearTimeout(timer);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    arm();
    const alive = new Transform({
      transform(chunk: Buffer, _enc, done) {
        arm();
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
      alive,
      hashing(compressed),
      createBrotliDecompress(),
      hashing(decompressed),
      createWriteStream(tmp),
      { signal: stall.signal },
    );
    clearTimeout(timer);
    const gotCompressed = compressed.digest("hex");
    const gotSqlite = decompressed.digest("hex");
    if (gotCompressed !== asset.compressedSha256 || gotSqlite !== asset.sqliteSha256) {
      throw new Error(
        `the seed asset ${asset.url} does not match its pinned sha256 (compressed ${gotCompressed}, expected ${asset.compressedSha256}; registry ${gotSqlite}, expected ${asset.sqliteSha256})`,
      );
    }
    renameSync(tmp, out);
    return out;
  } catch (err) {
    rmSync(tmp, { force: true });
    // An abort surfaces as the stall's reason (fetch) or an AbortError wrapping it (pipeline).
    throw stall.signal.aborted && stall.signal.reason instanceof Error ? stall.signal.reason : err;
  } finally {
    clearTimeout(timer);
  }
}
