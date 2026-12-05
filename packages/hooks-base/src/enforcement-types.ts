// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-HOOK-ENF-ENVELOPES-001
// title: Single-source-of-truth envelope shapes for Layers 1–5
// status: decided (wi-579-hook-enforcement S1)
// rationale:
//   All enforcement layers (1–5) share discriminated-union envelopes defined here.
//   Layers consume each other via these types — never via duplicated string constants
//   or sibling-module reaches. Adding a new layer is an additive edit to this file
//   per Sacred Practice 12: no breaking shape change for existing consumers.
//
//   All envelopes carry a discriminant `layer` field so multiplexed telemetry
//   can route them without a second type predicate.
//
//   Cross-reference: plans/wi-579-hook-enforcement-architecture.md §5.1

// ---------------------------------------------------------------------------
// Layer 1 — intent specificity gate
// ---------------------------------------------------------------------------

/**
 * Reasons a Layer 1 intent-specificity check can produce a REJECT verdict.
 *
 * Multiple reasons may apply simultaneously (e.g. single_word implies both
 * too_short and the word itself being on the stop-word list).
 *
 * @decision DEC-HOOK-ENF-LAYER1-INTENT-SPECIFICITY-001
 */
export type IntentRejectReason =
  | "too_short" // word count < MIN_WORDS (4)
  | "too_long" // word count > MAX_WORDS (20)
  | "stop_word_present" // a token matched the STOP_WORDS set
  | "no_action_verb" // no token matched the ACTION_VERBS allowlist
  | "no_io_specifics" // advisory only — does NOT reject on its own (raises score)
  | "meta_word_present" // a token matched the META_WORDS set
  | "single_word"; // wordCount === 1 (always reject regardless of word)

/**
 * Layer 1 REJECT envelope: the intent was too broad and the registry query
 * was refused. Callers must NOT proceed to query the registry when they
 * receive this envelope.
 */
export interface IntentRejectEnvelope {
  readonly layer: 1;
  readonly status: "intent_too_broad";
  /** All reject reasons that applied (at least one when status = intent_too_broad). */
  readonly reasons: readonly IntentRejectReason[];
  /**
   * Forcing-function text surface to the LLM.
   * References docs/system-prompts/yakcc-discovery.md as the authoritative source
   * for the descent-and-compose discipline (Layer 0, PR #580).
   */
  readonly suggestion: string;
}

/**
 * Layer 1 ACCEPT envelope: the intent passed the specificity gate. The
 * registry query may proceed.
 *
 * score is telemetry-only (0..1). Layer 5 (drift detection) aggregates
 * it in a rolling window; the accept/reject decision itself is binary.
 */
export interface IntentAcceptEnvelope {
  readonly layer: 1;
  readonly status: "ok";
  /** Specificity score 0..1 — telemetry only; does not affect accept/reject. */
  readonly score: number;
}

/** Discriminated union result of scoreIntentSpecificity(). */
export type IntentSpecificityResult = IntentAcceptEnvelope | IntentRejectEnvelope;

// ---------------------------------------------------------------------------
// Layer 2 — result-set size enforcement (wi-590-s2-layer2)
// ---------------------------------------------------------------------------

/**
 * Layer 2 ACCEPT envelope: result-set size is within configured bounds.
 *
 * @decision DEC-HOOK-ENF-LAYER2-RESULT-SET-SIZE-001
 */
export interface ResultSetAcceptEnvelope {
  readonly layer: 2;
  readonly status: "ok";
  /**
   * Number of candidates in the "confident" band (combinedScore >= confidentThreshold).
   * Zero when no candidates meet the threshold.
   */
  readonly confidentCount: number;
  /**
   * Total number of candidates evaluated (all score bands).
   */
  readonly totalCount: number;
}

/**
 * Reasons a Layer 2 result-set size check can produce a REJECT verdict.
 *
 * @decision DEC-HOOK-ENF-LAYER2-RESULT-SET-SIZE-001
 */
export type ResultSetRejectReason =
  | "too_many_confident" // confidentCount > maxConfident
  | "too_many_overall";  // totalCount > maxOverall

/**
 * Layer 2 REJECT envelope: the result set was too large.
 *
 * When this envelope is returned, callers MUST NOT use the candidates as a
 * direct match — the result set is ambiguous. The intent should be decomposed
 * or narrowed before resubmitting.
 *
 * @decision DEC-HOOK-ENF-LAYER2-RESULT-SET-SIZE-001
 */
