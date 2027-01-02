// SPDX-License-Identifier: Apache-2.0
/**
 * stats-sessions.ts: what plain `yakcc stats` prints (#2960 row 8, the steward's ruling for 0.9.0):
 * the reuse funnel of the sessions in scope, per session and in total, with automated runs apart.
 *
 * Per session: lookups by decision (reuse / ambiguous / none / other), successful fetches, the
 * session end's kept verdicts (kept: unchanged or changed; removed: gone), holds (the reuse gate's
 * denials, `gate.held`), and overrides of a recommendation (below). The counts come from
 * `funnelReport` in @yakcc/contracts, the computation `stats --funnel` and the lab suites use;
 * only the overrides and the removed verdicts are counted here, since the report does not carry
 * them per session.
 *
 * An override is a lookup that decided `reuse` of one root followed, in the same request, by a
 * successful fetch of another root (`otherRoot`), or by the model's `said` about a candidate
 * (`saidAgainst`: yakcc_feedback objecting to what was shown). A request is the events' `request`
 * id, or, where an emitter gives none, a search and the events after it until the next search,
 * as north-stars.ts groups them.
 *
 * Automated runs (`automatedWhy`): a session whose context carries a benchmark runner's tag
 * (`projectType`, `agent` or `experiment`, set from YAKCC_PROJECT_TYPE, YAKCC_AGENT and
 * YAKCC_EXPERIMENT, #2793 P4), or whose MCP client is the ship gate's (`yakcc-ship-gate`). In
 * normal use none of these is set. The experiment arm alone does not mark a run: one real session
 * in ten is held out (`holdout`), and a project may name an arm in `.yakccrc.json`.
 */

import {
  type FunnelEnvelope,
  type FunnelEvent,
  type FunnelSession,
  type SessionContext,
  funnelReport,
  sessionsFromEnvelopes,
} from "@yakcc/contracts";

/** The MCP client name the ship gate gives at `initialize` (bench/ship-gate/gate.mjs). */
export const SHIP_GATE_CLIENT = "yakcc-ship-gate";

/** Why a session is an automated run, or undefined for a session someone worked in. */
export function automatedWhy(context: SessionContext): string | undefined {
  const tags = (["experiment", "agent", "projectType"] as const)
    .filter((k) => typeof context[k] === "string" && context[k] !== "")
    .map((k) => `${k}=${context[k]}`);
  if (tags.length > 0) return tags.join(" ");
  if (context.client?.name === SHIP_GATE_CLIENT) return `client=${SHIP_GATE_CLIENT}`;
  return undefined;
}

export interface FunnelCounts {
  readonly lookups: {
    readonly total: number;
    readonly reuse: number;
    readonly ambiguous: number;
    readonly none: number;
    readonly other: number;
  };
  /** Successful fetches, the project's own included. */
  readonly fetched: number;
  /** The session end's verdicts on fetched modules: still there (unchanged or changed), or gone. */
  readonly kept: number;
  readonly removed: number;
  /** Writes the reuse gate held. */
  readonly held: number;
  readonly overrides: { readonly otherRoot: number; readonly saidAgainst: number };
}

export interface SessionFunnelRow extends FunnelCounts {
  readonly sessionId: string;
  /** The day (UTC) of the session's first event. */
  readonly date: string | null;
  /** Set for an automated run: what marks it. */
  readonly automated?: string;
}

export interface SessionFunnel {
  /** Sessions someone worked in, oldest first; the totals count these only. */
  readonly sessions: readonly SessionFunnelRow[];
  readonly total: FunnelCounts & { readonly sessions: number };
  /** Automated runs, apart and in no total above. */
  readonly automated: {
    readonly sessions: readonly SessionFunnelRow[];
    readonly total: FunnelCounts & { readonly sessions: number };
  };
}

const ZERO: FunnelCounts = {
  lookups: { total: 0, reuse: 0, ambiguous: 0, none: 0, other: 0 },
  fetched: 0,
  kept: 0,
  removed: 0,
  held: 0,
  overrides: { otherRoot: 0, saidAgainst: 0 },
};

const keyOf = (e: FunnelEvent): string | undefined =>
  e.own === true ? "own" : typeof e.root === "string" ? e.root : undefined;

/** Overrides of a recommendation and removed verdicts: what the report does not carry. */
function overridesOf(events: readonly FunnelEvent[]): {
  otherRoot: number;
  saidAgainst: number;
  removed: number;
} {
  let otherRoot = 0;
  let saidAgainst = 0;
  let removed = 0;
  // Per request: the root its last `reuse` decision named ("" when it named none).
  const named = new Map<string, string>();
  let implicit = 0;
  let current = "i:0";
  for (const e of events) {
    if (e.kind === "kept") {
      if (e.verdict === "gone") removed++;
      continue;
    }
    let req: string;
    if (typeof e.request === "string" && e.request !== "") req = `r:${e.request}`;
    else {
      if (e.kind === "search") current = `i:${++implicit}`;
      req = current;
    }
    if (e.kind === "search") {
      if (e.decision === "reuse") named.set(req, keyOf(e) ?? "");
      else if (e.decision !== "building") named.delete(req);
    } else if (e.kind === "fetch" && e.ok === true) {
      const n = named.get(req);
      const k = keyOf(e);
      if (n !== undefined && n !== "" && k !== undefined && k !== n) otherRoot++;
    } else if (e.kind === "said" && e.about === "candidate" && named.has(req)) {
      saidAgainst++;
    }
  }
  return { otherRoot, saidAgainst, removed };
}

