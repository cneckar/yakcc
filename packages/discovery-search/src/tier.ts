// SPDX-License-Identifier: Apache-2.0
// @decision DEC-1117-AUTHORITY-001
// @title The auto-accept rule is defined here, once (#1662)
// @status decided (MASTER_PLAN.md 2026-06-06; amended for #1662)
// @rationale
//   deriveConfidenceTier was lifted from packages/mcp-registry/src/tools/resolve.ts so the browser
//   kit could use it without MCP or hooks-base dependencies. The rule then lived in four places
//   with three values (the registry's and the hook library's gap was 0.15). It is defined here now
//   (`autoAccepts`, the constants in score.ts), and the registry, the hook library and the MCP
//   server import it: the same scores give the same tier whichever entry point asks.
//
// @decision DEC-1117-PLACEMENT-001
//   Browser-clean: imports only from score.ts (no node deps).

import {
  AUTO_ACCEPT_GAP_THRESHOLD,
  GAP_FLOAT_TOLERANCE,
  HIGH_CONFIDENCE_THRESHOLD,
  HYBRID_AUTO_ACCEPT_THRESHOLD,
} from "./score.js";

/**
 * The auto-accept rule (DEC-1009-THRESHOLD-RETUNE-001, DEC-1029-HIGH-CONF-OVERRIDE-001), the one
 * definition every entry point uses (#1662): the top score above HIGH_CONFIDENCE_THRESHOLD, or
 * above HYBRID_AUTO_ACCEPT_THRESHOLD with a gap to the second above AUTO_ACCEPT_GAP_THRESHOLD. A
 * gap at the threshold, within float error, does not count. With no second, the gap is the top.
 */
export function autoAccepts(top: number, second = 0): boolean {
  if (top > HIGH_CONFIDENCE_THRESHOLD) return true;
  return (
    top > HYBRID_AUTO_ACCEPT_THRESHOLD &&
    top - second > AUTO_ACCEPT_GAP_THRESHOLD + GAP_FLOAT_TOLERANCE
  );
}

// ---------------------------------------------------------------------------
// Confidence tier type
// ---------------------------------------------------------------------------

/**
 * Three-valued confidence tier derived from a ranked candidate list.
 *
 * Source authority: ConfidenceTier type in
 * packages/mcp-registry/src/tools/resolve.ts (D4 ADR Q5 hybrid mode).
 *
 *   auto_accept:    top score > HIGH_CONFIDENCE_THRESHOLD (0.92), gap waived
 *                   OR top score > HYBRID_AUTO_ACCEPT_THRESHOLD (0.85)
 *                      AND gap to second > AUTO_ACCEPT_GAP_THRESHOLD (0.05)
 *   candidate_list: has candidates but not auto_accept
 *   no_candidates:  no candidates at all
 */
export type ConfidenceTier = "auto_accept" | "candidate_list" | "no_candidates";

// ---------------------------------------------------------------------------
// Scored candidate shape
// ---------------------------------------------------------------------------

/**
 * Minimal scored candidate shape for deriveConfidenceTier.
 *
 * The full server-side type is EvidenceProjection (hooks-base/src/yakcc-resolve.ts),
 * which has additional fields (address, behavior, signature, etc.). The kit only
 * needs the `score` field for tier derivation; extra fields are permitted by
 * structural typing.
 */
export interface ScoredCandidate {
  readonly score: number;
}

// ---------------------------------------------------------------------------
// deriveConfidenceTier (the tier MCP resolve reports)
// ---------------------------------------------------------------------------

/**
 * Map a ranked candidate list to one of three D4 ADR Q5 confidence tiers.
 *
 * Logic is byte-identical to the private `deriveConfidenceTier()` in
 * packages/mcp-registry/src/tools/resolve.ts. tier.test.ts asserts this.
 *
 * @param candidates - Ranked list of scored candidates, highest score first.
 *                     Accepts any object with a numeric `score` field
 *                     (structural superset of EvidenceProjection).
 *
 * Rules (source: DEC-1009-THRESHOLD-RETUNE-001, DEC-1029-HIGH-CONF-OVERRIDE-001):
 *   1. Empty array → "no_candidates"
 *   2. top.score > 0.92 → "auto_accept" (gap waived — high-confidence override)
 *   3. top.score > 0.85 AND gap > 0.05 → "auto_accept"
 *   4. Otherwise → "candidate_list"
 */
export function deriveConfidenceTier(candidates: readonly ScoredCandidate[]): ConfidenceTier {
  if (candidates.length === 0) {
    return "no_candidates";
  }
  const top = candidates[0];
  if (top === undefined) return "no_candidates";

  return autoAccepts(top.score, candidates[1]?.score ?? 0) ? "auto_accept" : "candidate_list";
}
