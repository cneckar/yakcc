// SPDX-License-Identifier: Apache-2.0
/**
 * field-report.ts — what public use spends with yakcc and without (#2457, #2035).
 *
 * @decision DEC-FIELD-SPEND-REPORT-001
 * @title The field's one number is total spend with yakcc over total spend without, per session
 * @status accepted
 * @rationale
 *   What matters is the whole bill across every size of task, not a rate per size (the owner,
 *   2026-12-23): a large task that halves outweighs a thousand small ones that cost a third more.
 *   So the report sums dollars over all sessions of each side and divides, scaled by the session
 *   counts, and never averages per-session or per-size ratios.
 *   - The two sides are the sessions yakcc ran in and the holdout (`HOLDOUT_ARM`, about one
 *     session in ten, chosen by a hash of the session id), so both see the same projects and work.
 *   - Dollars are the collector's, from `sessionDollars` and its price table: the same function a
 *     benchmark's rows go through (`scripts/spend-report.mjs`), so lab and field are one path.
 *   - The interval is a bootstrap over projects when every session names one (sessions of one
 *     project are not independent), otherwise over sessions.
 *   - A session is counted once, by its last `session.end`. One with no usage, or a model the
 *     table does not price, is counted and reported as uncovered, never priced by guess.
 *   - The same ratio is given per model, CLI version and rules revision, each from sessions of
 *     both sides in that slice only, and beside the collector's dollars the client's own total
 *     where it states one, so a stale price table shows.
 */
import { HOLDOUT_ARM, HOLDOUT_SHARE } from "./arms.js";
import type { FunnelEnvelope } from "./field-feedback.js";
import { type SessionSpend, type SpendRatio, sessionDollars, spendRatio } from "./session-spend.js";

/** One session as the report reads it. */
export interface FieldSession {
  readonly sessionId: string;
  /** `holdout`, or `yakcc` for every other arm. */
  readonly side: "yakcc" | "holdout";
  readonly arm?: string;
  readonly project?: string;
  readonly model?: string;
  readonly cliVersion: string;
  readonly promptRevision?: string;
  /** Undefined when the session has no usage or its model has no price. */
  readonly dollars?: number;
  readonly clientCost?: number;
  readonly usageKnown: boolean;
  readonly longContextUnpriced: boolean;
  readonly fetchedKept: number;
  readonly fetchedRemoved: number;
  readonly linesWritten: number;
}

export interface FieldSide {
  readonly sessions: number;
  /** Sessions with a price: the ones the ratio is taken over. */
  readonly priced: number;
  readonly noUsage: number;
  readonly unpricedModel: number;
  readonly dollars: number;
  readonly linesWritten: number;
}

export interface FieldSlice {
  readonly key: string;
  readonly ratio: SpendRatio;
}

export interface FieldSpendReport {
  readonly sessions: number;
  readonly yakcc: FieldSide;
  readonly holdout: FieldSide;
  /** Holdout sessions over all sessions, beside the share the client is built with. */
  readonly holdoutShare: { readonly observed: number | null; readonly configured: number };
  /** Total spend with yakcc over total spend without, per session. Below 1, yakcc saves. */
  readonly ratio: SpendRatio;
  readonly byModel: readonly FieldSlice[];
  readonly byCliVersion: readonly FieldSlice[];
  readonly byPromptRevision: readonly FieldSlice[];
  /** Over sessions that state both: the collector's dollars over the client's own total. */
  readonly clientCostCheck: {
    readonly sessions: number;
    readonly collector: number;
    readonly client: number;
    readonly ratio: number | null;
  };
  /** Sessions with a long request from a model with no long-context rate: their price is a floor. */
  readonly longContextUnpriced: number;
  /** Of the yakcc side: sessions that kept a fetched module, and fetches kept and removed. */
  readonly reuse: {
    readonly sessionsKeeping: number;
    readonly fetchedKept: number;
    readonly fetchedRemoved: number;
  };
}

