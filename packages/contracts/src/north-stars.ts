// SPDX-License-Identifier: Apache-2.0
/**
 * The north stars as ratios over funnel events (DEC-FIELD-FEEDBACK-001, #2032): each defined once,
 * here, and computed by this code for a lab benchmark (B18, B22, B3) and for the field
 * (`yakcc stats --funnel`, a collector's weekly report). A lab figure and a field figure with the
 * same id are the same computation over the same kinds of event.
 *
 * A ratio is a numerator and a denominator, with its value; the value is null when nothing was
 * counted under it (a denominator of 0), or when no event in the set can say it (a metric over
 * `kept` events where no client recorded any). A null is never read as a zero.
 *
 * Requests: an event's `request` groups the events of one user request. Where an emitter gives
 * none, each `search` opens a request in its session, and the events after it (fetch, none, said)
 * belong to it until the next search. `kept` events are counted per settled fetch, not per
 * request: they are recorded at the session's end, by whichever of the SessionEnd hook and the MCP
 * server's close settles the fetch first (#2031), and the hook's events need not carry the MCP
 * server's session id.
 */

import type { FunnelEnvelope, FunnelEvent, SessionContext } from "./field-feedback.js";

/** One session's events and who was at work. */
export interface FunnelSession {
  readonly sessionId: string;
  readonly context: SessionContext;
  readonly events: readonly FunnelEvent[];
}

/** The north stars of #2027's table. */
export const NORTH_STARS = [
  "adopt",
  "cheaper",
  "less-code",
  "attack-surface",
  "reuse",
  "statement",
] as const;
export type NorthStar = (typeof NORTH_STARS)[number];

/**
 * A share (a numerator counted among its denominator, between 0 and 1) or a mean (a sum over a
 * count). Drift is judged differently for each (see `drift`).
 */
export type RatioKind = "share" | "mean";

export interface Ratio {
  readonly num: number;
  readonly den: number;
  /** num / den; null when den is 0 or when the events cannot say it (`missing`). */
  readonly value: number | null;
  /** Why the value is null though counted: the event kind no client in the set recorded. */
  readonly missing?: string;
}

export interface MetricDefinition {
  readonly id: string;
  readonly star: NorthStar;
  readonly kind: RatioKind;
  /** What it counts, in one sentence. */
  readonly label: string;
  /** The lab suite whose figure is the same computation, when one is. */
  readonly lab?: string;
}

