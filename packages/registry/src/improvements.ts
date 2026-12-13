// SPDX-License-Identifier: Apache-2.0
/**
 * Improvements (#1694, docs/IMPROVEMENTS.md): a root registered as an improvement of another.
 *
 * @decision DEC-IMPROVEMENTS-001
 * title: the first kind is `performance`, from an equivalence link with timing; the record is
 *   content-addressed and never deleted
 * status: decided (#1694, first slice)
 * rationale:
 *   An improvement may not change contracted behavior. Its first evidence is what #1342 already
 *   records: two roots run on the same inputs, agreeing on every one (`equivalent`), and timed on
 *   them. When one took at most `PERFORMANCE_MARGIN` of the other's time, it is registered as a
 *   `performance` improvement of the other, in the weakest form IMPROVEMENTS.md names (measured:
 *   machine-dependent), status `claimed`: shown, never applied without a person. A `near` link, or
 *   one without timing, is no evidence of an improvement. The graph-only checks (no influence edge
 *   or capability added) run where the graphs are read, before a record is stored; a record that
 *   fails one is refused, not stored as refuted. The record's id is BLAKE3 of its canonical JSON
 *   without its status and time, so the same claim on the same evidence is one record.
 */
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { EquivalenceLink } from "./index.js";

/** The faster side's time over the slower's, at most, for a measured performance improvement. */
export const PERFORMANCE_MARGIN = 0.8;

export type ImprovementKind = "performance" | "tightening" | "attestation" | "fix" | "size";
export type ImprovementStatus = "claimed" | "checked" | "proved" | "refuted";

export interface ImprovementRecord {
  /** BLAKE3 of the canonical JSON of `{ improves, by, kinds, claims, evidence }`. */
  readonly id: string;
  /** The root improved upon. */
  readonly improves: string;
  /** The improving root. */
  readonly by: string;
  readonly kinds: readonly ImprovementKind[];
  /** Per kind, what is claimed (a JSON object). */
  readonly claims: Readonly<Record<string, unknown>>;
  /** Per kind, the evidence (a JSON object). */
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly status: ImprovementStatus;
  readonly createdAt?: number;
}

/** Canonical JSON: keys sorted at every level, no whitespace. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** The id of a record's content. */
export function improvementId(
  r: Pick<ImprovementRecord, "improves" | "by" | "kinds" | "claims" | "evidence">,
): string {
  const content = {
    improves: r.improves,
    by: r.by,
    kinds: r.kinds,
    claims: r.claims,
    evidence: r.evidence,
  };
  return bytesToHex(blake3(new TextEncoder().encode(canonicalJson(content))));
}

/**
 * The performance improvement an equivalence link shows, if any: both sides agreed on every input
 * run, both were timed on the same inputs, and one took at most `PERFORMANCE_MARGIN` of the other's
 * time. Undefined otherwise.
 */
export function improvementFromEquivalence(link: EquivalenceLink): ImprovementRecord | undefined {
  const t = link.timing;
  if (link.verdict !== "equivalent" || link.agreed !== link.ran || link.ran === 0) return undefined;
  if (t === undefined || t.inputs <= 0 || t.aMs <= 0 || t.bMs <= 0) return undefined;
  const [slow, fast, slowMs, fastMs] =
    t.aMs <= t.bMs ? [link.b, link.a, t.bMs, t.aMs] : [link.a, link.b, t.aMs, t.bMs];
  if (fastMs > slowMs * PERFORMANCE_MARGIN) return undefined;
  const content = {
    improves: slow,
    by: fast,
    kinds: ["performance"] as ImprovementKind[],
    claims: {
      performance: { form: "measured", inputs: t.inputs, slowerMs: slowMs, fasterMs: fastMs },
    },
    evidence: {
      performance: {
        equivalence: { agreed: link.agreed, ran: link.ran, observedBy: link.observedBy },
        inputs: link.inputs,
      },
    },
  };
  return { id: improvementId(content), ...content, status: "claimed" };
}
