// SPDX-License-Identifier: Apache-2.0
// The local embedding model's hash is written in three places (#1667): the release's SHA256SUMS,
// the fetch script's MODEL_SHA256, and the Actions cache key. They change together or not at all.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("SHA256SUMS, warm-embedding-model.mjs and the cache key name one model file", () => {
  const sums = read(".github/embedding-model/SHA256SUMS");
  const line = sums.split("\n").find((l) => l.endsWith("  model_quantized.onnx"));
  assert.ok(line, "SHA256SUMS lists model_quantized.onnx");
  const sha = line.split(/\s+/)[0];
  assert.match(sha, /^[0-9a-f]{64}$/);
  const pinned = /const MODEL_SHA256 = "([0-9a-f]{64})"/.exec(
    read("scripts/warm-embedding-model.mjs"),
  );
  assert.equal(pinned?.[1], sha, "MODEL_SHA256 in scripts/warm-embedding-model.mjs");
  const keys = [...read(".github/actions/embedding-model/action.yml").matchAll(/key: (\S+)/g)].map(
    (m) => m[1],
  );
  assert.equal(keys.length, 2, "the action restores and saves under one key");
  for (const k of keys) assert.equal(k, `yakcc-model-bge-small-en-v1.5-${sha.slice(0, 16)}`);
});

test("SHA256SUMS lists the four files transformers.js loads, and NOTICE.txt names the licence", () => {
  const names = read(".github/embedding-model/SHA256SUMS")
    .trim()
    .split("\n")
    .map((l) => l.split(/\s+/)[1])
    .sort();
  assert.deepEqual(names, [
    "config.json",
    "model_quantized.onnx",
    "tokenizer.json",
    "tokenizer_config.json",
  ]);
  assert.match(read(".github/embedding-model/NOTICE.txt"), /MIT licence/);
});

test("@yakcc/contracts' copy pins the same hashes as SHA256SUMS", () => {
  const sums = new Map(
    read(".github/embedding-model/SHA256SUMS")
      .trim()
      .split("\n")
      .map((l) => l.split(/\s+/))
      .map(([h, n]) => [n, h]),
  );
  const src = read("packages/contracts/src/embedding-model-copy.ts");
  const pinned = [
    ...src.matchAll(/asset: "([^"]+)",\s*path: "[^"]+",\s*sha256: "([0-9a-f]{64})"/g),
  ];
  assert.equal(pinned.length, 4);
  for (const [, asset, hash] of pinned) assert.equal(hash, sums.get(asset), asset);
  const tag = /releases\/download\/(embedding-model-[^"]+)"/.exec(src)?.[1];
  const sha16 = sums.get("model_quantized.onnx")?.slice(0, 16);
  assert.equal(tag, `embedding-model-bge-small-en-v1.5-${sha16}`);
});
