// SPDX-License-Identifier: Apache-2.0
// written_instead_of (#2793 P5, DEC-REGISTRY-WRITTEN-INSTEAD-OF-001): why an atom was written
// instead of an existing one, a directed link read from either side.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Registry, openRegistry } from "./index.js";

const embeddings = {
  dimension: 384,
  modelId: "test/zero",
  embed: async () => new Float32Array(384),
};
const NEW = "a".repeat(64);
const OLD = "b".repeat(64);
const OTHER = "c".repeat(64);

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", { embeddings });
});
afterEach(async () => {
  await registry.close();
});

describe("written-instead-of links (#2793 P5)", () => {
  it("stores a verified link with its example and reads it from both sides", async () => {
    await registry.storeWrittenInsteadOf?.({
      newRoot: NEW,
      declinedRoot: OLD,
      reason: "behaviour-differs",
      status: "verified",
      example: [2024, 1, 7],
      newOut: 7,
      declinedOut: 3,
      observedBy: "test@1",
      createdAt: 1,
    });
    const want = {
      newRoot: NEW,
      declinedRoot: OLD,
      reason: "behaviour-differs",
      status: "verified",
      example: [2024, 1, 7],
      newOut: 7,
      declinedOut: 3,
      observedBy: "test@1",
      createdAt: 1,
    };
    expect(await registry.listWrittenInsteadOf?.(OLD)).toEqual([want]);
    expect(await registry.listWrittenInsteadOf?.(NEW)).toEqual([want]);
    expect(await registry.listWrittenInsteadOf?.(OTHER)).toEqual([]);
  });

  it("lists verified links first, keeps an output that is null, and an unverified link without an example", async () => {
    await registry.storeWrittenInsteadOf?.({
      newRoot: NEW,
      declinedRoot: OLD,
      reason: "behaviour-differs",
      status: "verified",
      example: ["x"],
      newOut: null,
      declinedOut: "x",
      observedBy: "test@1",
    });
    await registry.storeWrittenInsteadOf?.({
      newRoot: NEW,
      declinedRoot: OTHER,
      reason: "too-large",
      status: "unverified",
      observedBy: "test@1",
    });
    const links = (await registry.listWrittenInsteadOf?.(NEW)) ?? [];
    expect(links.map((l) => [l.declinedRoot, l.status])).toEqual([
      [OLD, "verified"],
      [OTHER, "unverified"],
    ]);
    expect(links[0]).toHaveProperty("newOut", null);
    expect(links[1]).not.toHaveProperty("example");
  });

  it("replaces a second link in the same direction, and refuses what it cannot be", async () => {
    const base = {
      newRoot: NEW,
      declinedRoot: OLD,
      reason: "behaviour-differs",
      observedBy: "t@1",
    };
    await registry.storeWrittenInsteadOf?.({ ...base, status: "unverified" });
    await registry.storeWrittenInsteadOf?.({
      ...base,
      status: "verified",
      example: [1],
      newOut: 1,
      declinedOut: 2,
    });
    expect(((await registry.listWrittenInsteadOf?.(OLD)) ?? []).map((l) => l.status)).toEqual([
      "verified",
    ]);
    await expect(
      registry.storeWrittenInsteadOf?.({ ...base, declinedRoot: NEW, status: "unverified" }),
    ).rejects.toThrow(/itself/);
    await expect(
      registry.storeWrittenInsteadOf?.({ ...base, declinedRoot: OTHER, status: "verified" }),
    ).rejects.toThrow(/example or the detail/);
  });
});