export interface ResultSetRejectEnvelope {
  readonly layer: 2;
  readonly status: "result_set_too_large";
  /** All reject reasons that applied (at least one when status = result_set_too_large). */
  readonly reasons: readonly ResultSetRejectReason[];
  /**
   * Number of candidates in the confident band at time of rejection.
   */
  readonly confidentCount: number;
  /**
   * Total number of candidates at time of rejection.
   */
  readonly totalCount: number;
  /**
   * Thresholds that were violated (for telemetry / debugging).
   */
  readonly maxConfident: number;
  readonly maxOverall: number;
  /**
   * Forcing-function suggestion surfaced to the LLM.
   */
  readonly suggestion: string;
}

/** Discriminated union result of scoreResultSetSize(). */
export type ResultSetSizeResult = ResultSetAcceptEnvelope | ResultSetRejectEnvelope;

// ---------------------------------------------------------------------------
// Layer 3 — atom-size ratio enforcement (wi-591-s3-layer3)
// ---------------------------------------------------------------------------

/**
 * Layer 3 ACCEPT envelope: the atom-to-need ratio is within configured bounds,
 * OR the atom's complexity is below the minFloor and was bypassed.
 *
 * @decision DEC-HOOK-ENF-LAYER3-ATOM-SIZE-RATIO-001
 */
export interface AtomSizeAcceptEnvelope {
  readonly layer: 3;
  readonly status: "ok";
  /** Computed atomComplexity proxy value. */
  readonly atomComplexity: number;
  /** Computed needComplexity proxy value. */
  readonly needComplexity: number;
  /** Actual ratio (atomComplexity / needComplexity). */
  readonly ratio: number;
  /**
   * True when the atom's complexity was below minFloor and the ratio check
   * was bypassed entirely. False when the check ran and passed.
   */
  readonly bypassed: boolean;
}

/**
 * Layer 3 REJECT envelope: the atom's complexity far exceeds the immediate
 * call-site need.
 *
 * When this envelope is returned, substitute.ts MUST NOT call renderSubstitution.
 * The suggestion text is surfaced to the LLM as a forcing-function message.
 *
 * @decision DEC-HOOK-ENF-LAYER3-ATOM-SIZE-RATIO-001
 */
export interface AtomSizeRejectEnvelope {
  readonly layer: 3;
  readonly status: "atom-size-too-large";
  /** Computed atomComplexity proxy value at time of rejection. */
  readonly atomComplexity: number;
  /** Computed needComplexity proxy value at time of rejection. */
  readonly needComplexity: number;
  /** Actual ratio (atomComplexity / needComplexity). */
  readonly ratio: number;
  /** Configured threshold that was exceeded. */
  readonly ratioThreshold: number;
  /** Forcing-function text surfaced to the LLM. */
  readonly suggestion: string;
}

/** Discriminated union result of enforceAtomSizeRatio(). */
export type AtomSizeRatioResult = AtomSizeAcceptEnvelope | AtomSizeRejectEnvelope;

// ---------------------------------------------------------------------------
// Layer 4 — descent-depth tracking (advisory warning, non-blocking; wi-592-s4-layer4)
// ---------------------------------------------------------------------------

/**
 * Advisory warning attached to a SubstitutionResult when Layer 4 detects that
 * a substitution was attempted with fewer prior misses than minDepth, AND the
 * binding intent does not match any shallowAllowPattern.
 *
 * This is NON-BLOCKING: the substitution still proceeds. The warning is an
 * advisory signal for observability and future enforcement escalation.
 *
 * @decision DEC-HOOK-ENF-LAYER4-DESCENT-TRACKING-001
 * title: Layer 4 advisory warning — non-blocking descent depth signal
 * status: decided (wi-592-s4-layer4)
 * rationale:
 *   Layer 4 is spec'd as advisory (plan §5.5, acceptance notes). A warning is
 *   attached to SubstitutionResult but does not cause a reject path. This keeps
 *   Layer 4 observability-safe: operators can measure the warning rate before
 *   deciding to escalate to blocking in a future layer. The warning carries
 *   the binding key, actual depth, required min depth, and the intent so
 *   downstream telemetry can aggregate per-binding descent behaviour.
 */