/** Every metric, in the order a report lists them. Ids are never reused with a new meaning. */
export const METRICS: readonly MetricDefinition[] = [
  {
    id: "adopt.error-sessions",
    star: "adopt",
    kind: "share",
    label: "sessions with a yakcc tool error, of sessions that called a search or fetch tool",
    lab: "B18 mechanics",
  },
  {
    id: "adopt.error-calls",
    star: "adopt",
    kind: "share",
    label: "tool errors, of search and fetch calls",
  },
  {
    id: "cheaper.fetched-per-request",
    star: "cheaper",
    kind: "share",
    label: "requests with a successful fetch, of requests with a search",
    lab: "B18 H3",
  },
  {
    id: "cheaper.kept-per-fetch",
    star: "cheaper",
    kind: "share",
    label:
      "fetched modules still in the code at the session's end (unchanged or changed), of fetches settled",
  },
  {
    id: "cheaper.none-per-search",
    star: "cheaper",
    kind: "share",
    label: "searches that ended in NONE, of searches",
  },
  // What yakcc costs a session where it has nothing to offer (#2957, the steward 06:30 UTC 01-02):
  // "it slowed this build down", read from data.
  {
    id: "cheaper.holds-per-session",
    star: "cheaper",
    kind: "mean",
    label: "writes the reuse gate held, per session",
  },
  {
    id: "cheaper.none-lookups-per-session",
    star: "cheaper",
    kind: "mean",
    label: "searches answered none, per session",
  },
  {
    id: "cheaper.overhead-seconds-per-session",
    star: "cheaper",
    kind: "mean",
    label:
      "seconds per session spent on searches answered none and on held writes (from each hold to the session's next event)",
  },
  {
    id: "less-code.closure-decided",
    star: "less-code",
    kind: "mean",
    label: "closure size of a module decided for reuse, per search that decided one",
    lab: "B22 fit",
  },
  {
    id: "less-code.lines-under-none",
    star: "less-code",
    kind: "mean",
    label: "lines written under a NONE, per NONE that gave its lines",
  },
  {
    id: "less-code.ambiguous-per-search",
    star: "less-code",
    kind: "share",
    label: "searches whose decision was ambiguous, of searches",
  },
  {
    id: "attack-surface.effects-over-allowed",
    star: "attack-surface",
    kind: "share",
    label: "kept modules whose effects exceed what their spec allowed, of kept modules",
    lab: "B9",
  },
  {
    id: "reuse.decided-per-search",
    star: "reuse",
    kind: "share",
    label: "searches that decided a module for reuse, of searches",
    lab: "B22 stage 2",
  },
  {
    id: "reuse.fetched-per-session",
    star: "reuse",
    kind: "mean",
    label: "successful fetches per session",
    lab: "B3",
  },
  {
    id: "reuse.kept-per-session",
    star: "reuse",
    kind: "mean",
    label: "modules kept per session",
  },
  {
    id: "statement.examples-per-search",
    star: "statement",
    kind: "share",
    label: "searches that gave examples, of searches",
    lab: "B22 stage 2",
  },
  {
    id: "statement.searches-per-request",
    star: "statement",
    kind: "mean",
    label: "searches per request with a search",
    lab: "B22 stage 3",
  },
  {
    id: "statement.refused-per-spec",
    star: "statement",
    kind: "share",
    label: "searches with a spec answered ambiguous or refused (error), of searches with a spec",
  },
];

/** The north stars of a set of sessions, with counts and the codes that explain them. */
export interface FunnelReport {
  readonly sessions: number;
  readonly events: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly metrics: Readonly<Record<string, Ratio>>;
  /** Why NONE, what was said, why the gate held, how searches decided: code → count. */
  readonly codes: {
    readonly noneReasons: Readonly<Record<string, number>>;
    readonly said: Readonly<Record<string, number>>;
    readonly gateHeld: Readonly<Record<string, number>>;
    readonly decisions: Readonly<Record<string, number>>;
    readonly toolErrors: Readonly<Record<string, number>>;
  };
  /**
   * The project's own roots, counted here and in no reuse rate (the steward's ruling 3, #1667
   * 12-23 14:40: a self-fetch is not reuse): searches that decided one, successful fetches of one,
   * and settled fetches of one still in the code at the end (`ownKept`).
   */
  readonly own: { readonly decided: number; readonly fetched: number; readonly kept: number };
}

/** Group envelopes into sessions: events in time order, context merged in order received. */
export function sessionsFromEnvelopes(envelopes: readonly FunnelEnvelope[]): FunnelSession[] {
  const by = new Map<string, { context: SessionContext; events: FunnelEvent[] }>();
  for (const e of envelopes) {
    const s = by.get(e.sessionId);
    if (s === undefined) by.set(e.sessionId, { context: { ...e.context }, events: [...e.events] });
    else {
      s.context = { ...s.context, ...e.context };
      s.events.push(...e.events);
    }
  }
  return [...by.entries()].map(([sessionId, s]) => ({
    sessionId,
    context: s.context,
    events: [...s.events].sort((a, b) => a.t - b.t),
  }));
}

/** The events of sessions kept to a time window: [since, until) in ms since the epoch. */
export function withinWindow(
  sessions: readonly FunnelSession[],
  since?: number,
  until?: number,
): FunnelSession[] {
  return sessions
    .map((s) => ({
      ...s,
      events: s.events.filter(
        (e) => (since === undefined || e.t >= since) && (until === undefined || e.t < until),
      ),
    }))
    .filter((s) => s.events.length > 0);
}

