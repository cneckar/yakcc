// SPDX-License-Identifier: Apache-2.0
// yakcc's copy of the embedding model (#1667): fetched into the cache, each file checked by hash.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MODEL_COPY_FILES, MODEL_COPY_ID, fetchModelCopy } from "./embedding-model-copy.js";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const files = [
  { asset: "config.json", path: "config.json", sha256: sha("{}") },
  { asset: "model_quantized.onnx", path: "onnx/model_quantized.onnx", sha256: sha("weights") },
];
const served: Record<string, string> = { "config.json": "{}", "model_quantized.onnx": "weights" };

/** A fetch that serves `body` for each asset name, counting what it was asked for. */
function host(body: Record<string, string>) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => {
    const name = url.slice(url.lastIndexOf("/") + 1);
    asked.push(name);
    const b = body[name];
    return b === undefined ? new Response("no", { status: 404 }) : new Response(b);
  }) as unknown as typeof fetch;
  return { asked, fetchImpl };
}

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("fetchModelCopy (#1667)", () => {
  it("writes each file where transformers.js' cache keeps it", async () => {
    dir = mkdtempSync(join(tmpdir(), "yakcc-model-copy-"));
    const { asked, fetchImpl } = host(served);
    await fetchModelCopy(dir, fetchImpl, "https://example.test/rel", files);
    expect(asked).toEqual(["config.json", "model_quantized.onnx"]);
    const at = join(dir, ...MODEL_COPY_ID.split("/"));
    expect(readFileSync(join(at, "config.json"), "utf8")).toBe("{}");
    expect(readFileSync(join(at, "onnx", "model_quantized.onnx"), "utf8")).toBe("weights");
  });

  it("refuses a file whose hash is wrong, and leaves nothing at its path", async () => {
    dir = mkdtempSync(join(tmpdir(), "yakcc-model-copy-"));
    const { fetchImpl } = host({ ...served, "model_quantized.onnx": "tampered" });
    await expect(fetchModelCopy(dir, fetchImpl, "https://example.test/rel", files)).rejects.toThrow(
      /model_quantized\.onnx: sha256 [0-9a-f]{64}, not/,
    );
    expect(existsSync(join(dir, ...MODEL_COPY_ID.split("/"), "onnx", "model_quantized.onnx"))).toBe(
      false,
    );
  });

  it("keeps a file already cached with the right hash, and says which file a host lacks", async () => {
    dir = mkdtempSync(join(tmpdir(), "yakcc-model-copy-"));
    const at = join(dir, ...MODEL_COPY_ID.split("/"));
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "config.json"), "{}");
    const { asked, fetchImpl } = host({ "config.json": "{}" });
    await expect(fetchModelCopy(dir, fetchImpl, "https://example.test/rel", files)).rejects.toThrow(
      "https://example.test/rel/model_quantized.onnx: HTTP 404",
    );
    expect(asked).toEqual(["model_quantized.onnx"]);
  });

  it("pins the four files transformers.js loads for the model", () => {
    expect(MODEL_COPY_FILES.map((f) => f.path).sort()).toEqual([
      "config.json",
      "onnx/model_quantized.onnx",
      "tokenizer.json",
      "tokenizer_config.json",
    ]);
  });
});
