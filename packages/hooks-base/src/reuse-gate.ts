// SPDX-License-Identifier: Apache-2.0
/**
 * The reuse gate (#1822): when yakcc showed modules for the request, a code write waits until the
 * model has fetched one or said why none fits.
 *
 * @decision DEC-HOOK-REUSE-GATE-001
 * @title Use the shaved modules whenever one is available; writing instead is an explicit choice
 * @status accepted (#1822)
 * @rationale
 *   Advice alone was not enough. In real Claude Code sessions (B18, #1806) the prompt hook showed
 *   candidates with every request and ranked the target in the top 3 for 9 of 13 tasks, yet the
 *   model fetched one in 4 of 30 large and medium sessions (10 of 30 after #1811). It wrote code
 *   the registry already held. The project owner's direction: the shaved modules are used
 *   whenever they are available.
 *
 *   So reuse is the default, and writing instead must be chosen out loud. After the prompt hook
 *   shows candidates (PROMPT_CONTEXT_MARKER), the edit hook denies a write of code until the
 *   transcript, after that marker, shows either:
 *   - a yakcc_get_module call: the model looked at a module (it may still adapt or decline it);
 *   - a yakcc_find_modules call with a need-spec (#1854): every candidate run on the need,
 *     which decides one or says none does.
 *   A "yakcc: NONE" said without such a search is held too (revision 6b, #1854): the shown
 *   modules come from the words of the request, and in B18's S3 run 14 of 39 sessions said NONE
 *   without searching.
 *   The model decides which; the gate only removes the silent third path, writing it without
 *   looking. A gate that never lets go would trap a session, so it denies at most
 *   REUSE_GATE_MAX_DENIALS times per request. Each request is its own: a later request's
 *   candidates start a new gate.
 *
 *   Subagents (#1667, steward 06:20 UTC 01-02): a write from a subagent is judged on what that
 *   agent did, read from its own transcript, with what the main agent did after the cards; the
 *   hook keeps its own count of denials per request, across agents, so the limit holds for every
 *   agent; and a turn Claude Code starts on its own (a subagent's report) starts no new gate.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { projectArm } from "@yakcc/contracts";
import { codeLines } from "./code-intent.js";
import { PROMPT_CONTEXT_MARKER } from "./prompt-context.js";
import { searchCall } from "./search-call.js";
import type { SessionEvent } from "./session-events.js";

/** The first words of the gate's denial; it counts its own denials by them. */
export const REUSE_GATE_MARKER = "yakcc reuse gate";

/** What the model writes, in its own reply, to write the code itself. */
export const REUSE_GATE_NONE = "yakcc: NONE";

/** Denials per request before the gate lets a write through regardless. */
export const REUSE_GATE_MAX_DENIALS = 2;

/** Files the gate applies to: code. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/i;

export interface ReuseGateInput {
  /** The tail of the session transcript (JSONL), most recent last. */
  readonly transcript: string;
  /** The path of the file being written, if known. */
  readonly filePath?: string;
  /** The text being written. */
  readonly code: string;
  /**
   * The writing agent's own transcript, when the write comes from a subagent (#1667, steward 06:20
   * UTC 01-02). The request's cards are in the main transcript, where the prompt hook put them; the
   * subagent's lookups, fetches, NONE and the gate's denials of its writes are only in its own.
   */
  readonly agentTranscript?: string;
  /**
   * The session's events (#2957, DEC-HOOK-SESSION-EVENTS-001): what the prompt hook, the MCP server
   * and the edit hook recorded, whichever agent acted. When they hold the prompt hook's cards, the
   * gate decides from them; the transcripts are then read only for a NONE the model said in its
   * reply, which only they hold. Without cards in them, the gate reads the transcript as before.
   */
  readonly events?: readonly SessionEvent[];
}

/**
 * Where a subagent's own transcript is (#1667): `<session dir>/<session id>/subagents/agent-<id>.jsonl`
 * beside the main one. Claude Code's hooks documentation gives it as `agent_transcript_path` on
 * SubagentStop only; a tool event inside the subagent carries `agent_id` and the main session's
 * `transcript_path` (checked on Claude Code 2.1.358, where the file is written as the subagent works).
 */