export interface DescentBypassWarning {
  readonly layer: 4;
  readonly status: "descent-bypass-warning";
  /** The binding key (packageName::binding) that triggered the warning. */
  readonly bindingKey: string;
  /** The observed miss count at the time of substitution (descent depth). */
  readonly observedDepth: number;
  /** The configured minDepth threshold that was not met. */
  readonly minDepth: number;
  /** The intent string that was checked against shallowAllowPatterns. */
  readonly intent: string;
  /**
   * Advisory suggestion text for telemetry and future LLM-facing surfaces.
   * Not surfaced to the LLM in Layer 4 (advisory only).
   */
  readonly suggestion: string;
}

// ---------------------------------------------------------------------------
// Layer 5 — telemetry-driven drift detection (wi-593-s5-layer5)
// ---------------------------------------------------------------------------

/**
 * Discriminant identifying which dimension triggered the drift alert.
 *
 * Each value corresponds to one of the five Layer 5 threshold dimensions:
 *   - "specificity_floor": mean L1 specificity score fell below specificityFloor.
 *   - "descent_bypass_rate": fraction of descent-bypass-warning events exceeded descentBypassMax.
 *   - "result_set_median": median candidateCount over the window exceeded resultSetMedianMax.
 *   - "ratio_median": median atom/need ratio over the window exceeded ratioMedianMax.
 *
 * Multiple dimensions may be violated in the same window — the alert reports the
 * first violation encountered in the order above, plus all triggered dimensions
 * in the `triggeredDimensions` array.
 *
 * @decision DEC-HOOK-ENF-LAYER5-DRIFT-DETECTION-001
 */
export type DriftMetric =
  | "specificity_floor"
  | "descent_bypass_rate"
  | "result_set_median"
  | "ratio_median";

/**
 * Metrics computed from the rolling window at the time of a drift check.
 *
 * All fields are present regardless of whether an alert fires.
 * Callers can use this for debugging and offline analysis.
 *
 * @decision DEC-HOOK-ENF-LAYER5-DRIFT-DETECTION-001
 */
export interface DriftWindowMetrics {
  /** Number of events currently in the rolling window (capped at rollingWindow). */
  readonly windowSize: number;
  /** Mean L1 specificity score across events that carry a score (NaN when none). */
  readonly meanSpecificityScore: number;
  /** Fraction of events with outcome === "descent-bypass-warning" (0..1). */
  readonly descentBypassRate: number;
  /** Median candidateCount across all events in the window. */
  readonly medianResultSetSize: number;
  /** Median atom/need ratio across events that carry a ratio (NaN when none). */
  readonly medianAtomRatio: number;
  /** Dimensions that crossed their configured threshold (empty = no alert). */
  readonly triggeredDimensions: readonly DriftMetric[];
}

/**
 * Layer 5 ACCEPT envelope: the rolling window metrics are within all thresholds.
 *
 * @decision DEC-HOOK-ENF-LAYER5-DRIFT-DETECTION-001
 */
export interface DriftAcceptEnvelope {
  readonly layer: 5;
  readonly status: "ok";
  readonly metrics: DriftWindowMetrics;
}

/**
 * Layer 5 ALERT envelope: one or more rolling-window metrics crossed a threshold.
 *
 * When this envelope is returned, captureTelemetry emits an additional event
 * with outcome="drift-alert" (additive — does not block the original event).
 * The driftMetric field carries the primary triggered dimension.
 *
 * @decision DEC-HOOK-ENF-LAYER5-DRIFT-DETECTION-001
 */
export interface DriftAlertEnvelope {
  readonly layer: 5;
  readonly status: "drift_alert";
  /**
   * Primary triggered dimension (first violation in the canonical check order:
   * specificity_floor → descent_bypass_rate → result_set_median → ratio_median).
   */
  readonly driftMetric: DriftMetric;
  /** Full metrics at the time of the alert (all dimensions, including non-triggering ones). */
  readonly metrics: DriftWindowMetrics;
  /** Advisory text for telemetry and future LLM-facing surfaces. */
  readonly suggestion: string;
}

/** Discriminated union result of checkDrift(). */
export type DriftResult = DriftAcceptEnvelope | DriftAlertEnvelope;
