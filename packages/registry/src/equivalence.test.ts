// SPDX-License-Identifier: Apache-2.0
// equivalence_links (#1342, DEC-REGISTRY-EQUIVALENCE-001): what running two blocks on the same
// inputs observed, stored for the unordered pair and read from either side.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Registry, openRegistry } from "./index.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", { embeddings });
});
afterEach(async () => {
  await registry.close();
});

describe("equivalence links (#1342)", () => {
  it("stores the pair once and reads it from either side, a counterexample's sides with it", async () => {
    await registry.storeEquivalence?.({
      a: B,
      b: A,
      verdict: "near",
      agreed: 9,
      ran: 10,
      inputs: [[1], [2.5]],
      counterexamples: [{ input: [2.5], a: "3ms", b: "2.5ms" }],
      observedBy: "test@1",
    });
    const fromA = await registry.listEquivalents?.(A);
    expect(fromA).toHaveLength(1);
    expect(fromA?.[0]).toMatchObject({
      a: A,
      b: B,
      verdict: "near",
      agreed: 9,
      ran: 10,
      inputs: [[1], [2.5]],
      counterexamples: [{ input: [2.5], a: "2.5ms", b: "3ms" }],
      observedBy: "test@1",
    });
    const fromB = await registry.listEquivalents?.(B);
    expect(fromB?.[0]?.a).toBe(B);
    expect(fromB?.[0]?.counterexamples[0]).toEqual({ input: [2.5], a: "3ms", b: "2.5ms" });
  });

  it("stores timing with the pair, its sides flipped with it, and leaves untimed links without it", async () => {
    const base = {
      verdict: "equivalent" as const,
      agreed: 4,
      ran: 4,
      inputs: [],
      counterexamples: [],
    };
    await registry.storeEquivalence?.({
      a: B,
      b: A,
      ...base,
      observedBy: "test@1",
      timing: { inputs: 4, aMs: 8, bMs: 2 },
    });
    await registry.storeEquivalence?.({ a: A, b: C, ...base, observedBy: "test@1" });
    const fromA = (await registry.listEquivalents?.(A)) ?? [];
    expect(fromA[0]?.timing).toEqual({ inputs: 4, aMs: 2, bMs: 8 });
    expect(fromA[1]).not.toHaveProperty("timing");
    expect((await registry.listEquivalents?.(B))?.[0]?.timing).toEqual({
      inputs: 4,
      aMs: 8,
      bMs: 2,
    });
  });

  it("replaces an earlier observation of the same pair, and keeps other pairs", async () => {
    const base = { inputs: [], counterexamples: [], observedBy: "test@1" };
    await registry.storeEquivalence?.({ a: A, b: B, verdict: "near", agreed: 1, ran: 2, ...base });
    await registry.storeEquivalence?.({
      a: B,
      b: A,
      verdict: "equivalent",
      agreed: 2,
      ran: 2,
      ...base,
    });
    await registry.storeEquivalence?.({
      a: A,
      b: C,
      verdict: "equivalent",
      agreed: 3,
      ran: 3,
      ...base,
    });
    const links = (await registry.listEquivalents?.(A)) ?? [];
    expect(links.map((l) => [l.b, l.verdict, l.agreed])).toEqual([
      [B, "equivalent", 2],
      [C, "equivalent", 3],
    ]);
    expect(await registry.listEquivalents?.("d".repeat(64))).toEqual([]);
  });

  it("refuses a block linked to itself", async () => {
    await expect(
      registry.storeEquivalence?.({
        a: A,
        b: A,
        verdict: "equivalent",
        agreed: 1,
        ran: 1,
        inputs: [],
        counterexamples: [],
        observedBy: "test@1",
      }),
    ).rejects.toThrow(/two different blocks/);
  });
});