function countsOf(s: FunnelSession): FunnelCounts {
  const r = funnelReport([s]);
  const d = r.codes.decisions;
  const total = r.counts.search ?? 0;
  const reuse = d.reuse ?? 0;
  const ambiguous = d.ambiguous ?? 0;
  const none = d.none ?? 0;
  const o = overridesOf(s.events);
  return {
    lookups: { total, reuse, ambiguous, none, other: total - reuse - ambiguous - none },
    fetched: (r.metrics["reuse.fetched-per-session"]?.num ?? 0) + r.own.fetched,
    kept: (r.metrics["reuse.kept-per-session"]?.num ?? 0) + r.own.kept,
    removed: o.removed,
    held: Object.values(r.codes.gateHeld).reduce((a, b) => a + b, 0),
    overrides: { otherRoot: o.otherRoot, saidAgainst: o.saidAgainst },
  };
}

function sum(rows: readonly FunnelCounts[]): FunnelCounts & { sessions: number } {
  const t = {
    lookups: { ...ZERO.lookups },
    fetched: 0,
    kept: 0,
    removed: 0,
    held: 0,
    overrides: { ...ZERO.overrides },
  };
  for (const r of rows) {
    for (const k of ["total", "reuse", "ambiguous", "none", "other"] as const)
      t.lookups[k] += r.lookups[k];
    t.fetched += r.fetched;
    t.kept += r.kept;
    t.removed += r.removed;
    t.held += r.held;
    t.overrides.otherRoot += r.overrides.otherRoot;
    t.overrides.saidAgainst += r.overrides.saidAgainst;
  }
  return { ...t, sessions: rows.length };
}

/** The funnel of these envelopes per session, from `since` on (inclusive) when given. */
export function sessionFunnel(
  envelopes: readonly FunnelEnvelope[],
  since: number | null,
): SessionFunnel {
  const rows: SessionFunnelRow[] = [];
  for (const s of sessionsFromEnvelopes(envelopes)) {
    const events = since === null ? s.events : s.events.filter((e) => e.t >= since);
    if (events.length === 0) continue;
    const first = events[0]?.t;
    const why = automatedWhy(s.context);
    rows.push({
      sessionId: s.sessionId,
      date: typeof first === "number" ? new Date(first).toISOString().slice(0, 10) : null,
      ...countsOf({ ...s, events }),
      ...(why !== undefined ? { automated: why } : {}),
    });
  }
  rows.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  const worked = rows.filter((r) => r.automated === undefined);
  const automated = rows.filter((r) => r.automated !== undefined);
  return {
    sessions: worked,
    total: sum(worked),
    automated: { sessions: automated, total: sum(automated) },
  };
}

/** The most sessions listed one by one; the totals count them all. */
export const LISTED_SESSIONS = 20;

const HEAD = `${"session".padEnd(10)} ${"date".padEnd(10)} ${"lookups".padStart(7)} ${"reuse".padStart(5)} ${"ambig".padStart(5)} ${"none".padStart(5)} ${"other".padStart(5)} ${"fetched".padStart(7)} ${"kept".padStart(5)} ${"removed".padStart(7)} ${"held".padStart(5)} ${"overrides".padStart(9)}`;

function line(label: string, date: string, c: FunnelCounts): string {
  const n = (v: number, w: number) => String(v).padStart(w);
  return `${label.padEnd(10)} ${date.padEnd(10)} ${n(c.lookups.total, 7)} ${n(c.lookups.reuse, 5)} ${n(c.lookups.ambiguous, 5)} ${n(c.lookups.none, 5)} ${n(c.lookups.other, 5)} ${n(c.fetched, 7)} ${n(c.kept, 5)} ${n(c.removed, 7)} ${n(c.held, 5)} ${n(c.overrides.otherRoot + c.overrides.saidAgainst, 9)}`;
}

function table(
  rows: readonly SessionFunnelRow[],
  total: FunnelCounts & { sessions: number },
  out: (s: string) => void,
  withWhy: boolean,
): void {
  out(`  ${HEAD}`);
  const shown = rows.slice(-LISTED_SESSIONS);
  if (shown.length < rows.length)
    out(`  (${rows.length - shown.length} earlier session(s) not listed; counted in the total)`);
  for (const r of shown)
    out(
      `  ${line(r.sessionId.slice(0, 8), r.date ?? "?", r)}${withWhy && r.automated !== undefined ? `  ${r.automated}` : ""}`,
    );
  out(`  ${line("total", `${total.sessions} sess.`, total)}`);
}

/** The funnel as the default view prints it. */
export function printSessionFunnel(f: SessionFunnel, out: (s: string) => void): void {
  out("REUSE FUNNEL, BY SESSION");
  if (f.sessions.length === 0) out("  No session recorded a funnel event.");
  else {
    table(f.sessions, f.total, out, false);
    const o = f.total.overrides;
    out("");
    out(
      `  Lookups: ${f.total.lookups.total} (reuse ${f.total.lookups.reuse}, ambiguous ${f.total.lookups.ambiguous}, none ${f.total.lookups.none}, other ${f.total.lookups.other}). Fetched: ${f.total.fetched}. Kept at the session's end: ${f.total.kept}, removed: ${f.total.removed}. Held by the reuse gate: ${f.total.held}.`,
    );
    out(
      `  Overrides of a recommendation: ${o.otherRoot + o.saidAgainst} (another root fetched after a reuse decision: ${o.otherRoot}; the model said against a candidate: ${o.saidAgainst}).`,
    );
  }
  out("");
  if (f.automated.sessions.length > 0) {
    out("AUTOMATED RUNS (benchmark tags or the ship gate's client; in no total above)");
    table(f.automated.sessions, f.automated.total, out, true);
    out("");
  }
}