/** A segment of the field: what a north star is read per, so drift shows. */
export type Segment = "model" | "client" | "prompt" | "arm";
export const SEGMENTS: readonly Segment[] = ["model", "client", "prompt", "arm"];

/** A session's value of a segment; "unknown" when its context does not say. */
export function segmentOf(context: SessionContext, by: Segment): string {
  switch (by) {
    case "model":
      return context.model ?? "unknown";
    case "client":
      return context.client === undefined
        ? "unknown"
        : `${context.client.name}${context.client.version !== undefined ? `@${context.client.version}` : ""}`;
    case "prompt":
      return context.promptRevision ?? "unknown";
    case "arm":
      return context.arm ?? "none";
  }
}

const ratio = (num: number, den: number, missing?: string): Ratio =>
  missing !== undefined
    ? { num, den, value: null, missing }
    : { num, den, value: den === 0 ? null : num / den };

const bump = (m: Record<string, number>, k: unknown): void => {
  const key = typeof k === "string" && k !== "" ? k : "unknown";
  m[key] = (m[key] ?? 0) + 1;
};

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** The north stars of these sessions. */
export function funnelReport(sessions: readonly FunnelSession[]): FunnelReport {
  const counts: Record<string, number> = {};
  const noneReasons: Record<string, number> = {};
  const said: Record<string, number> = {};
  const gateHeld: Record<string, number> = {};
  const decisions: Record<string, number> = {};
  const toolErrors: Record<string, number> = {};

  let events = 0;
  let calls = 0;
  let errors = 0;
  let callingSessions = 0;
  let errorSessions = 0;
  let searches = 0;
  let noneDecided = 0;
  let ambiguous = 0;
  let decided = 0;
  let closureSum = 0;
  let closureCount = 0;
  let withExamples = 0;
  let withSpec = 0;
  let specRefused = 0;
  let noneLines = 0;
  let noneLinesCount = 0;
  let fetchedOk = 0;
  let keptEvents = 0;
  let kept = 0;
  // The project's own roots (`own: true`): reported beside, never in a reuse rate.
  let ownDecided = 0;
  let ownFetched = 0;
  let ownKept = 0;
  let requestsSearched = 0;
  let requestsFetched = 0;
  // Whether any session recorded a kind at all: a metric over a kind no client emits is null.
  let anyKept = false;

  let holds = 0;
  let overheadMs = 0;
  for (const s of sessions) {
    // A hold's cost runs until the session's next event: the turn the agent spent on it.
    let heldAt: number | undefined;
    let sessionCalls = 0;
    let sessionErrors = 0;
    // Requests of this session: id → what happened in it.
    const requests = new Map<string, { searched: boolean; fetched: boolean }>();
    let implicit = 0;
    let current: string | undefined;
    const requestOf = (e: FunnelEvent): string => {
      if (typeof e.request === "string" && e.request !== "") return `r:${e.request}`;
      if (e.kind === "search") current = `i:${++implicit}`;
      return current ?? "i:0";
    };
    const req = (id: string) => {
      let r = requests.get(id);
      if (r === undefined) {
        r = { searched: false, fetched: false };
        requests.set(id, r);
      }
      return r;
    };

    for (const e of s.events) {
      events++;
      bump(counts, e.kind);
      if (heldAt !== undefined && typeof e.t === "number" && e.t >= heldAt) {
        overheadMs += e.t - heldAt;
        heldAt = undefined;
      }
      const r = req(e.kind === "kept" ? "kept" : requestOf(e));
      switch (e.kind) {
        case "search": {
          // A lookup answered "the index is being built" searched nothing: counted as its own
          // outcome, outside every per-search rate (the steward, #1667 12-28 13:40).
          if (e.decision === "building") {
            bump(decisions, e.decision);
            break;
          }
          searches++;
          sessionCalls++;
          r.searched = true;
          bump(decisions, e.decision);
          if (e.decision === "none") {
            noneDecided++;
            overheadMs += num(e.ms) ?? 0;
          }
          if (e.decision === "ambiguous") ambiguous++;
          if (e.decision === "reuse" && e.own === true) ownDecided++;
          else if (e.decision === "reuse") {
            decided++;
            const c = num(e.closure);
            if (c !== undefined) {
              closureSum += c;
              closureCount++;
            }
          }
          if ((num(e.examples) ?? 0) > 0) withExamples++;
          if (e.spec === true) {
            withSpec++;
            if (e.decision === "ambiguous" || e.decision === "error") specRefused++;
          }
          break;
        }
        case "fetch":
          sessionCalls++;
          if (e.ok === true && e.own === true) ownFetched++;
          else if (e.ok === true) {
            fetchedOk++;
            r.fetched = true;
          }
          break;
        case "tool.error":
          sessionErrors++;
          bump(toolErrors, e.code);
          break;
        case "none": {
          bump(noneReasons, e.reason);
          const l = num(e.lines);
          if (l !== undefined) {
            noneLines += l;
            noneLinesCount++;
          }
          break;
        }
        case "said":
          bump(said, `${String(e.about ?? "unknown")}:${String(e.code ?? "unknown")}`);
          break;
        case "gate.held":
          bump(gateHeld, e.why);
          holds++;
          if (typeof e.t === "number") heldAt = e.t;
          break;
        case "kept":
          anyKept = true;
          if (e.own === true) {
            if (e.verdict === "unchanged" || e.verdict === "changed") ownKept++;
            break;
          }
          keptEvents++;
          if (e.verdict === "unchanged" || e.verdict === "changed") {
            kept++;
          }
          break;
        default:
          break;
      }
    }
    calls += sessionCalls;
    errors += sessionErrors;
    if (sessionCalls > 0) callingSessions++;
    if (sessionCalls > 0 && sessionErrors > 0) errorSessions++;
    for (const r of requests.values()) {
      if (!r.searched) continue;
      requestsSearched++;
      if (r.fetched) requestsFetched++;
    }
  }

  const noKept = anyKept ? undefined : "kept";
  const metrics: Record<string, Ratio> = {
    "adopt.error-sessions": ratio(errorSessions, callingSessions),
    "adopt.error-calls": ratio(errors, calls),
    "cheaper.fetched-per-request": ratio(requestsFetched, requestsSearched),
    "cheaper.kept-per-fetch": ratio(kept, keptEvents, noKept),
    "cheaper.none-per-search": ratio(noneDecided, searches),
    "cheaper.holds-per-session": ratio(holds, sessions.length),
    "cheaper.none-lookups-per-session": ratio(noneDecided, sessions.length),
    "cheaper.overhead-seconds-per-session": ratio(overheadMs / 1000, sessions.length),
    "less-code.closure-decided": ratio(closureSum, closureCount),
    "less-code.lines-under-none": ratio(noneLines, noneLinesCount),
    "less-code.ambiguous-per-search": ratio(ambiguous, searches),
    // No event carries a kept module's effects or its spec's allowed effects yet: said, not guessed.
    "attack-surface.effects-over-allowed": ratio(0, keptEvents, "kept.effects"),
    "reuse.decided-per-search": ratio(decided, searches),
    "reuse.fetched-per-session": ratio(fetchedOk, sessions.length),
    "reuse.kept-per-session": ratio(kept, sessions.length, noKept),
    "statement.examples-per-search": ratio(withExamples, searches),
    "statement.searches-per-request": ratio(searches, requestsSearched),
    "statement.refused-per-spec": ratio(specRefused, withSpec),
  };
  return {
    sessions: sessions.length,
    events,
    counts,
    metrics,
    codes: { noneReasons, said, gateHeld, decisions, toolErrors },
    own: { decided: ownDecided, fetched: ownFetched, kept: ownKept },
  };
}

