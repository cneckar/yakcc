// SPDX-License-Identifier: Apache-2.0
// An equivalence link on a root a re-shave replaced, carried to the new root (#2882): run again on
// its recorded inputs between the new root and the other end, stored only where check_duplicates'
// rules still call it equivalent or near; the old link stays.
import { canonicalize, specHash } from "@yakcc/contracts";
import { LIFTER_VERSION, liftAtom, packGraph } from "@yakcc/duc";
import { type DucImplementationRow, type Registry, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CARRIED_BY, carryLinks } from "./carry-links.js";
import { OBSERVED_BY } from "./tools/check-duplicates.js";

const CONTRACT = {
  name: "clampHigh",
  inputs: [{ name: "x", type: "number" }],
  outputs: [{ name: "result", type: "number" }],
  preconditions: [],
  postconditions: [],
  invariants: [],
  effects: [],
  level: "L0" as const,
};

// Clamped from above; the same another way (the re-shave's new graph); a third way (the link's
// other end); and clamped from below too (another behaviour).
const SOURCES = {
  old: "export function clampHigh(x: number): number {\n  if (x > 100) return 100;\n  return x;\n}",
  again:
    "export function clampHigh(x: number): number {\n  if (x > 100) return 100;\n  return x + 0;\n}",
  peer: "export function clampHigh(x: number): number {\n  return Math.min(x, 100);\n}",
  fixed:
    "export function clampHigh(x: number): number {\n  if (x > 100) return 100;\n  if (x < 0) return 0;\n  return x;\n}",
};
const INPUTS = [[-1000], [-5], [0], [7], [50], [100], [150], [1000]];

let r: Registry;
const roots: Record<string, string> = {};

beforeEach(async () => {
  r = await openRegistry(":memory:", {
    embeddings: { dimension: 384, modelId: "test/zero", embed: async () => new Float32Array(384) },
  });
  for (const [k, source] of Object.entries(SOURCES)) {
    const packed = packGraph(liftAtom(source));
    const row: DucImplementationRow = {
      specHash: specHash(CONTRACT),
      specCanonicalBytes: canonicalize(CONTRACT as unknown as Parameters<typeof canonicalize>[0]),
      graphIdentity: packed.identity,
      graphRoot: packed.root,
      formatVersion: packed.formatVersion,
      lifterVersion: LIFTER_VERSION,
      structure: packed.structure,
      links: packed.links as unknown as DucImplementationRow["links"],
    };
    await r.storeDucImplementation(row);
    roots[k] = packed.root;
  }
  if (new Set(Object.values(roots)).size !== 4) throw new Error("fewer than four graphs");
  await r.storeEquivalence?.({
    a: roots.old as string,
    b: roots.peer as string,
    verdict: "equivalent",
    agreed: INPUTS.length,
    ran: INPUTS.length,
    inputs: INPUTS,
    counterexamples: [],
    observedBy: OBSERVED_BY,
  });
});

afterEach(async () => {
  await r.close();
});

const replace = async (to: string) => {
  const s = { oldRoot: roots.old as string, newRoot: roots[to] as string };
  await r.recordSuperseded?.([{ ...s, pkg: "clamp", id: "index.ts#clampHigh" }]);
  return [s];
};

describe("a link carried over a re-shave (#2882)", () => {
  it("is run again between the new root and the other end, and stored where it still holds", async () => {
    const carried = await carryLinks(r, await replace("again"));
    expect(carried).toHaveLength(1);
    const c = carried[0];
    if (c === undefined || !("to" in c)) throw new Error(JSON.stringify(c));
    expect(c).toMatchObject({ verdict: "equivalent", agreed: INPUTS.length, ran: INPUTS.length });
    expect(new Set(c.to)).toEqual(new Set([roots.again, roots.peer]));
    const onNew = (await r.listEquivalents?.(roots.again as string)) ?? [];
    expect(onNew).toHaveLength(1);
    expect(onNew[0]).toMatchObject({ verdict: "equivalent", observedBy: CARRIED_BY });
    // The link on the old root is where it was.
    const onOld = (await r.listEquivalents?.(roots.old as string)) ?? [];
    expect(onOld.map((l) => l.observedBy)).toEqual([OBSERVED_BY]);
  });

  it("is not stored where, run again, the two no longer agree", async () => {
    const carried = await carryLinks(r, await replace("fixed"));
    expect(carried).toHaveLength(1);
    const c = carried[0];
    if (c === undefined || !("dropped" in c)) throw new Error(JSON.stringify(c));
    expect(c.dropped).toMatch(/^run again on its 8 inputs it is different \(6 of 8 agree\)$/);
    expect((await r.listEquivalents?.(roots.fixed as string)) ?? []).toEqual([]);
  });

  it("carries nothing where no link names a replaced root", async () => {
    expect(
      await carryLinks(r, [{ oldRoot: roots.fixed as string, newRoot: roots.again as string }]),
    ).toEqual([]);
  });
});
