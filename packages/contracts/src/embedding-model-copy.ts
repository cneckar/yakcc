// SPDX-License-Identifier: Apache-2.0
/**
 * yakcc's own copy of the local embedding model, on its release (#1667, steward 12-23 12:45): a
 * user's first search must not depend on huggingface.co answering at that moment. When the model's
 * download from there fails, the loader fetches these files from the release into transformers.js'
 * cache, each checked against its sha256, and loads the model from the cache.
 *
 * The release is made by .github/workflows/embedding-model.yml from the same files at the same
 * revision; .github/embedding-model/SHA256SUMS lists the hashes below, and
 * scripts/embedding-model.test.mjs keeps the two equal. The licence is the model's, MIT
 * (NOTICE.txt on the release).
 */

/** The model the copy is of. */
export const MODEL_COPY_ID = "Xenova/bge-small-en-v1.5";

/** The release the copy is attached to (immutable: a new model is a new tag). */
export const MODEL_COPY_BASE =
  "https://github.com/cneckar/yakcc/releases/download/embedding-model-bge-small-en-v1.5-6c9c6101a956d62d";

/** Each file: its name on the release, its path in transformers.js' cache, its sha256. */
export const MODEL_COPY_FILES: readonly {
  readonly asset: string;
  readonly path: string;
  readonly sha256: string;
}[] = [
  {
    asset: "config.json",
    path: "config.json",
    sha256: "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350",
  },
  {
    asset: "tokenizer.json",
    path: "tokenizer.json",
    sha256: "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  },
  {
    asset: "tokenizer_config.json",
    path: "tokenizer_config.json",
    sha256: "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  },
  {
    asset: "model_quantized.onnx",
    path: "onnx/model_quantized.onnx",
    sha256: "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
  },
];

/**
 * Fetch the copy into `cacheDir` (transformers.js' `env.cacheDir`), where the model then loads
 * without a download. A file already there with the right hash is kept; each file is written under
 * a temporary name and renamed into place only once its hash is right, so the cache never holds a
 * wrong or partial file. Throws, with the file and the reason, on any failure.
 */
export async function fetchModelCopy(
  cacheDir: string,
  fetchImpl: typeof fetch = fetch,
  base: string = MODEL_COPY_BASE,
  files: typeof MODEL_COPY_FILES = MODEL_COPY_FILES,
): Promise<void> {
  const { createHash } = await import("node:crypto");
  const { mkdir, readFile, rename, writeFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
  for (const f of files) {
    const to = join(cacheDir, ...MODEL_COPY_ID.split("/"), ...f.path.split("/"));
    const have = await readFile(to).catch(() => null);
    if (have !== null && sha(have) === f.sha256) continue;
    const url = `${base}/${f.asset}`;
    const res = await fetchImpl(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const body = new Uint8Array(await res.arrayBuffer());
    const got = sha(body);
    if (got !== f.sha256) throw new Error(`${url}: sha256 ${got}, not ${f.sha256}`);
    await mkdir(dirname(to), { recursive: true });
    const tmp = `${to}.${process.pid}.part`;
    await writeFile(tmp, body);
    await rename(tmp, to);
  }
}
