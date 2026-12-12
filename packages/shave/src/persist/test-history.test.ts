// SPDX-License-Identifier: Apache-2.0
// #1838: what ran against an atom shave stores, and passed, is its test history. The mutation
// gate's verdict is stubbed here: which atom a real corpus reaches is the gate's own tests' concern.
import type { CanonicalAstHash, EmbeddingProvider } from "@yakcc/contracts";
import { openRegistry } from "@yakcc/registry";
import type { MutationResult } from "@yakcc/variance";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IntentCard } from "../intent/types.js";
import type { NovelGlueEntry } from "../universalize/types.js";
import { persistNovelGlueAtom } from "./atom-persist.js";

let verdict: Pick<MutationResult, "killRate" | "skipped"> = { killRate: 1, skipped: false };
vi.mock("@yakcc/variance", async (actual) => ({
  ...(await actual<typeof import("@yakcc/variance")>()),
  runMutationTesting: async () => ({
    ...verdict,
    survivors: [],
    killed: 0,
    total: 0,
    durationMs: 0,
  }),
}));
afterEach(() => {
  verdict = { killRate: 1, skipped: false };
});

const embeddings: EmbeddingProvider = {
  dimension: 384,
  modelId: "mock/test-history",
  async embed(text: string): Promise<Float32Array> {
    const v = new Float32Array(384);
    for (let i = 0; i < 384; i++) v[i] = (text.charCodeAt(i % text.length) + i) / 1000;
    const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
    return v.map((x) => x / n);
  },
};

const card: IntentCard = {
  schemaVersion: 1,
  behavior: "Add one to a number",
  inputs: [{ name: "x", typeHint: "number", description: "a number" }],
  outputs: [{ name: "result", typeHint: "number", description: "x plus one" }],
  preconditions: [],
  postconditions: [],
  notes: [],
  modelVersion: "test",
  promptVersion: "v1",
  sourceHash: "00",
  extractedAt: "2026-12-12T00:00:00.000Z",
};

const entry = (source: string): NovelGlueEntry => ({
  kind: "novel-glue",
  sourceRange: { start: 0, end: source.length },
  source,
  canonicalAstHash: source.length.toString(16).padStart(64, "0") as CanonicalAstHash,
  intentCard: card,
});

const historyOf = async (
  run: (r: Awaited<ReturnType<typeof openRegistry>>) => Promise<string | undefined>,
): Promise<boolean[]> => {
  const registry = await openRegistry(":memory:", { embeddings });
  try {
    const root = await run(registry);
    expect(root).toBeDefined();
    return (await registry.getProvenance(root as never)).testHistory.map((h) => h.passed);
  } finally {
    await registry.close();
  }
};

describe("test history from shave (#1838)", () => {
  const src = "export function inc(x: number): number { return x + 1; }";

  it("a passed mutation gate is one passing run, however often the atom is stored", async () => {
    expect(
      await historyOf(async (r) => {
        await persistNovelGlueAtom(entry(src), r);
        return persistNovelGlueAtom(entry(src), r);
      }),
    ).toEqual([true]);
  });

  it("a gate that skipped (no test reaches the atom), or did not run, records nothing", async () => {
    verdict = { killRate: 1, skipped: true };
    expect(await historyOf((r) => persistNovelGlueAtom(entry(src), r))).toEqual([]);
    expect(
      await historyOf((r) => persistNovelGlueAtom(entry(src), r, { skipMutationGate: true })),
    ).toEqual([]);
  });

  it("conforming evidence is a passing run of its own; claimed evidence is none", async () => {
    const opts = (trustLevel: "conforming" | "claimed") => ({
      skipMutationGate: true,
      ducEvidence: { evidence: "[]", trustLevel },
    });
    expect(await historyOf((r) => persistNovelGlueAtom(entry(src), r, opts("conforming")))).toEqual(
      [true],
    );
    expect(await historyOf((r) => persistNovelGlueAtom(entry(src), r, opts("claimed")))).toEqual(
      [],
    );
  });
});
