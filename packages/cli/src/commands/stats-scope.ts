// SPDX-License-Identifier: Apache-2.0
/**
 * stats-scope.ts: what `yakcc stats` counts (#2634 item 5, the steward 12-25 13:15). In a project
 * it counts that project, and `--all` counts the machine. A project's sessions are those whose
 * funnel events carry its key (`context.project`, a salted hash of its directory, #2457). The edit
 * hook's telemetry has no project of its own; it records under the same session id, so its files
 * are kept when their session is one of the project's. A reuse is a module or an atom that a yakcc
 * tool handed over (a funnel `fetch` event with `ok`), counted the moment it is recorded.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FunnelEnvelope, findProjectRc, projectKey } from "@yakcc/contracts";

export type StatsScope =
  | { readonly kind: "project"; readonly root: string; readonly key: string | undefined }
  | { readonly kind: "machine" };

/**
 * This install's salt, read and never written: a project no event was recorded for has none to
 * match (the recorder writes the salt with its first event).
 */
function readSalt(telemetryDir: string): string | undefined {
  const file = join(telemetryDir, "project-salt");
  try {
    if (!existsSync(file)) return undefined;
    const s = readFileSync(file, "utf8").trim();
    return /^[0-9a-f]{32}$/.test(s) ? s : undefined;
  } catch {
    return undefined;
  }
}

/** The project `cwd` is in (its `.yakccrc.json`), unless `all`: then, or outside one, the machine. */
export function statsScope(cwd: string, telemetryDir: string, all: boolean): StatsScope {
  if (all) return { kind: "machine" };
  const rc = findProjectRc(cwd);
  if (rc === undefined) return { kind: "machine" };
  const salt = readSalt(telemetryDir);
  let key: string | undefined;
  try {
    key = salt === undefined ? undefined : projectKey(cwd, salt);
  } catch {
    key = undefined;
  }
  return { kind: "project", root: dirname(rc), key };
}

/** The envelopes the scope counts. */
export function inScope(
  envelopes: readonly FunnelEnvelope[],
  scope: StatsScope,
): readonly FunnelEnvelope[] {
  if (scope.kind === "machine") return envelopes;
  if (scope.key === undefined) return [];
  return envelopes.filter((e) => e.context?.project === scope.key);
}

export interface ReuseCount {
  /** Modules and atoms handed over, kept or not. */
  readonly fetched: number;
  /** Of those, how many count as reused: all but the ones the session's end found removed. */
  readonly reused: number;
  /** Of the reused, how many were the project's own code (its id is not recorded). */
  readonly own: number;
  /** The reused public ones by id, most fetched first. */
  readonly modules: readonly { readonly root: string; readonly count: number }[];
  /**
   * Fetched, then removed: the session's end found what the fetch defined gone from the file
   * (#2634 item 10, the steward 12-25 18:45). The project's own appear as `own`, without an id.
   */
  readonly removed: readonly { readonly root: string; readonly count: number }[];
  /** Sessions with any funnel event in scope. */
  readonly sessions: number;
}

const OWN = "\0own";

/**
 * The reuses in these envelopes, from `since` on (inclusive) when given. A fetch counts as reused
 * unless the session's end recorded what it defined as gone (a `kept` event with verdict `gone`
 * for the same root in the same session); a session that has not ended yet has no such event, so
 * its fetches count until it does.
 */
export function reuseCount(envelopes: readonly FunnelEnvelope[], since: number | null): ReuseCount {
  const sessions = new Set<string>();
  // Per session, per root (or OWN): fetches, and fetches the session's end found gone.
  const per = new Map<string, Map<string, { fetched: number; gone: number }>>();
  const slot = (sid: string, key: string) => {
    let m = per.get(sid);
    if (m === undefined) {
      m = new Map();
      per.set(sid, m);
    }
    let c = m.get(key);
    if (c === undefined) {
      c = { fetched: 0, gone: 0 };
      m.set(key, c);
    }
    return c;
  };
  for (const env of envelopes) {
    sessions.add(env.sessionId);
    for (const ev of env.events ?? []) {
      const key = typeof ev.root === "string" ? ev.root : OWN;
      if (ev.kind === "fetch" && ev.ok === true) {
        if (since !== null && ev.t < since) continue;
        slot(env.sessionId, key).fetched += 1;
      } else if (ev.kind === "kept" && ev.verdict === "gone") {
        slot(env.sessionId, key).gone += 1;
      }
    }
  }
  const keptBy = new Map<string, number>();
  const goneBy = new Map<string, number>();
  let fetched = 0;
  for (const m of per.values())
    for (const [key, c] of m) {
      if (c.fetched === 0) continue;
      fetched += c.fetched;
      const gone = Math.min(c.fetched, c.gone);
      if (c.fetched - gone > 0) keptBy.set(key, (keptBy.get(key) ?? 0) + c.fetched - gone);
      if (gone > 0) goneBy.set(key, (goneBy.get(key) ?? 0) + gone);
    }
  const listed = (by: Map<string, number>, own: boolean) =>
    [...by]
      .filter(([k]) => (k === OWN) === own)
      .map(([root, count]) => ({ root: own ? "own" : root, count }))
      .sort((a, b) => b.count - a.count || a.root.localeCompare(b.root));
  const own = keptBy.get(OWN) ?? 0;
  const modules = listed(keptBy, false);
  const removed = [...listed(goneBy, false), ...listed(goneBy, true)];
  const reused = own + modules.reduce((n, m) => n + m.count, 0);
  return { fetched, reused, own, modules, removed, sessions: sessions.size };
}

/** The session ids the scope's envelopes belong to: the edit hook's files are kept by these. */
export function sessionIds(envelopes: readonly FunnelEnvelope[]): ReadonlySet<string> {
  return new Set(envelopes.map((e) => e.sessionId));
}