/** The report per value of a segment, the largest segment first. */
export function funnelReportBy(
  sessions: readonly FunnelSession[],
  by: Segment,
): { readonly segment: string; readonly report: FunnelReport }[] {
  const groups = new Map<string, FunnelSession[]>();
  for (const s of sessions) {
    const k = segmentOf(s.context, by);
    const g = groups.get(k);
    if (g === undefined) groups.set(k, [s]);
    else g.push(s);
  }
  return [...groups.entries()]
    .map(([segment, ss]) => ({ segment, report: funnelReport(ss) }))
    .sort((a, b) => b.report.sessions - a.report.sessions || a.segment.localeCompare(b.segment));
}

/**
 * The drift rule (docs/FIELD-REPORT.md): a change in a metric between two windows is called drift
 * only when it is larger than the lab's run-to-run spread for that metric (`floor`, the least
 * change that counts: for a share, a difference in the share; for a mean, a fraction of the
 * earlier window's mean) and, for a share, larger than two standard errors of the difference, with
 * at least `minCount` counted under each window's denominator. Otherwise it is "within" (no
 * drift) or "too-few" (not enough counted to say). A null value on either side says nothing.
 */
/**
 * The least change in each metric that is called drift: the lab's run-to-run spread for it, where
 * a lab suite has measured one (`measured: true`, with the run it came from). Until then a stated
 * default holds, 0.05 of a share or 10% of a mean, and a report says it is a default.
 */
