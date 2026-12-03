#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Fetch the local embedding model (Xenova/bge-small-en-v1.5) into @xenova/transformers' own cache,
 * where offline code and tests load it with remote models disabled. A fresh CI runner has no
 * model; a test that embeds offline (resolve.retrieval-quality.test.ts) fails loudly without it,
 * by design. Idempotent: a cached model is not fetched again.
 *
 *   node scripts/warm-embedding-model.mjs
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(join(process.cwd(), "packages", "contracts", "package.json"));
const entry = require.resolve("@xenova/transformers");
const { env, pipeline } = await import(pathToFileURL(entry).href);
env.allowRemoteModels = true;
const extractor = await pipeline("feature-extraction", "Xenova/bge-small-en-v1.5");
const out = await extractor("warm", { pooling: "mean", normalize: true });
process.stdout.write(
  `[warm-embedding-model] Xenova/bge-small-en-v1.5 ready (dim ${out.data.length}) in ${env.cacheDir ?? dirname(entry)}\n`,
);
