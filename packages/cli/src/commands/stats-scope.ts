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
  /** Modules and atoms handed over. */
  readonly fetched: number;
  /** Of those, how many were the project's own code (its id is not recorded). */
  readonly own: number;
  /** The public ones by id, most fetched first. */
  readonly modules: readonly { readonly root: string; readonly count: number }[];
  /** Sessions with any funnel event in scope. */
  readonly sessions: number;
}

/** The reuses in these envelopes, from `since` on (inclusive) when given. */
export function reuseCount(envelopes: readonly FunnelEnvelope[], since: number | null): ReuseCount {
  const byRoot = new Map<string, number>();
  let fetched = 0;
  let own = 0;
  const sessions = new Set<string>();
  for (const env of envelopes) {
    sessions.add(env.sessionId);
    for (const ev of env.events ?? []) {
      if (ev.kind !== "fetch" || ev.ok !== true) continue;
      if (since !== null && ev.t < since) continue;
      fetched += 1;
      if (typeof ev.root === "string") byRoot.set(ev.root, (byRoot.get(ev.root) ?? 0) + 1);
      else own += 1;
    }
  }
  const modules = [...byRoot]
    .map(([root, count]) => ({ root, count }))
    .sort((a, b) => b.count - a.count || a.root.localeCompare(b.root));
  return { fetched, own, modules, sessions: sessions.size };
}

/** The session ids the scope's envelopes belong to: the edit hook's files are kept by these. */
export function sessionIds(envelopes: readonly FunnelEnvelope[]): ReadonlySet<string> {
  return new Set(envelopes.map((e) => e.sessionId));
}
