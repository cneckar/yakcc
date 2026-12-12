// SPDX-License-Identifier: Apache-2.0
// #1694 (DEC-IMPROVEMENTS-001): an improvement from an equivalence link with timing; the record's
// id is its content's; the registry stores it once and lists it by the root it improves.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { improvementFromEquivalence, improvementId } from "./improvements.js";
import type { EquivalenceLink, Registry } from "./index.js";
import { openRegistry } from "./storage.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const link = (over: Partial<EquivalenceLink> = {}): EquivalenceLink => ({
  a: A,
  b: B,
  verdict: "equivalent",
  agreed: 3,
  ran: 3,
  inputs: [[1], [2], [3]],
  counterexamples: [],
  observedBy: "yakcc_check_duplicates@1",
  timing: { inputs: 3, aMs: 1, bMs: 4 },
  ...over,
});

describe("an improvement from an equivalence link (#1694)", () => {
  it("the faster side improves the slower, in the measured form, claimed", () => {
    const r = improvementFromEquivalence(link());
    expect(r).toMatchObject({
      improves: B,
      by: A,
      kinds: ["performance"],
      status: "claimed",
      claims: { performance: { form: "measured", inputs: 3, slowerMs: 4, fasterMs: 1 } },
    });
    expect(r?.id).toBe(improvementId(r as NonNullable<typeof r>));
    // Either side may be the faster.
    expect(
      improvementFromEquivalence(link({ timing: { inputs: 3, aMs: 9, bMs: 2 } })),
    ).toMatchObject({
      improves: A,
      by: B,
    });
  });

  it("none from a near link, an untimed one, or one not faster by the margin", () => {
    expect(improvementFromEquivalence(link({ verdict: "near", agreed: 2 }))).toBeUndefined();
    expect(improvementFromEquivalence(link({ timing: undefined }))).toBeUndefined();
    expect(
      improvementFromEquivalence(link({ timing: { inputs: 3, aMs: 9, bMs: 10 } })),
    ).toBeUndefined();
    expect(improvementFromEquivalence(link({ ran: 0, agreed: 0 }))).toBeUndefined();
  });

  it("the same claim on the same evidence is one id; other evidence is another", () => {
    const one = improvementFromEquivalence(link());
    expect(improvementFromEquivalence(link())?.id).toBe(one?.id);
    expect(improvementFromEquivalence(link({ inputs: [[7], [8], [9]] }))?.id).not.toBe(one?.id);
  });
});

describe("the registry keeps improvements (#1694)", () => {
  let registry: Registry;
  beforeEach(async () => {
    registry = await openRegistry(":memory:", {
      embeddings: {
        dimension: 384,
        modelId: "test/zero",
        embed: async () => new Float32Array(384),
      },
    });
  });
  afterEach(async () => {
    await registry.close();
  });

  it("stores a record once and lists it by the root it improves", async () => {
    const r = improvementFromEquivalence(link()) as NonNullable<
      ReturnType<typeof improvementFromEquivalence>
    >;
    await registry.storeImprovement?.({ ...r, createdAt: 5 });
    await registry.storeImprovement?.({ ...r, createdAt: 6 });
    expect(await registry.listImprovementsOf?.(B)).toEqual([{ ...r, createdAt: 5 }]);
    expect(await registry.listImprovementsOf?.(A)).toEqual([]);
  });

  it("refuses a record whose id is not its content's", async () => {
    const r = improvementFromEquivalence(link()) as NonNullable<
      ReturnType<typeof improvementFromEquivalence>
    >;
    await expect(registry.storeImprovement?.({ ...r, by: "c".repeat(64) })).rejects.toThrow(
      /not the id/,
    );
  });
});
