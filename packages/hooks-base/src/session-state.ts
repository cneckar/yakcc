// SPDX-License-Identifier: Apache-2.0
/**
 * A session's hook state on disk (#1654): `~/.yakcc/sessions/<id>.json`.
 *
 * @decision DEC-HOOK-SESSION-STATE-001
 * @title Layers 4 and 5 and the hook's own flags persist per session between hook processes
 * @status accepted (#1654)
 * @rationale
 *   The IDE starts a new process for every hook call, and Layer 4 (descent tracking) and Layer 5
 *   (drift detection) kept their state in process memory, so neither ever saw a second event.
 *   The hook loads the session's state before its work and saves it after. A missing or corrupt
 *   file is an empty session; a write that fails is lost state, never a failed hook.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type DescentRecord, exportDescentState, importDescentState } from "./descent-tracker.js";
import { type EventSnapshot, exportDriftState, importDriftState } from "./drift-detector.js";
import { getEnforcementConfig } from "./enforcement-config.js";

/** What a session file holds. */
export interface SessionState {
  readonly version: 1;
  readonly descent: Readonly<Record<string, DescentRecord>>;
  readonly drift: readonly EventSnapshot[];
  /** Whether the hook already advised this session to search before writing. */
  readonly advisedUnsearched: boolean;
  /** Messages the hook gave the model this session. */
  readonly advisories: number;
}

const EMPTY: SessionState = {
  version: 1,
  descent: {},
  drift: [],
  advisedUnsearched: false,
  advisories: 0,
};

/** The directory of session files: YAKCC_SESSIONS_DIR, else ~/.yakcc/sessions. */
export function sessionsDir(): string {
  return process.env.YAKCC_SESSIONS_DIR ?? join(homedir(), ".yakcc", "sessions");
}

const fileOf = (sessionId: string, dir: string): string =>
  join(dir, `${sessionId.replace(/[^\w.-]/g, "_")}.json`);

/** Load a session's state into Layers 4 and 5, and return it. */
export function loadSessionState(sessionId: string, dir: string = sessionsDir()): SessionState {
  let state = EMPTY;
  try {
    const raw = JSON.parse(readFileSync(fileOf(sessionId, dir), "utf-8")) as Partial<SessionState>;
    if (raw.version === 1)
      state = {
        version: 1,
        descent: raw.descent ?? {},
        drift: Array.isArray(raw.drift) ? raw.drift : [],
        advisedUnsearched: raw.advisedUnsearched === true,
        advisories: typeof raw.advisories === "number" ? raw.advisories : 0,
      };
  } catch {
    // No file yet, or one that does not parse: an empty session.
  }
  importDescentState(state.descent);
  importDriftState(sessionId, state.drift, getEnforcementConfig().layer5.rollingWindow);
  return state;
}

/** Save Layers 4 and 5 and the given flags as the session's state. Never throws. */
export function saveSessionState(
  sessionId: string,
  flags: Pick<SessionState, "advisedUnsearched" | "advisories">,
  dir: string = sessionsDir(),
): void {
  const state: SessionState = {
    version: 1,
    descent: exportDescentState(),
    drift: exportDriftState(sessionId),
    advisedUnsearched: flags.advisedUnsearched,
    advisories: flags.advisories,
  };
  try {
    mkdirSync(dir, { recursive: true });
    // Write then rename: a concurrent reader sees the old file or the new one, never half of one.
    const path = fileOf(sessionId, dir);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), "utf-8");
    renameSync(tmp, path);
  } catch {
    // Lost state, never a failed hook.
  }
}