const num = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/** The sessions a set of envelopes holds: one per session id, from its last `session.end`. */
export function fieldSessions(envelopes: Iterable<FunnelEnvelope>): FieldSession[] {
  const last = new Map<string, { at: number; session: FieldSession }>();
  for (const envelope of envelopes) {
    for (const event of envelope.events) {
      if (event.kind !== "session.end") continue;
      const e = event as unknown as Partial<SessionSpend> & Record<string, unknown>;
      const at = num(event.t) || envelope.emittedAt;
      const seen = last.get(envelope.sessionId);
      if (seen !== undefined && seen.at > at) continue;
      const usageKnown = e.usageKnown === true;
      const model = typeof e.model === "string" ? e.model : envelope.context.model;
      const dollars = sessionDollars({ ...e, usageKnown, model } as SessionSpend);
      const arm = envelope.context.arm;
      last.set(envelope.sessionId, {
        at,
        session: {
          sessionId: envelope.sessionId,
          side: arm === HOLDOUT_ARM ? "holdout" : "yakcc",
          ...(arm !== undefined ? { arm } : {}),
          ...(envelope.context.project !== undefined ? { project: envelope.context.project } : {}),
          ...(model !== undefined ? { model } : {}),
          cliVersion: envelope.source.cliVersion,
          ...(envelope.context.promptRevision !== undefined
            ? { promptRevision: envelope.context.promptRevision }
            : {}),
          ...(dollars !== undefined ? { dollars } : {}),
          ...(typeof e.clientCost === "number" ? { clientCost: e.clientCost } : {}),
          usageKnown,
          longContextUnpriced: e.longContextUnpriced === true,
          fetchedKept: num(e.fetchedKept),
          fetchedRemoved: num(e.fetchedRemoved),
          linesWritten: num(e.linesWritten),
        },
      });
    }
  }
  return [...last.values()].map((v) => v.session);
}

function sideOf(sessions: readonly FieldSession[]): FieldSide {
  const priced = sessions.filter((s) => s.dollars !== undefined);
  return {
    sessions: sessions.length,
    priced: priced.length,
    noUsage: sessions.filter((s) => !s.usageKnown).length,
    unpricedModel: sessions.filter((s) => s.usageKnown && s.dollars === undefined).length,
    dollars: priced.reduce((t, s) => t + (s.dollars as number), 0),
    linesWritten: sessions.reduce((t, s) => t + s.linesWritten, 0),
  };
}

function ratioOf(
  sessions: readonly FieldSession[],
  opts: { readonly resamples?: number; readonly seed?: number },
): SpendRatio {
  const priced = sessions.filter((s) => s.dollars !== undefined);
  const byProject = priced.length > 0 && priced.every((s) => s.project !== undefined);
  const points = (side: FieldSession["side"]) =>
    priced
      .filter((s) => s.side === side)
      .map((s) => ({
        dollars: s.dollars as number,
        ...(byProject ? { group: s.project as string } : {}),
      }));
  return spendRatio(points("yakcc"), points("holdout"), opts);
}

function slices(
  sessions: readonly FieldSession[],
  keyOf: (s: FieldSession) => string | undefined,
  opts: { readonly resamples?: number; readonly seed?: number },
): FieldSlice[] {
  const groups = new Map<string, FieldSession[]>();
  for (const s of sessions) {
    const key = keyOf(s) ?? "(not stated)";
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [s]);
    else list.push(s);
  }
  return [...groups.entries()]
    .map(([key, list]) => ({ key, ratio: ratioOf(list, opts) }))
    .sort(
      (a, b) =>
        b.ratio.sessions[0] + b.ratio.sessions[1] - (a.ratio.sessions[0] + a.ratio.sessions[1]) ||
        (a.key < b.key ? -1 : 1),
    );
}

/** The spend report over the field's envelopes: see DEC-FIELD-SPEND-REPORT-001 above. */
export function fieldSpendReport(
  envelopes: Iterable<FunnelEnvelope>,
  opts: { readonly resamples?: number; readonly seed?: number } = {},
): FieldSpendReport {
  const sessions = fieldSessions(envelopes);
  const yakcc = sessions.filter((s) => s.side === "yakcc");
  const holdout = sessions.filter((s) => s.side === "holdout");
  const both = sessions.filter((s) => s.dollars !== undefined && s.clientCost !== undefined);
  const collector = both.reduce((t, s) => t + (s.dollars as number), 0);
  const client = both.reduce((t, s) => t + (s.clientCost as number), 0);
  return {
    sessions: sessions.length,
    yakcc: sideOf(yakcc),
    holdout: sideOf(holdout),
    holdoutShare: {
      observed: sessions.length === 0 ? null : holdout.length / sessions.length,
      configured: HOLDOUT_SHARE,
    },
    ratio: ratioOf(sessions, opts),
    byModel: slices(sessions, (s) => s.model, opts),
    byCliVersion: slices(sessions, (s) => s.cliVersion, opts),
    byPromptRevision: slices(sessions, (s) => s.promptRevision, opts),
    clientCostCheck: {
      sessions: both.length,
      collector,
      client,
      ratio: client === 0 ? null : collector / client,
    },
    longContextUnpriced: sessions.filter((s) => s.longContextUnpriced).length,
    reuse: {
      sessionsKeeping: yakcc.filter((s) => s.fetchedKept > 0).length,
      fetchedKept: yakcc.reduce((t, s) => t + s.fetchedKept, 0),
      fetchedRemoved: yakcc.reduce((t, s) => t + s.fetchedRemoved, 0),
    },
  };
}