export interface DriftFloor {
  readonly floor: number;
  readonly measured: boolean;
  readonly source: string;
}

export const DEFAULT_FLOORS: Readonly<Record<RatioKind, number>> = { share: 0.05, mean: 0.1 };

/**
 * Where the lab floors come from: B18, three runs of one configuration (r2030ctla–c: Haiku,
 * revision 8, the same build and module index, 39 sessions each), each metric's range across the
 * runs, from `bench/B18-claude-code-session/harness/floors.mjs` (results/lab-floors.json). A
 * share's floor is a difference in the share; a mean's is a fraction of the runs' average. Three
 * runs give a rough range, and a share's test also takes two standard errors when larger.
 */
const B18_FLOORS_SOURCE = "B18 r2030ctla-c (3 runs, 39 sessions each), range";

/**
 * Floors measured in the lab, by metric id. A metric not listed (no spread measured, or none
 * across the runs) takes its kind's default.
 */
export const LAB_FLOORS: Readonly<Record<string, DriftFloor>> = Object.fromEntries(
  Object.entries({
    "adopt.error-sessions": 0.0256,
    "adopt.error-calls": 0.0217,
    "cheaper.fetched-per-request": 0.1933,
    "cheaper.kept-per-fetch": 0.028,
    "cheaper.none-per-search": 0.1975,
    "less-code.closure-decided": 0.269,
    "less-code.lines-under-none": 0.0711,
    "reuse.decided-per-search": 0.1849,
    "reuse.fetched-per-session": 0.1348,
    "reuse.kept-per-session": 0.1059,
  }).map(([id, floor]) => [id, { floor, measured: true, source: B18_FLOORS_SOURCE }]),
);

export function floorOf(id: string): DriftFloor {
  const lab = LAB_FLOORS[id];
  if (lab !== undefined) return lab;
  const kind = METRICS.find((m) => m.id === id)?.kind ?? "share";
  return { floor: DEFAULT_FLOORS[kind], measured: false, source: `default for a ${kind}` };
}

export type DriftVerdict = "drift" | "within" | "too-few" | "no-value";

export interface DriftResult {
  readonly verdict: DriftVerdict;
  /** current − previous; null when either is null. */
  readonly delta: number | null;
  /** The least change called drift here: the floor, or two standard errors when larger. */
  readonly threshold: number | null;
}

