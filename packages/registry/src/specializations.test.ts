// SPDX-License-Identifier: Apache-2.0
// #2022 (DEC-SPECIALIZE-001): a specialized root's derivation is stored once, read by its root and
// listed by the root it came from.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Registry, SpecializationRecord } from "./index.js";
import { openRegistry } from "./storage.js";

const GENERAL = "a".repeat(64);
const record = (root: string, createdAt: number): SpecializationRecord => ({
  root,
  fromRoot: GENERAL,
  bindings: '{"1":{"no_symbols":true}}',
  derivedBy: "duc/specialize@1",
  evidence: '{"agreed":8,"ran":8}',
  createdAt,
});

describe("the specializations table (#2022)", () => {
  let registry: Registry;
  beforeEach(async () => {
    registry = await openRegistry(":memory:");
  });
  afterEach(async () => {
    await registry.close();
  });

  it("stores a record once and reads it by its root", async () => {
    const r = record("b".repeat(64), 5);
    await registry.storeSpecialization?.(r);
    await registry.storeSpecialization?.({ ...r, createdAt: 6 });
    expect(await registry.getSpecialization?.(r.root)).toEqual(r);
    expect(await registry.getSpecialization?.(GENERAL)).toBeNull();
  });

  it("lists the specializations of a root, oldest first", async () => {
    const later = record("c".repeat(64), 9);
    const earlier = record("d".repeat(64), 3);
    await registry.storeSpecialization?.(later);
    await registry.storeSpecialization?.(earlier);
    expect(await registry.listSpecializationsOf?.(GENERAL)).toEqual([earlier, later]);
    expect(await registry.listSpecializationsOf?.(later.root)).toEqual([]);
  });
});
