// SPDX-License-Identifier: Apache-2.0
/**
 * one-auto-accept-rule.test.ts — the entry points agree on when to reuse (#1662).
 *
 * The registry (findCandidatesByQuery's autoAccepted), the hook (decideToSubstitute),
 * MCP resolve (its confidence tier) and discovery (deriveConfidenceTier) used to
 * hold their own copies of the rule, with different gaps (0.15 vs 0.05). They now
 * all call @yakcc/discovery-search autoAccepts. This table states the rule once and
 * checks that the hook's decision and discovery's tier give the same answer for
 * each (top, second) pair. MCP resolve calls deriveConfidenceTier itself, and the
 * registry calls autoAccepts itself, so they share these answers.
 */

import type { BlockMerkleRoot, CanonicalAstHash, SpecHash } from "@yakcc/contracts";
import { autoAccepts, deriveConfidenceTier } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import { decideToSubstitute } from "../src/substitute.js";

/** A candidate whose combined score (1 - d²/4) is `score`. */
function candidateWithScore(score: number, root: string) {
  return {
    block: {
      blockMerkleRoot: root as unknown as BlockMerkleRoot,
      specHash: "aabbcc" as unknown as SpecHash,
      specCanonicalBytes: new Uint8Array(0),
      implSource: "export function stub(): void {}",
      proofManifestJson: "{}",
      level: "L0" as const,
      createdAt: 0,
      canonicalAstHash: "00112233" as unknown as CanonicalAstHash,
      artifacts: new Map<string, Uint8Array>(),
    },
    cosineDistance: Math.sqrt(4 * (1 - score)),
  };
}

// [top, second (undefined = no second candidate), reuse?]
const TABLE: Array<[number, number | undefined, boolean]> = [
  [0.95, 0.94, true], // above 0.92: reuse whatever the gap
  [0.93, undefined, true],
  [0.91, 0.8, true], // above 0.85 with a gap of 0.11
  [0.9, 0.84, true], // gap 0.06
  [0.9, 0.87, false], // gap 0.03: two close candidates, ask
  [0.88, 0.86, false],
  [0.86, undefined, true], // a lone candidate above 0.85
  [0.84, undefined, false], // below 0.85
  [0.8, 0.1, false],
  [0.5, undefined, false],
];

describe("one auto-accept rule (#1662)", () => {
  for (const [top, second, reuse] of TABLE) {
    it(`top ${top}, second ${second ?? "none"} → ${reuse ? "reuse" : "ask"}`, () => {
      expect(autoAccepts(top, second ?? 0)).toBe(reuse);

      const scored = [{ score: top }, ...(second === undefined ? [] : [{ score: second }])];
      expect(deriveConfidenceTier(scored)).toBe(reuse ? "auto_accept" : "candidate_list");

      const candidates = [
        candidateWithScore(top, "aa"),
        ...(second === undefined ? [] : [candidateWithScore(second, "bb")]),
      ];
      expect(decideToSubstitute(candidates).substitute).toBe(reuse);
    });
  }

  it("no candidates: no reuse anywhere", () => {
    expect(deriveConfidenceTier([])).toBe("no_candidates");
    expect(decideToSubstitute([]).substitute).toBe(false);
  });
});
