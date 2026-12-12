// SPDX-License-Identifier: Apache-2.0
// #1421: an atom whose contract states conditions is verified by the SMT verifier when shave
// stores it, and the verdict is kept beside the block. The mutation gate is skipped: it is not
// what these tests are about.
import type { CanonicalAstHash, EmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import type { IntentCard } from "../intent/types.js";
import type { NovelGlueEntry } from "../universalize/types.js";
import { persistNovelGlueAtom } from "./atom-persist.js";

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "mock/l2-at-shave",
  async embed(text: string): Promise<Float32Array> {
    const v = new Float32Array(384);
    for (let i = 0; i < 384; i++) v[i] = (text.charCodeAt(i % text.length) + i) / 1000;
    const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
    return v.map((x) => x / n);
  },
};

const card = (
  names: readonly string[],
  preconditions: readonly string[],
  postconditions: readonly string[],
): IntentCard => ({
  schemaVersion: 1,
  behavior: "A numeric function",
  inputs: names.map((name) => ({ name, typeHint: "number", description: name })),
  outputs: [{ name: "result", typeHint: "number", description: "the result" }],
  preconditions,
  postconditions,
  notes: [],
  modelVersion: "test",
  promptVersion: "v1",
  sourceHash: "00",
  extractedAt: "2026-12-12T00:00:00.000Z",
});

const entry = (source: string, intentCard: IntentCard): NovelGlueEntry => ({
  kind: "novel-glue",
  sourceRange: { start: 0, end: source.length },
  source,
  canonicalAstHash: source.length.toString(16).padStart(64, "0") as CanonicalAstHash,
  intentCard,
});

async function verdictsOf(e: NovelGlueEntry) {
  const registry = await openRegistry(":memory:", { embeddings });
  try {
    const root = await persistNovelGlueAtom(e, registry, { skipMutationGate: true });
    expect(root).toBeDefined();
    return (await registry.getL2Verdicts?.(root as never)) ?? [];
  } finally {
    await registry.close();
  }
}

describe("L2 at shave (#1421)", () => {
  it("a provable contract is kept as proven, with its record", async () => {
    const [v, ...rest] = await verdictsOf(
      entry(
        "export function clamp(x: number, lo: number, hi: number): number { return x < lo ? lo : x > hi ? hi : x; }",
        card(["x", "lo", "hi"], ["lo <= hi", "x === x"], ["result >= lo", "result <= hi"]),
      ),
    );
    expect(rest).toEqual([]);
    expect(v?.verdict).toBe("proven");
    const record = JSON.parse(v?.record ?? "{}");
    expect(record.format).toBe("yakcc-l2-record/1");
    expect(record.obligations.map((o: { outcome: string }) => o.outcome)).toEqual([
      "proven",
      "proven",
    ]);
    expect(v?.recordHash).toMatch(/^[0-9a-f]{64}$/);
  }, 60_000);

  it("a disprovable one is kept as not proven, the obligation disproven", async () => {
    const [v] = await verdictsOf(
      entry(
        "export function inc(x: number): number { return x + 1; }",
        card(["x"], [], ["result > x"]),
      ),
    );
    expect(v?.verdict).toBe("not-proven");
    expect(JSON.parse(v?.record ?? "{}").obligations[0].outcome).toBe("disproven");
  }, 60_000);

  it("a condition the verifier cannot model is unsupported, never proven", async () => {
    const [v] = await verdictsOf(
      entry(
        "export function half(x: number): number { return x / 2; }",
        card(["x"], [], ["result is half of x"]),
      ),
    );
    expect(v?.verdict).toBe("not-proven");
    expect(JSON.parse(v?.record ?? "{}").obligations[0].outcome).toBe("unsupported");
  }, 60_000);

  it("a contract without conditions is not verified", async () => {
    expect(
      await verdictsOf(
        entry("export function dbl(x: number): number { return x * 2; }", card(["x"], [], [])),
      ),
    ).toEqual([]);
  }, 60_000);
});