export function drift(
  previous: Ratio,
  current: Ratio,
  kind: RatioKind,
  floor: number,
  minCount = 30,
): DriftResult {
  if (previous.value === null || current.value === null)
    return { verdict: "no-value", delta: null, threshold: null };
  const delta = current.value - previous.value;
  if (previous.den < minCount || current.den < minCount)
    return { verdict: "too-few", delta, threshold: null };
  // A share's floor is a difference in the share; a mean's is a fraction of the earlier mean.
  let threshold = kind === "mean" ? floor * Math.abs(previous.value) : floor;
  if (kind === "share") {
    const p1 = previous.value;
    const p2 = current.value;
    const se = Math.sqrt((p1 * (1 - p1)) / previous.den + (p2 * (1 - p2)) / current.den);
    threshold = Math.max(floor, 2 * se);
  }
  return { verdict: Math.abs(delta) > threshold ? "drift" : "within", delta, threshold };
}

/** How an arm's metric stands against the baseline arm's over the same window (#2034). */
export type ArmVerdict = "differs" | "within" | "too-few" | "no-value";

export interface ArmMetric {
  readonly verdict: ArmVerdict;
  /** arm − baseline; null when either is null. */
  readonly delta: number | null;
  /** The least difference called `differs`: the floor, or two standard errors when larger. */
  readonly threshold: number | null;
  readonly floor: number;
  readonly floorMeasured: boolean;
}

export interface ArmComparison {
  readonly arm: string;
  readonly report: FunnelReport;
  readonly metrics: Readonly<Record<string, ArmMetric>>;
}

export interface ArmsReport {
  readonly baseline: string;
  readonly baselineReport: FunnelReport;
  /** Every other arm, the largest first. */
  readonly arms: readonly ArmComparison[];
  /** Sessions in no arm (local and airgapped projects, older clients): left out of the comparison. */
  readonly unassigned: number;
}

/**
 * Each arm against the baseline arm over the same sessions, metric by metric, by the drift rule
 * (docs/FIELD-REPORT.md): a difference counts only when at least `minCount` were counted on each
 * side, it is larger than the lab's run-to-run spread for the metric, and, for a share, larger than
 * two standard errors. Sessions in no arm are not in any experiment and are left out.
 */
export function compareArms(
  sessions: readonly FunnelSession[],
  baseline = "default",
  minCount = 30,
): ArmsReport {
  const groups = new Map<string, FunnelSession[]>();
  let unassigned = 0;
  for (const s of sessions) {
    const arm = s.context.arm;
    if (arm === undefined || arm === "") {
      unassigned++;
      continue;
    }
    const g = groups.get(arm);
    if (g === undefined) groups.set(arm, [s]);
    else g.push(s);
  }
  const baselineReport = funnelReport(groups.get(baseline) ?? []);
  const arms = [...groups.entries()]
    .filter(([arm]) => arm !== baseline)
    .map(([arm, ss]) => {
      const report = funnelReport(ss);
      const metrics = Object.fromEntries(
        METRICS.map((m) => {
          const f = floorOf(m.id);
          const b = baselineReport.metrics[m.id];
          const a = report.metrics[m.id];
          const d =
            b !== undefined && a !== undefined
              ? drift(b, a, m.kind, f.floor, minCount)
              : { verdict: "no-value" as const, delta: null, threshold: null };
          const verdict: ArmVerdict = d.verdict === "drift" ? "differs" : d.verdict;
          return [
            m.id,
            {
              verdict,
              delta: d.delta,
              threshold: d.threshold,
              floor: f.floor,
              floorMeasured: f.measured,
            },
          ];
        }),
      );
      return { arm, report, metrics };
    })
    .sort((x, y) => y.report.sessions - x.report.sessions || x.arm.localeCompare(y.arm));
  return { baseline, baselineReport, arms, unassigned };
}
