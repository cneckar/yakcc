/**
 * The prompt hook's search (#1705): no cache → null; built cache → the find tool's candidates;
 * a changed catalog invalidates the cache.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfflineEmbeddingProvider } from "@yakcc/contracts";
import { type RootNameRow, openRegistry } from "@yakcc/registry";
import { afterAll, describe, expect, it } from "vitest";
import { buildPromptIndex, readCachedIndex, searchForPrompt } from "./prompt-search.js";

const dir = mkdtempSync(join(tmpdir(), "yakcc-prompt-search-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A toy embedding: one dimension per word of a small vocabulary. */
const VOCAB = ["md5", "digest", "hash", "semver", "range", "version", "sort", "date"];
const embed = async (t: string) => {
  const w = t.toLowerCase();
  const v = Float32Array.from(VOCAB.map((x) => (w.includes(x) ? 1 : 0)));
  return { vector: v, model: "toy" };
};

const row = (pkg: string, name: string, rendered: string): RootNameRow => ({
  pkg,
  id: `${name}.js#${name}`,
  name,
  file: `${name}.js`,
  exported: true,
  graphRoot: null,
  closureSize: 1,
  closureChars: 40,
  version: 1,
  record: "{}",
  rendered,
  source: `function ${name}(x) { return x; }`,
});

describe("searchForPrompt (#1705)", () => {
  it("needs a built cache, then returns the find tool's candidates, and rebuilds on change", async () => {
    const registryPath = join(dir, "r.sqlite");
    const cacheFile = join(dir, "module-index.cache.json");
    const reg = await openRegistry(registryPath, { embeddings: createOfflineEmbeddingProvider() });
    await reg.replaceRootNames("uuid@1.0.0", [
      row("uuid@1.0.0", "md5", "uuid › md5(bytes)\nComputes the MD5 hash digest of bytes."),
      row("uuid@1.0.0", "v35", "uuid › v35(version, hash, value, namespace)"),
    ]);
    await reg.close();
    const opts = { registryPath, cacheFile, embed };

    expect(await searchForPrompt("md5 hex digest of a string", 3, opts)).toBeNull();
    expect(await buildPromptIndex(opts)).toBe(2);
    const hits = await searchForPrompt("md5 hex digest of a string", 3, opts);
    expect(hits?.[0]).toEqual({
      id: "uuid@1.0.0/md5.js#md5",
      module: expect.stringContaining("MD5 hash digest"),
    });

    // A changed catalog: the cache no longer matches.
    const again = await openRegistry(registryPath, {
      embeddings: createOfflineEmbeddingProvider(),
    });
    await again.replaceRootNames("uuid@1.0.0", [
      row("uuid@1.0.0", "md5", "uuid › md5(bytes)\nMD5 of bytes, as a byte array."),
    ]);
    await again.close();
    expect(await searchForPrompt("md5 hex digest", 3, opts)).toBeNull();
    expect(readCachedIndex(cacheFile, "not-the-key")).toBeNull();
  });
});
