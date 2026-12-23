// SPDX-License-Identifier: Apache-2.0
/**
 * Whether the hooks run (the steward's ruling 1 of 12-23 17:45 on #1667): "a hook that exits 127
 * must never again be silent ... `yakcc stats` can say the hooks did not run in N of your last M
 * sessions".
 *
 * A hook that cannot start records nothing, so a session is counted from outside the hooks: the
 * MCP server, which the agent starts once per session, writes a line when it starts; each hook
 * writes one when it runs, and one when it fails. A session of a project whose MCP server started
 * and in which no hook ran before the next start (or within a day) is one where the hooks did not
 * run. A session in which nothing was asked of the agent counts the same; the count says so.
 *
 * The lines (time, what ran, the project's directory, and a failure's exit code) stay in this
 * file, `runs.log` beside the telemetry files, in every mode; nothing is sent. It is written with
 * `YAKCC_TELEMETRY_DISABLED=1` too (the steward's ruling 3 of 12-23 20:40 on #1667): a user who
 * turned sending off is still told when their hooks do not run.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { resolveTelemetryDir } from "@yakcc/hooks-base/telemetry.js";

export type RunKind = "mcp" | "hook-prompt" | "hook-intercept" | "hook-end";

export interface RunRecord {
  readonly t: number;
  readonly what: RunKind;
  readonly project: string;
  /** Set when a hook ended other than with 0, or threw. */
  readonly failed?: string;
}

export const runsFile = (): string => join(resolveTelemetryDir(), "runs.log");

/** Past this size the file keeps its newer half. */
const MAX_BYTES = 1024 * 1024;

/** Appends one record; never throws (a hook must not fail for its own bookkeeping). */
export function recordRun(rec: RunRecord, file = runsFile()): void {
  try {
    mkdirSync(join(file, ".."), { recursive: true });
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
    if (statSync(file).size > MAX_BYTES) {
      const text = readFileSync(file, "utf8");
      const half = text.slice(text.length / 2);
      writeFileSync(file, half.slice(half.indexOf("\n") + 1));
    }
  } catch {
    // Not recorded: the run itself goes on.
  }
}

export function readRuns(file = runsFile()): RunRecord[] {
  if (!existsSync(file)) return [];
  const out: RunRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line === "") continue;
    try {
      const r = JSON.parse(line) as RunRecord;
      if (typeof r.t === "number" && typeof r.what === "string" && typeof r.project === "string")
        out.push(r);
    } catch {
      // A line cut by a concurrent trim.
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface HookHealth {
  /** Sessions counted: the project's last MCP server starts, at most `last`. */
  readonly sessions: number;
  /** Of those, the sessions in which no hook ran. */
  readonly withoutHooks: number;
  /** Hook runs in the project that failed, in those sessions' span, with the last reason. */
  readonly failures: number;
  readonly lastFailure: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

/** The project's last `last` sessions, and in how many no hook ran. */
export function hookHealth(runs: readonly RunRecord[], project: string, last = 20): HookHealth {
  const mine = runs.filter((r) => r.project === project);
  const starts = mine.filter((r) => r.what === "mcp").map((r) => r.t);
  const counted = starts.slice(-last);
  let withoutHooks = 0;
  for (const t of counted) {
    const next = starts.find((s) => s > t) ?? Number.POSITIVE_INFINITY;
    const end = Math.min(next, t + DAY);
    if (!mine.some((r) => r.what !== "mcp" && r.failed === undefined && r.t >= t && r.t < end))
      withoutHooks++;
  }
  const from = counted[0] ?? Number.POSITIVE_INFINITY;
  const failed = mine.filter((r) => r.failed !== undefined && r.t >= from);
  return {
    sessions: counted.length,
    withoutHooks,
    failures: failed.length,
    lastFailure: failed.at(-1)?.failed ?? null,
  };
}

/** The line `yakcc stats` prints, or null when no session was counted. */
export function hookHealthLine(h: HookHealth, self = "yakcc"): string | null {
  if (h.sessions === 0) return null;
  const s = h.sessions === 1 ? "session" : "sessions";
  const head =
    h.withoutHooks === 0
      ? `Hooks: they ran in ${h.sessions === 1 ? "your last session" : `each of your last ${h.sessions} sessions`} in this project.`
      : `Hooks: the hooks did not run in ${h.withoutHooks} of your last ${h.sessions} ${s} in this project (a session is counted when the MCP server starts; one in which nothing was asked counts too). Run \`${self} init\` to check them.`;
  return h.failures === 0
    ? head
    : `${head} ${h.failures} hook run${h.failures === 1 ? "" : "s"} failed; the last: ${h.lastFailure}.`;
}
