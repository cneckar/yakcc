#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Fetch the local embedding model (Xenova/bge-small-en-v1.5) into the cache offline code and tests
 * load it from with remote models disabled: `YAKCC_MODEL_CACHE` when it is set (CI keeps that
 * directory between runs; .github/actions/embedding-model), otherwise the user's `~/.yakcc/models`,
 * where @yakcc/contracts looks when none is named (#1667, 12-24). A fresh CI runner has no model; a test that embeds offline
 * (resolve.retrieval-quality.test.ts) fails loudly without it, by design. Idempotent: a cached
 * model is not fetched again.
 *
 * A failed download is tried again, up to `--tries` times (default 1) with 30 s between, and the
 * model file is checked against MODEL_SHA256 afterwards, so a cache never holds another file.
 *
 *   node scripts/warm-embedding-model.mjs [--tries N]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const MODEL = "Xenova/bge-small-en-v1.5";
// The sha256 of onnx/model_quantized.onnx. The cache key in .github/actions/embedding-model
// carries its first 16 characters; change both together.
const MODEL_SHA256 = "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4";

const at = process.argv.indexOf("--tries");
const tries = at === -1 ? 1 : Number(process.argv[at + 1]);
if (!Number.isInteger(tries) || tries < 1) {
  process.stderr.write("[warm-embedding-model] --tries takes a whole number of 1 or more\n");
  process.exit(2);
}

const require = createRequire(join(process.cwd(), "packages", "contracts", "package.json"));
const entry = require.resolve("@xenova/transformers");
const { env, pipeline } = await import(pathToFileURL(entry).href);
env.allowRemoteModels = true;
const cacheDir = process.env.YAKCC_MODEL_CACHE;
env.cacheDir =
  cacheDir !== undefined && cacheDir !== "" ? cacheDir : join(homedir(), ".yakcc", "models");

let extractor;
for (let i = 1; extractor === undefined; i++) {
  try {
    extractor = await pipeline("feature-extraction", MODEL);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (i >= tries) {
      process.stderr.write(
        `[warm-embedding-model] ${MODEL} not fetched in ${tries} tries: ${why}\n`,
      );
      process.exit(1);
    }
    process.stderr.write(
      `[warm-embedding-model] try ${i} of ${tries} failed (${why}); again in 30 s\n`,
    );
    await new Promise((r) => setTimeout(r, 30_000));
  }
}
const out = await extractor("warm", { pooling: "mean", normalize: true });

const where = env.cacheDir ?? join(dirname(entry), ".cache");
const file = join(where, ...MODEL.split("/"), "onnx", "model_quantized.onnx");
const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
if (sha !== MODEL_SHA256) {
  process.stderr.write(
    `[warm-embedding-model] ${file} has sha256 ${sha}, not ${MODEL_SHA256}: refusing to cache it\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `[warm-embedding-model] ${MODEL} ready (dim ${out.data.length}) in ${where}\n`,
);
