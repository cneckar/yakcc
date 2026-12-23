// SPDX-License-Identifier: Apache-2.0
// #1693 phase 2, corroboration: a near link's disagreement on which one side's result breaks one of
// its own contract's postconditions is filed as a finding against that side, checked first; two
// implementations of one contract that differ are also a finding against the contract.
import { auditRoot } from "@yakcc/compile";
import { canonicalize, specHash } from "@yakcc/contracts";
import { LIFTER_VERSION, liftAtom, packGraph } from "@yakcc/duc";
import { type DucImplementationRow, type Registry, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type NeighborLink, recordLinksIn } from "./tools/check-duplicates.js";

// Both say the result is between 0 and 100; only the second clamps from below.
const HALF = `export function clampPercent(x: number): number {
  if (x > 100) return 100;
  return x;
}`;
const FULL = `export function clampPercent(x: number): number {
  if (x > 100) return 100;
  if (x < 0) return 0;
  return x;
}`;

const contract = (name: string) => ({
  name,
  inputs: [{ name: "x", type: "number" }],
  outputs: [{ name: "result", type: "number" }],
  preconditions: [],
  postconditions: ["result >= 0", "result <= 100"],
  invariants: [],
  effects: [],
  level: "L0" as const,
});

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", {
    embeddings: { dimension: 384, modelId: "test/zero", embed: async () => new Float32Array(384) },
  });
});
afterEach(async () => {
  await registry.close();
});

async function store(source: string, name: string): Promise<string> {
  const c = contract(name);
  const p = packGraph(liftAtom(source));
  const row: DucImplementationRow = {
    specHash: specHash(c),
    specCanonicalBytes: canonicalize(c as unknown as Parameters<typeof canonicalize>[0]),
    graphIdentity: p.identity,
    graphRoot: p.root,
    formatVersion: p.formatVersion,
    lifterVersion: LIFTER_VERSION,
    structure: p.structure,
    links: p.links as unknown as DucImplementationRow["links"],
  };
  await registry.storeDucImplementation(row);
  return p.root;
}

const near = (root: string, inputs: unknown[]): NeighborLink => ({
  pkg: "fixture",
  id: "clampPercent",
  root,
  verdict: "near",
  agreed: 3,
  ran: 3 + inputs.length,
  inputs: [[1], [50], [500], ...inputs],
  counterexamples: inputs.map((input) => ({ input, a: "?", b: "?" })),
});

describe("findings from a near link's disagreements (#1693)", () => {
  it("the side whose result breaks its own postcondition is filed, checked; the other is not", async () => {
    const half = await store(HALF, "clampHalf");
    const full = await store(FULL, "clampFull");
    const out = await recordLinksIn(registry, full, [near(half, [[-5]])]);
    expect(out.recorded).toEqual([{ id: "clampPercent", root: half }]);
    expect(out.findings).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f]{64}$/),
        name: "clampHalf",
        checkedBy: expect.stringMatching(/returned -5; postcondition 0 \(result >= 0\) is false/),
      },
    ]);
    const row = await registry.getFinding?.(out.findings?.[0]?.id ?? "");
    expect(row?.status).toBe("reproduced");
    expect(row?.subjects.map((s) => s.graphRoot)).toEqual([half]);
    // (Recorded again: the finding is kept, not filed twice.)
    expect((await recordLinksIn(registry, full, [near(half, [[-5]])])).findings).toBeUndefined();
  });

  it("two implementations of one contract that differ: also a finding against the contract", async () => {
    const half = await store(HALF, "clamp");
    const full = await store(FULL, "clamp");
    const out = await recordLinksIn(registry, full, [near(half, [[-5]])]);
    const filed = out.findings ?? [];
    expect(filed.map((f) => f.checkedBy)).toEqual([
      expect.stringMatching(/returned -5; postcondition 0/),
      expect.stringMatching(
        /returned 0, .* returned -5; both meet the contract's preconditions|returned -5, .* returned 0; both meet/,
      ),
    ]);
    const contractFinding = await registry.getFinding?.(filed[1]?.id ?? "");
    expect(JSON.parse(contractFinding?.record ?? "{}").subject).toEqual({
      contract: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(contractFinding?.subjects.map((s) => s.graphRoot).sort()).toEqual([full, half].sort());
    // The audit of either implementation's root reports the contract's finding.
    const spec = JSON.parse(contractFinding?.record ?? "{}").subject.contract as string;
    for (const root of [full, half]) {
      const audit = await auditRoot(registry, { specHash: spec, graphRoot: root });
      expect(audit.hits.map((h) => h.finding.id)).toContain(filed[1]?.id);
    }
    // The same graph stored under another contract too (a seed's, a shave's own): the audit of the
    // root named by that contract still reports the finding against the first.
    const other = await store(HALF, "clampAgain");
    expect(other).toBe(half);
    const again = await auditRoot(registry, {
      specHash: specHash(contract("clampAgain")),
      graphRoot: half,
    });
    expect(again.hits.map((h) => h.finding.id)).toContain(filed[1]?.id);
  });

  it("a disagreement no contract decides, or that is not an argument list, files nothing", async () => {
    const half = await store(HALF, "clampHalf");
    const full = await store(FULL, "clampFull");
    // Both results on 50 keep both postconditions; a property-test failure is not an input.
    const out = await recordLinksIn(registry, full, [
      near(half, [[50], "the atom's property tests"]),
    ]);
    expect(out.recorded).toHaveLength(1);
    expect(out.findings).toBeUndefined();
  });
});