export function agentTranscriptPath(transcriptPath: string, agentId: string): string {
  return join(
    dirname(transcriptPath),
    basename(transcriptPath, ".jsonl"),
    "subagents",
    `agent-${agentId.replace(/[^\w.-]/g, "_")}.jsonl`,
  );
}

/** The denial's text for the model, or undefined to let the write through. */
export const REUSE_GATE_DECIDED_DENIAL = "your search by need-spec decided";
const DECIDED_DENIAL = REUSE_GATE_DECIDED_DENIAL;

/**
 * Whether a decided module is the project's own code in the file being written (#2346 item 5,
 * steward 12-23 08:45). In cost run A (excalidraw 12692) the lookup was given the fix's need and
 * decided `excalidraw-monorepo/packages/element/src/groups.ts#selectGroupsFromGivenElements`: the
 * unfixed function in the file being edited. The gate then held the fix. The project's own roots
 * carry no version (`<project>/<path>#<name>`); a package's carry one (`bytes@3.1.2/index.js#…`).
 */
export function isOwnFile(decided: string, filePath: string | undefined): boolean {
  if (filePath === undefined) return false;
  const at = decided.lastIndexOf("#");
  const parts = (at < 0 ? decided : decided.slice(0, at)).split("/");
  const pkgParts = parts[0]?.startsWith("@") ? 2 : 1;
  const pkg = parts.slice(0, pkgParts).join("/");
  const rel = parts.slice(pkgParts).join("/");
  if (rel === "") return false;
  const file = filePath.replace(/\\/g, "/");
  if (!/@\d/.test(pkg)) return file === rel || file.endsWith(`/${rel}`);
  // A versioned id is the project's own when the project's package.json names it (calcom 29857:
  // a monorepo root is shaved as `calcom-monorepo@0.0.0/…`): the file at `rel` under the directory
  // whose package.json has that name is the file being written. A dependency's module never is.
  if (!file.endsWith(`/${rel}`)) return false;
  const dir = file.slice(0, file.length - rel.length - 1);
  const name = pkg.slice(0, pkg.lastIndexOf("@"));
  try {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) return false;
    return (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name === name;
  } catch {
    return false;
  }
}

/**
 * Whether a shown or decided id is the project's own package (#2346 ruling 1, steward 12-23 14:40):
 * a versionless id (`excalidraw-monorepo/packages/…#f`), or a versioned one whose package name is
 * the `name` in a package.json above the file being written (`calcom-monorepo@0.0.0/…`).
 */
