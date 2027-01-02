// SPDX-License-Identifier: Apache-2.0
/**
 * The reuse gate's own count of its denials (#1667, steward 06:20 UTC 01-02).
 *
 * The gate counted its denials by reading them back from the transcript. Inside a subagent the
 * hook is given the main session's transcript, where the subagent's denials never appear, so the
 * count stayed at 0 and REUSE_GATE_MAX_DENIALS never let the subagent go. The hook now also counts
 * them itself, per request (the gate's start line, which is unique to the request), across every
 * agent, in a file beside the session's state. Only the latest request is kept.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./session-state.js";

const fileOf = (sessionId: string, dir: string): string =>
  join(dir, `${sessionId.replace(/[^\w.-]/g, "_")}.gate.json`);
const keyOf = (start: string): string => createHash("sha256").update(start).digest("hex");

/** The gate's denials so far for the request that `start` (the gate's start line) began. */
export function gateDenials(sessionId: string, start: string, dir: string = sessionsDir()): number {
  try {
    const raw = JSON.parse(readFileSync(fileOf(sessionId, dir), "utf-8")) as {
      key?: unknown;
      denials?: unknown;
    };
    return raw.key === keyOf(start) && typeof raw.denials === "number" ? raw.denials : 0;
  } catch {
    return 0;
  }
}

/** Counts one more denial for that request. A failure to write is not the gate's to report. */
export function recordGateDenial(
  sessionId: string,
  start: string,
  dir: string = sessionsDir(),
): void {
  const denials = gateDenials(sessionId, start, dir) + 1;
  try {
    mkdirSync(dir, { recursive: true });
    const file = fileOf(sessionId, dir);
    writeFileSync(`${file}.tmp`, JSON.stringify({ key: keyOf(start), denials }));
    renameSync(`${file}.tmp`, file);
  } catch {
    // The transcript's count still holds for a single agent.
  }
}
