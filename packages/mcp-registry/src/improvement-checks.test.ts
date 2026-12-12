// SPDX-License-Identifier: Apache-2.0
// #1694: an equivalent neighbor faster by the margin is registered as an improvement when the
// graphs show it adds no influence and reaches no more; refused, with the reason, when not.
import { liftAtom, packGraph } from "@yakcc/duc";
import { type Registry, openRegistry } from "@yakcc/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkImprovementGraphs } from "./improvement-checks.js";
import { type NeighborLink, recordLinksIn } from "./tools/check-duplicates.js";

const SLOW =
  "export function rev(s: string): string { let r = ''; for (let i = s.length - 1; i >= 0; i--) r = r + s[i]; return r; }";
const FAST = "export function rev(s: string): string { return s.split('').reverse().join(''); }";
const READS_ENV =
  "export function rev(s: string): string { return s.split('').reverse().join('') + (process.env.REV_SUFFIX ?? ''); }";

let registry: Registry;
beforeEach(async () => {
  registry = await openRegistry(":memory:", {
    embeddings: { dimension: 384, modelId: "test/zero", embed: async () => new Float32Array(384) },
  });
});
afterEach(async () => {
  await registry.close();
});

/** Stores a source's graph as an implementation and returns its root. */
async function store(source: string): Promise<string> {
  const p = packGraph(liftAtom(source));
  await registry.storeDucImplementation({
    specHash: `spec-${p.root.slice(0, 8)}`,
    graphIdentity: p.identity,
    graphRoot: p.root,
    formatVersion: p.formatVersion,
    lifterVersion: p.lifterVersion,
    structure: p.structure,
    links: p.links,
    annotations: p.annotations ?? null,
  });
  return p.root;
}

const neighbor = (root: string): NeighborLink => ({
  pkg: "fixture",
  id: "rev",
  root,
  verdict: "equivalent",
  agreed: 3,
  ran: 3,
  inputs: [["a"], ["ab"], ["abc"]],
  counterexamples: [],
  timing: { inputs: 3, newMs: 1, storedMs: 4 },
});

describe("improvements from recorded links (#1694)", () => {
  it("a faster equivalent with no more reach is registered as an improvement of the slower", async () => {
    const slow = await store(SLOW);
    const fast = await store(FAST);
    const out = await recordLinksIn(registry, fast, [neighbor(slow)]);
    expect(out.improvements?.refused).toEqual([]);
    expect(out.improvements?.registered).toEqual([
      { id: expect.stringMatching(/^[0-9a-f]{64}$/), improves: slow, by: fast },
    ]);
    const [r] = (await registry.listImprovementsOf?.(slow)) ?? [];
    expect(r).toMatchObject({ by: fast, kinds: ["performance"], status: "claimed" });
  });

  it("one that reaches a capability the other does not is refused, with the reason", async () => {
    const slow = await store(SLOW);
    const env = await store(READS_ENV);
    const out = await recordLinksIn(registry, env, [neighbor(slow)]);
    expect(out.improvements?.registered).toEqual([]);
    expect(out.improvements?.refused[0]?.reason).toMatch(/reaches more/);
    expect(await registry.listImprovementsOf?.(slow)).toEqual([]);
  });

  it("without stored graphs there is nothing to check: refused", async () => {
    const check = await checkImprovementGraphs(registry, "1".repeat(64), "2".repeat(64));
    expect(check).toEqual({ ok: false, reason: expect.stringMatching(/no stored graph/) });
  });
});