export function isOwnPackage(id: string, filePath: string | undefined): boolean {
  if (filePath === undefined) return false;
  const at = id.lastIndexOf("#");
  const parts = (at < 0 ? id : id.slice(0, at)).split("/");
  const pkg = parts.slice(0, parts[0]?.startsWith("@") ? 2 : 1).join("/");
  if (!/@\d/.test(pkg)) return true;
  const name = pkg.slice(0, pkg.lastIndexOf("@"));
  let dir = dirname(filePath.replace(/\\/g, "/"));
  for (let i = 0; i < 64; i++) {
    const manifest = join(dir, "package.json");
    try {
      if (
        existsSync(manifest) &&
        (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name === name
      )
        return true;
    } catch {
      // An unreadable manifest names nothing.
    }
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return false;
}

/** The ids of the cards the prompt hook showed, from its context line in the transcript. */
export function shownIds(line: string): string[] {
  return [...line.matchAll(/yakcc_get_module\(\{ id: \\?"([^"\\]+)\\?"/g)].map(
    (m) => m[1] as string,
  );
}

const ownCardsFree = (): boolean => projectArm(undefined, process.env).settings.ownCardsFree;
const anyLookupLooks = (): boolean => projectArm(undefined, process.env).settings.anyLookupLooks;

/** The `no-marker` arm (#2346 item 2): no hold asks for a comment in the user's source. */
const noMarker = (): boolean => projectArm(undefined, process.env).settings.noMarker;

/** The `hold-once` arm (#2346 item 1): one hold per request, and a decline in the reply clears it. */
const holdOnce = (): boolean => projectArm(undefined, process.env).settings.holdOnce;

/** What the gate decides from: the same facts whether read from a transcript or from events. */
interface Observed {
  /** The ids the request's cards named. */
  readonly shownIds: readonly string[];
  /** A module was fetched after the cards. */
  readonly fetched: boolean;
  /** The gate's denials since the cards. */
  readonly denials: number;
  /** One of them was for a decided module. */
  readonly decidedDenied: boolean;
  /** A search that runs candidates was made after the cards. */
  readonly specSearched: boolean;
  /** The module such a search decided, with no caveat. */
  readonly decided: string | undefined;
  /** The model said NONE, in its reply or in the code. */
  readonly saidNone: boolean;
}

/** The transcript lines after the last cards line, or undefined when there are no cards. */
function afterCards(transcript: string): { start: string; after: string[] } | undefined {
  const lines = transcript.split("\n");
  for (let i = lines.length - 1; i >= 0; i--)
    if (lines[i]?.includes(PROMPT_CONTEXT_MARKER))
      return { start: lines[i] as string, after: lines.slice(i + 1) };
  return undefined;
}

/** Whether the model said NONE in the text of one of these transcript lines. */
function noneSaid(lines: readonly string[]): boolean {
  for (const line of lines) {
    if (!line.includes(REUSE_GATE_NONE)) continue;
    try {
      const msg = JSON.parse(line) as { type?: unknown; message?: { content?: unknown } };
      if (msg.type !== "assistant" || !Array.isArray(msg.message?.content)) continue;
      for (const c of msg.message.content as { type?: unknown; text?: unknown }[])
        if (c.type === "text" && typeof c.text === "string" && c.text.includes(REUSE_GATE_NONE))
          return true;
    } catch {
      // Not a transcript entry.
    }
  }
  return false;
}

/** The facts from the transcript, as the gate read them before #2957 (the fallback). */
function observeTranscript(input: ReuseGateInput): Observed | undefined {
  const found = afterCards(input.transcript);
  if (found === undefined) return undefined;
  // After the cards: what the main agent did, then what the writing subagent did in its own
  // transcript (#2957). For the main agent, agentTranscript is absent and this is what it was.
  const after = [...found.after];
  if (input.agentTranscript !== undefined) after.push(...input.agentTranscript.split("\n"));
  let denials = 0;
  // Said in the code itself (#1828): a NONE in the same message as the write is not in the
  // transcript yet when the hook runs, so a comment in the written code counts too.
  let saidNone = input.code.includes(REUSE_GATE_NONE);
  // Spec searches (#1854) by tool-use id; the module a search decided, until it is fetched.
  const specSearches = new Set<string>();
  let specSearched = false;
  let decided: string | undefined;
  let decidedDenied = false;
  let fetched = false;
  for (const line of after) {
    if (line.includes(REUSE_GATE_MARKER)) {
      denials++;
      if (line.includes(DECIDED_DENIAL)) decidedDenied = true;
    }
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = o as { type?: unknown; message?: { content?: unknown } };
    if (msg.type === "user" && Array.isArray(msg.message?.content)) {
      for (const r of msg.message.content as {
        type?: unknown;
        tool_use_id?: unknown;
        content?: unknown;
      }[]) {
        if (r.type !== "tool_result" || !specSearches.has(String(r.tool_use_id))) continue;
        const text = Array.isArray(r.content)
          ? (r.content as { text?: unknown }[]).map((x) => String(x.text ?? "")).join("")
          : String(r.content ?? "");
        // yakcc_lookup answers in text (#2347): "Decision — reuse <id>: …", with " Caveat: …" on
        // that line when there is one; a decision with a caveat is the model's to weigh.
        const looked = /^Decision — reuse (\S+):/.exec(text);
        if (looked !== null) {
          if (!(text.split("\n")[0] ?? "").includes(" Caveat: ")) decided = looked[1];
          continue;
        }
        try {
          const res = JSON.parse(text) as { decision?: unknown; id?: unknown; caveat?: unknown };
          // A decision with a caveat (its results depend on the machine's time zone) is the
          // model's to weigh, not the gate's to hold.
          if (res.decision === "reuse" && typeof res.id === "string" && res.caveat === undefined)
            decided = res.id;
        } catch {
          // Not the tool's JSON: the search looked, and decided nothing the gate can read.
        }
      }
      continue;
    }
    if (msg.type !== "assistant" || !Array.isArray(msg.message?.content)) continue;
    for (const c of msg.message.content as {
      type?: unknown;
      name?: unknown;
      text?: unknown;
      id?: unknown;
      input?: { spec?: unknown; examples?: unknown };
    }[]) {
      if (
        c.type === "tool_use" &&
        typeof c.name === "string" &&
        c.name.endsWith("yakcc_get_module")
      )
        fetched = true;
      // A search by need-spec (#1854) runs every candidate on the need and decides: looking, even
      // when it decides that none does it.
      if (
        c.type === "tool_use" &&
        typeof c.name === "string" &&
        c.name.endsWith("yakcc_find_modules") &&
        typeof c.input?.spec === "object" &&
        c.input.spec !== null
      ) {
        specSearched = true;
        specSearches.add(String(c.id));
      }
      // Any yakcc_lookup counts as having looked (gentle-gate, ruling 2): one without examples
      // answers "unread", and says there that examples would let yakcc decide.
      if (
        anyLookupLooks() &&
        c.type === "tool_use" &&
        typeof c.name === "string" &&
        c.name.endsWith("yakcc_lookup")
      )
        specSearched = true;
      // yakcc_lookup with examples (#2347): the same search, its candidates run on them.
      if (
        c.type === "tool_use" &&
        typeof c.name === "string" &&
        c.name.endsWith("yakcc_lookup") &&
        Array.isArray(c.input?.examples) &&
        c.input.examples.length > 0
      ) {
        specSearched = true;
        specSearches.add(String(c.id));
      }
      if (c.type === "text" && typeof c.text === "string" && c.text.includes(REUSE_GATE_NONE))
        saidNone = true;
    }
  }
  return {
    shownIds: shownIds(found.start),
    fetched,
    denials,
    decidedDenied,
    specSearched,
    decided,
    saidNone,
  };
}

/**
 * The facts from the session's events (#2957): the last cards, then what any agent did after them.
 * Denials are the gate's own `denied` events, so text that quotes its words counts for nothing.
 * The transcripts are read only for a NONE in the model's reply.
 */
function observeEvents(
  input: ReuseGateInput,
  events: readonly SessionEvent[],
): Observed | undefined {
  let start = -1;
  for (let i = events.length - 1; i >= 0; i--)
    if (events[i]?.e === "cards") {
      start = i;
      break;
    }
  if (start < 0) return undefined;
  const cards = events[start] as { ids?: readonly string[]; shown?: boolean };
  // A request shown no cards has no gate (gap 4), whatever an earlier request was shown.
  if (cards.shown === false) return undefined;
  let fetched = false;
  let denials = 0;
  let decidedDenied = false;
  let specSearched = false;
  let decided: string | undefined;
  for (const ev of events.slice(start + 1)) {
    if (ev.e === "fetch") fetched = true;
    if (ev.e === "denied") {
      denials++;
      if (ev.decided !== undefined) decidedDenied = true;
    }
    if (ev.e === "lookup") {
      if (ev.bySpec || (anyLookupLooks() && ev.tool === "yakcc_lookup")) specSearched = true;
      if (ev.bySpec && ev.decided !== undefined) decided = ev.decided;
    }
  }
  const said = afterCards(input.transcript);
  const saidNone =
    input.code.includes(REUSE_GATE_NONE) ||
    (said !== undefined && noneSaid(said.after)) ||
    (input.agentTranscript !== undefined && noneSaid(input.agentTranscript.split("\n")));
  return {
    shownIds: Array.isArray(cards.ids) ? cards.ids : [],
    fetched,
    denials,
    decidedDenied,
    specSearched,
    decided,
    saidNone,
  };
}

/** Whether these events hold the prompt hook's cards: the gate then decides from them. */
export function eventsHoldCards(events: readonly SessionEvent[] | undefined): boolean {
  return events?.some((e) => e.e === "cards") === true;
}

export function reuseGate(input: ReuseGateInput): string | undefined {
  if (input.filePath !== undefined && !CODE_FILE.test(input.filePath)) return undefined;
  if (codeLines(input.code) === 0) return undefined;
  const seen =
    input.events !== undefined && eventsHoldCards(input.events)
      ? observeEvents(input, input.events)
      : observeTranscript(input);
  if (seen === undefined) return undefined;
  // Cards that are all the project's own code do not hold the write (gentle-gate, ruling 1).
  if (ownCardsFree()) {
    const ids = seen.shownIds;
    if (ids.length > 0 && ids.every((id) => isOwnPackage(id, input.filePath))) return undefined;
  }
  if (seen.fetched) return undefined;
  // A file the session was already let through for (#2960 row 2): a later request's cards do not
  // hold it again. The owner's session re-sent nine files after twelve lookups.
  if (
    input.filePath !== undefined &&
    input.events?.some((e) => e.e === "released" && e.file === input.filePath) === true
  )
    return undefined;
  const { denials, decidedDenied, specSearched, saidNone } = seen;
  let decided = seen.decided;
  if (denials >= REUSE_GATE_MAX_DENIALS) return undefined;
  // The project's own code in the file being written cannot hold that write: it is the code the
  // write changes (#2346 item 5).
  if (decided !== undefined && isOwnFile(decided, input.filePath)) decided = undefined;
  if (holdOnce()) {
    // Held once already, or declined out loud: every later write in this request goes through.
    // A decided module is still named once, so a decline of it is made knowing what it is.
    if (denials >= 1 || (saidNone && decided === undefined)) return undefined;
  }
  // A spec search that decided a module is answered by fetching it (B18 S3: in 4 of the 8
  // sessions whose search decided one, the model wrote the code itself instead).
  // Held once: a model that has found the decided module wrong (B18 S3 r1854c: date-fns formatISO,
  // decided on a UTC machine, writes a local offset) says why in a NONE, and that write goes through.
  if (decided !== undefined && !(decidedDenied && saidNone))
    return [
      `${REUSE_GATE_MARKER}: ${DECIDED_DENIAL} ${decided}: it does what your examples and postconditions ask.`,
      `Fetch it with yakcc_get_module({ id: ${JSON.stringify(decided)}, into: "<this file>", append: "<your code that calls it>" }): it writes the module, then your code, and the file is complete.`,
      noMarker()
        ? `If you have found that it does not do what is asked, say so in your reply, "${REUSE_GATE_NONE} <how the decided module fails>", and write the code with no comment about yakcc in it; that write goes through.`
        : `If you have found that it does not do what is asked, write the code with a first-line comment "// ${REUSE_GATE_NONE} <how the decided module fails>"; that write goes through.`,
    ].join(" ");
  if (specSearched) return undefined;
  // A NONE is not enough on its own (#1854, revision 6b): the shown modules were found from the
  // words of the request, so "none of these" is not "none in the library". In B18's S3 run, 14
  // of 39 sessions said NONE without any search and wrote what the registry held.
  if (saidNone)
    return [
      `${REUSE_GATE_MARKER}: a NONE needs a search by need-spec first. The shown modules were found from the words of the request, not its behavior.`,
      `Call ${searchCall()} with example calls of the part a module would do; it runs the library's candidates on them and names the one to use, or says none does. Then use that module, or write the code.`,
    ].join(" ");
  if (holdOnce() && decided === undefined && !specSearched)
    return `${REUSE_GATE_MARKER}: yakcc showed modules for this request. Either call ${searchCall()} once with two examples from the task, or say "${REUSE_GATE_NONE} <the reason>" in your reply; either way, this request's later writes go through.`;
  return [
    `${REUSE_GATE_MARKER}: yakcc showed modules for this request, and none has been looked at.`,
    'Use one when it does what is asked: yakcc_get_module({ id, into: "<this file>", append: "<your code that calls it>" }) writes the whole module into the file, every file it needs included and no imports, then your code: the file is complete.',
    `If none of the shown modules does exactly what is asked, or you cannot tell, call ${searchCall()} once with example calls from the task: it runs the candidates and names the one to use.`,
    noMarker()
      ? "If it decides none does, write the code yourself, with no comment about yakcc in it."
      : `If it decides none does, write the code yourself with a first-line comment "// ${REUSE_GATE_NONE} <the reason>".`,
  ].join(" ");
}
