// SPDX-License-Identifier: Apache-2.0
/**
 * What happened in a Claude Code session, as the hooks and the MCP server saw it (#2957).
 *
 * @decision DEC-HOOK-SESSION-EVENTS-001
 * @title The reuse gate and contribution read per-session state, not transcript text
 * @status accepted (#2957, the steward's ruling of 01-02)
 * @rationale
 *   The gate read the transcript whose path the hook is given. Inside a subagent that is the main
 *   session's, so a subagent's lookups and the gate's denials of its writes were never seen, and
 *   the limit of two denials never let it go; a line merely quoting the gate's words counted as a
 *   denial; contribution paired a lookup with the writes after it in the main transcript only.
 *   Claude Code gives the hook `session_id` and stdio MCP servers `CLAUDE_CODE_SESSION_ID`, the same
 *   id for every agent of the session (its env-vars documentation; checked on 2.1.358, #2957). So
 *   the prompt hook, the MCP server and the edit hook each append what they did to one file per
 *   session, and the gate and contribution decide from it, whichever agent acted.
 *
 *   The file is append-only JSON lines, one event per line, written with a single append each, so
 *   the MCP server and the hooks never overwrite each other. It lives beside the session state
 *   (`~/.yakcc/sessions/<session>.events.jsonl`, YAKCC_SESSIONS_DIR).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./session-state.js";

/** The prompt hook showed module cards for the person's request: a new gate starts here. */
export interface CardsEvent {
  readonly e: "cards";
  readonly at: number;
  /** The ids the cards name. */
  readonly ids: readonly string[];
  /**
   * False when the request was searched and no card was near enough to show (the card floor,
   * DEC-MCP-PROMPT-CARD-FLOOR-001): a new request with no gate, so an earlier request's cards
   * no longer hold its writes.
   */
  readonly shown?: false;
}

/** A search the MCP server answered: yakcc_lookup, or yakcc_find_modules. */
export interface LookupEvent {
  readonly e: "lookup";
  readonly at: number;
  readonly tool: "yakcc_lookup" | "yakcc_find_modules";
  /** Claude Code's id for the call (`_meta["claudecode/toolUseId"]`). */
  readonly toolUseId?: string;
  /** A lookup with examples, or a find_modules with a need-spec: a search that runs candidates. */
  readonly bySpec: boolean;
  /** The call's examples, as given. */
  readonly examples?: readonly unknown[];
  /** The module it decided to reuse, when it decided one with no caveat. */
  readonly decided?: string;
  /** Whether it answered `none`. */
  readonly none: boolean;
  /** The candidate ids its answer names. */
  readonly candidates: readonly string[];
}

/** A module fetched with yakcc_get_module. */
export interface FetchEvent {
  readonly e: "fetch";
  readonly at: number;
  readonly id?: string;
  readonly into?: string;
}

/** The reuse gate denied a write. */
export interface DeniedEvent {
  readonly e: "denied";
  readonly at: number;
  readonly agent?: string;
  readonly file?: string;
  /** Whether the denial was for a module a search decided (revision 6c). */
  readonly decided?: boolean;
}

/** A code write the edit hook let through, kept for contribution (global projects only). */
export interface WriteEvent {
  readonly e: "write";
  readonly at: number;
  readonly agent?: string;
  readonly file: string;
  /** The texts written: a Write's content, an Edit's new string, each of a MultiEdit's. */
  readonly texts: readonly string[];
}

/**
 * A code file the edit hook let a write to through (#2960 row 2), in every project: a later
 * request's cards do not hold a write to it again. The file's path only, never its text.
 */
export interface ReleasedEvent {
  readonly e: "released";
  readonly at: number;
  readonly file: string;
}

export type SessionEvent =
  | CardsEvent
  | LookupEvent
  | FetchEvent
  | DeniedEvent
  | WriteEvent
  | ReleasedEvent;

/** The session's events file. The id is made safe for a file name, as the session state's is. */
export function sessionEventsFile(sessionId: string, dir: string = sessionsDir()): string {
  return join(dir, `${sessionId.replace(/[^\w.-]/g, "_")}.events.jsonl`);
}

/** The session id a process of the session knows: the hook payload's, else the environment's. */
export function eventsSessionId(
  payloadSessionId: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  for (const id of [payloadSessionId, env.CLAUDE_CODE_SESSION_ID])
    if (typeof id === "string" && id.trim() !== "") return id;
  return undefined;
}

/** Appends one event. A failure to write is never the caller's failure. */
export function appendSessionEvent(
  sessionId: string,
  event: SessionEvent,
  dir: string = sessionsDir(),
): void {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(sessionEventsFile(sessionId, dir), `${JSON.stringify(event)}\n`);
  } catch {
    // The gate falls back to the transcript when there is no state.
  }
}

/** The session's events in order, or undefined when the session has none. */
export function readSessionEvents(
  sessionId: string,
  dir: string = sessionsDir(),
): SessionEvent[] | undefined {
  const file = sessionEventsFile(sessionId, dir);
  if (!existsSync(file)) return undefined;
  const out: SessionEvent[] = [];
  try {
    for (const line of readFileSync(file, "utf-8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const e = JSON.parse(line) as SessionEvent;
        if (e !== null && typeof e === "object" && typeof e.e === "string") out.push(e);
      } catch {
        // A torn line (a process killed mid-append) is skipped.
      }
    }
  } catch {
    return undefined;
  }
  return out;
}

/** The candidate ids an answer names: its cards' `id:` lines, else its JSON's `id` fields. */
export function answerCandidateIds(answer: string): string[] {
  const ids = [...answer.matchAll(/^\s*id: (\S+)$/gm)].map((m) => m[1] as string);
  if (ids.length === 0)
    for (const m of answer.matchAll(/"id":\s*"([^"]+#[^"]+)"/g)) ids.push(m[1] as string);
  return [...new Set(ids)];
}

/**
 * The event for one search, from its call and its answer's text, read as the gate reads a
 * transcript: a decision with a caveat is the model's to weigh, so it decides nothing here.
 */
export function lookupEvent(
  tool: "yakcc_lookup" | "yakcc_find_modules",
  args: Record<string, unknown>,
  text: string,
  toolUseId?: string,
  at: number = Date.now(),
): LookupEvent {
  const examples = Array.isArray(args.examples) ? (args.examples as unknown[]) : undefined;
  const bySpec =
    tool === "yakcc_lookup"
      ? examples !== undefined && examples.length > 0
      : typeof args.spec === "object" && args.spec !== null;
  let decided: string | undefined;
  const looked = /^Decision — reuse (\S+):/.exec(text);
  if (looked !== null) {
    if (!(text.split("\n")[0] ?? "").includes(" Caveat: ")) decided = looked[1];
  } else {
    try {
      const res = JSON.parse(text) as { decision?: unknown; id?: unknown; caveat?: unknown };
      if (res.decision === "reuse" && typeof res.id === "string" && res.caveat === undefined)
        decided = res.id;
    } catch {
      // Not the tool's JSON: the search looked, and decided nothing the gate can read.
    }
  }
  return {
    e: "lookup",
    at,
    tool,
    ...(toolUseId !== undefined ? { toolUseId } : {}),
    bySpec,
    ...(examples !== undefined ? { examples } : {}),
    ...(decided !== undefined ? { decided } : {}),
    none: /Decision — none\b|"decision":\s*"none"/.test(text),
    candidates: answerCandidateIds(text),
  };
}
