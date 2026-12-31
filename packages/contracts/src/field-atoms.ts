// SPDX-License-Identifier: Apache-2.0
/**
 * field-atoms.ts — which registry roots sessions found, fetched and kept (#2457, #2793).
 *
 * @decision DEC-FIELD-ATOM-USE-001
 * @title A root's use is counted in sessions, and "kept" is what it is ranked by
 * @status accepted
 * @rationale
 *   The owner's question (2026-12-31): which atoms are most commonly discovered and used. The
 *   funnel already names the root on a search that decided it, on a fetch and on the end-of-session
 *   `kept` event, so the count needs no new field.
 *   - The unit is the session: a root fetched five times in one session was needed once. Each
 *     count is the number of distinct sessions the root appears in.
 *   - A root is ranked by the sessions that kept it (in the final code and called), then by how
 *     many projects those were in: a fetch that was thrown away is not use.
 *   - Holdout sessions are left out: yakcc did not run in them.
 *   - A root shaved from the user's own code carries no id on the wire (`own: true`), so it is
 *     counted in one line, never by name.
 *   - Project types come from the experiment's tags (`context.projectType`, #2793 P4) and are
 *     absent in ordinary use.
 */
import { HOLDOUT_ARM } from "./arms.js";
import type { FunnelEnvelope } from "./field-feedback.js";

/** One root's use over the envelopes read. Every count is of distinct sessions. */
export interface AtomUse {
  /** The root's public id, `<package>@<version>/<file>#<name>`. */
  readonly root: string;
  /** Sessions where a search decided `reuse` on it. */
  readonly decided: number;
  /** Sessions where a fetch wrote it. */
  readonly fetched: number;
  /** Sessions that ended with it in the code and called. */
  readonly kept: number;
  /** Of those, sessions where its text was unchanged. */
  readonly keptUnchanged: number;
  /** Sessions that fetched it and ended without it. */
  readonly removed: number;
  /** Distinct projects among the sessions that kept it. */
  readonly projects: number;
  /** Distinct project types among the sessions that kept it (the experiment's tag). */
  readonly projectTypes: readonly string[];
}

export interface AtomUseReport {
  /** Sessions read, the holdout left out. */
  readonly sessions: number;
  /** Roots by sessions that kept them, then projects, then fetches, then id. */
  readonly atoms: readonly AtomUse[];
  /** Roots shaved from the user's own code: counted, never named. */
  readonly own: { readonly fetched: number; readonly kept: number };
}

interface Tally {
  readonly decided: Set<string>;
  readonly fetched: Set<string>;
  readonly kept: Set<string>;
  readonly keptUnchanged: Set<string>;
  readonly gone: Set<string>;
  readonly projects: Set<string>;
  readonly projectTypes: Set<string>;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** Which roots the sessions in these envelopes decided on, fetched and kept. */
export function atomUseReport(envelopes: Iterable<FunnelEnvelope>): AtomUseReport {
  const tallies = new Map<string, Tally>();
  const sessions = new Set<string>();
  const ownFetched = new Set<string>();
  const ownKept = new Set<string>();
  const tallyOf = (root: string): Tally => {
    let t = tallies.get(root);
    if (t === undefined) {
      t = {
        decided: new Set(),
        fetched: new Set(),
        kept: new Set(),
        keptUnchanged: new Set(),
        gone: new Set(),
        projects: new Set(),
        projectTypes: new Set(),
      };
      tallies.set(root, t);
    }
    return t;
  };
  for (const envelope of envelopes) {
    if (envelope.context.arm === HOLDOUT_ARM) continue;
    const session = envelope.sessionId;
    sessions.add(session);
    for (const event of envelope.events) {
      const e = event as unknown as Record<string, unknown>;
      const root = str(e.root);
      if (event.kind === "search") {
        if (root !== undefined && e.decision === "reuse") tallyOf(root).decided.add(session);
      } else if (event.kind === "fetch") {
        if (e.ok !== true) continue;
        if (e.own === true) ownFetched.add(session);
        else if (root !== undefined) tallyOf(root).fetched.add(session);
      } else if (event.kind === "kept") {
        const stays = e.verdict !== "gone" && e.called === true;
        if (e.own === true) {
          if (stays) ownKept.add(session);
          continue;
        }
        if (root === undefined) continue;
        const t = tallyOf(root);
        if (!stays) {
          t.gone.add(session);
          continue;
        }
        t.kept.add(session);
        if (e.verdict === "unchanged") t.keptUnchanged.add(session);
        if (envelope.context.project !== undefined) t.projects.add(envelope.context.project);
        if (envelope.context.projectType !== undefined) {
          t.projectTypes.add(envelope.context.projectType);
        }
      }
    }
  }
  const atoms: AtomUse[] = [...tallies].map(([root, t]) => ({
    root,
    decided: t.decided.size,
    fetched: t.fetched.size,
    kept: t.kept.size,
    keptUnchanged: t.keptUnchanged.size,
    // A session that kept it at one point and lost it at another ended without it only if it is
    // not among the kept.
    removed: [...t.gone].filter((s) => !t.kept.has(s)).length,
    projects: t.projects.size,
    projectTypes: [...t.projectTypes].sort(),
  }));
  atoms.sort(
    (a, b) =>
      b.kept - a.kept ||
      b.projects - a.projects ||
      b.fetched - a.fetched ||
      (a.root < b.root ? -1 : a.root > b.root ? 1 : 0),
  );
  return {
    sessions: sessions.size,
    atoms,
    own: { fetched: ownFetched.size, kept: ownKept.size },
  };
}
