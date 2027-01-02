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
import {
  PROMPT_CARD_FLOOR,
  PROMPT_CARD_FLOOR_MODEL,
  buildPromptIndex,
  cosine,
  readCachedIndex,
  searchForPrompt,
  withOtherBuilds,
} from "./prompt-search.js";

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

describe("the card floor (#2957 gap 5, DEC-MCP-PROMPT-CARD-FLOOR-001)", () => {
  it("shows no card under the floor on the floor's own model, and every card on another", async () => {
    const registryPath = join(dir, "floor.sqlite");
    const reg = await openRegistry(registryPath, { embeddings: createOfflineEmbeddingProvider() });
    await reg.replaceRootNames("uuid@1.0.0", [
      row("uuid@1.0.0", "md5", "uuid › md5(bytes)\nComputes the MD5 hash digest of bytes."),
      row("uuid@1.0.0", "v35", "uuid › v35(version, hash, value, namespace)"),
    ]);
    await reg.close();
    // The toy vocabulary as the floor's model: "md5 digest" is near md5 (cosine 0.82), far from
    // v35 (0.41); "sort the dates" shares no word with either.
    const floorEmbed = async (t: string) => ({
      ...(await embed(t)),
      model: PROMPT_CARD_FLOOR_MODEL,
    });
    const opts = { registryPath, cacheFile: join(dir, "floor.cache.json"), embed: floorEmbed };
    await buildPromptIndex(opts);
    const near = await searchForPrompt("md5 digest of a string", 3, opts);
    expect(near?.map((h) => h.id)).toEqual(["uuid@1.0.0/md5.js#md5"]);
    expect(await searchForPrompt("sort the dates of a string", 3, opts)).toEqual([]);
    // Another model has no measured floor: its cards are shown as before.
    const other = { registryPath, cacheFile: join(dir, "toy.cache.json"), embed };
    await buildPromptIndex(other);
    expect((await searchForPrompt("md5 digest of a string", 3, other))?.length).toBe(2);
  });

  it("measures cosine, not a dot product", () => {
    const a = Float32Array.from([3, 0]);
    expect(cosine(a, Float32Array.from([1, 0]))).toBeCloseTo(1);
    expect(cosine(a, Float32Array.from([1, 1]))).toBeCloseTo(Math.SQRT1_2);
    expect(cosine(a, Float32Array.from([0, 0]))).toBe(0);
    expect(PROMPT_CARD_FLOOR).toBe(0.62);
  });
});

describe("buildPromptIndex (#2346)", () => {
  it("reports each embedded root, and loads no model for a registry with no catalog", async () => {
    const registryPath = join(dir, "p.sqlite");
    const cacheFile = join(dir, "p-index.cache.json");
    const reg = await openRegistry(registryPath, { embeddings: createOfflineEmbeddingProvider() });
    await reg.close();
    let calls = 0;
    const counting = async (t: string) => {
      calls++;
      return embed(t);
    };
    expect(await buildPromptIndex({ registryPath, cacheFile, embed: counting })).toBe(0);
    expect(calls).toBe(0);

    const again = await openRegistry(registryPath, {
      embeddings: createOfflineEmbeddingProvider(),
    });
    await again.replaceRootNames("semver@1.0.0", [
      row("semver@1.0.0", "satisfies", "semver › satisfies(version, range)"),
      row("semver@1.0.0", "sort", "semver › sort(list)"),
      row("semver@1.0.0", "valid", "semver › valid(version)"),
    ]);
    await again.close();
    const seen: [number, number][] = [];
    const n = await buildPromptIndex({
      registryPath,
      cacheFile,
      embed,
      onProgress: (done, total) => seen.push([done, total]),
    });
    expect(n).toBe(3);
    expect(seen).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});

describe("withOtherBuilds (#1806)", () => {
  it("names the other builds of a candidate and what each says of host APIs", () => {
    const card = withOtherBuilds("uuid › md5(bytes)\nuses node:buffer, node:crypto", [
      { id: "uuid/dist/cjs-browser/md5.js#md5", host: "no host APIs" },
      { id: "uuid/dist/esm/md5.js#md5", host: "uses node:buffer, node:crypto" },
    ]);
    expect(card.split("\n").at(-1)).toBe(
      "other builds of it: uuid/dist/cjs-browser/md5.js#md5 (no host APIs); uuid/dist/esm/md5.js#md5 (uses node:buffer, node:crypto)",
    );
  });

  it("leaves a card with no other builds as it is, and shortens a long list", () => {
    expect(withOtherBuilds("card", [])).toBe("card");
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, host: null }));
    expect(withOtherBuilds("card", many)).toBe("card\nother builds of it: b0; b1; b2, and 2 more");
  });
});
