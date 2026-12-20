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
 *
 *   Amendment, 2026-12-20 (#1667, #2223; the steward's read): the gate holds only what the
 *   routing rule sends to the library. Code of ROUTE_LINES lines or fewer is written, not looked
 *   up (DEC-V3-DISCOVERY-D4-001), so a write that adds that little goes through unsearched. A
 *   write for which a search has already decided a module is still held at any size. The reason
 *   is B3 v2 run 2 (#2089): on real pull requests with nothing to reuse, yakcc cost about 1.2×
 *   plain, and most of the extra was turns spent on held writes. 79 of 84 holds were
 *   "not-searched": a search of about 26 s found nothing in 43 of 54 cases, and the session then
 *   wrote the same code, a median of 8 lines. The floor is the routing rule's number, fixed before
 *   that run, not one fitted to it. A smaller write still gets the prompt hook's cards.
 *   Bars, stated before it was built (#1667):
 *   (1) B3 v2 run 3, none-class tasks: pooled cost ≤ 1.05× plain and pass rate within ±0.05,
 *   KILL above 1.10×. This is in-sample for this change: the finding came from these tasks.
 *   (2) B16 hard tasks, phase 6's protocol: H1 holds, and ≥ 160 of 165 sessions fetch. This
 *   decides whether it ships.
 *   (3) B18 small tasks: cost ≤ 1.44×.
 */
import { ROUTE_LINES, codeLines } from "./code-intent.js";
import { PROMPT_CONTEXT_MARKER } from "./prompt-context.js";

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
}

/** The denial's text for the model, or undefined to let the write through. */
export const REUSE_GATE_DECIDED_DENIAL = "your search by need-spec decided";
const DECIDED_DENIAL = REUSE_GATE_DECIDED_DENIAL;

export function reuseGate(input: ReuseGateInput): string | undefined {
  if (input.filePath !== undefined && !CODE_FILE.test(input.filePath)) return undefined;
  if (codeLines(input.code) === 0) return undefined;
  const lines = input.transcript.split("\n");
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (lines[i]?.includes(PROMPT_CONTEXT_MARKER)) {
      start = i;
      break;
    }
  if (start < 0) return undefined;
  let denials = 0;
  // Said in the code itself (#1828): a NONE in the same message as the write is not in the
  // transcript yet when the hook runs, so a comment in the written code counts too.
  let saidNone = input.code.includes(REUSE_GATE_NONE);
  // Spec searches (#1854) by tool-use id; the module a search decided, until it is fetched.
  const specSearches = new Set<string>();
  let specSearched = false;
  let decided: string | undefined;
  let decidedDenied = false;
  for (const line of lines.slice(start + 1)) {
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
      input?: { spec?: unknown };
    }[]) {
      if (
        c.type === "tool_use" &&
        typeof c.name === "string" &&
        c.name.endsWith("yakcc_get_module")
      )
        return undefined;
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
      if (c.type === "text" && typeof c.text === "string" && c.text.includes(REUSE_GATE_NONE))
        saidNone = true;
    }
  }
  if (denials >= REUSE_GATE_MAX_DENIALS) return undefined;
  // A spec search that decided a module is answered by fetching it (B18 S3: in 4 of the 8
  // sessions whose search decided one, the model wrote the code itself instead).
  // Held once: a model that has found the decided module wrong (B18 S3 r1854c: date-fns formatISO,
  // decided on a UTC machine, writes a local offset) says why in a NONE, and that write goes through.
  if (decided !== undefined && !(decidedDenied && saidNone))
    return [
      `${REUSE_GATE_MARKER}: ${DECIDED_DENIAL} ${decided}: it does what your examples and postconditions ask.`,
      `Fetch it with yakcc_get_module({ id: ${JSON.stringify(decided)}, into: "<this file>", append: "<your code that calls it>" }): it writes the module, then your code, and the file is complete.`,
      `If you have found that it does not do what is asked, write the code with a first-line comment "// ${REUSE_GATE_NONE} <how the decided module fails>"; that write goes through.`,
    ].join(" ");
  if (specSearched) return undefined;
  // The routing rule's floor (#1667, amendment above): code of ROUTE_LINES lines or fewer is
  // written, not looked up, so the gate does not hold it.
  if (codeLines(input.code) <= ROUTE_LINES) return undefined;
  // A NONE is not enough on its own (#1854, revision 6b): the shown modules were found from the
  // words of the request, so "none of these" is not "none in the library". In B18's S3 run, 14
  // of 39 sessions said NONE without any search and wrote what the registry held.
  if (saidNone)
    return [
      `${REUSE_GATE_MARKER}: a NONE needs a search by need-spec first. The shown modules were found from the words of the request, not its behavior.`,
      "Call yakcc_find_modules({ spec: { need, examples, postconditions } }) with example calls of the part a module would do; it runs every candidate in the library on them and names the one to use, or says none does. Then use that module, or write the code.",
    ].join(" ");
  return [
    `${REUSE_GATE_MARKER}: yakcc showed modules for this request, and none has been looked at.`,
    'Use one when it does what is asked: yakcc_get_module({ id, into: "<this file>", append: "<your code that calls it>" }) writes the whole module into the file, every file it needs included and no imports, then your code: the file is complete.',
    "If none of the shown modules does it, or you cannot tell, search the library by need-spec first: yakcc_find_modules({ spec: { need, examples, postconditions } }) runs every candidate on example calls from the task and names the one to use.",
    `Only if that search decides none does, write the code yourself with a first-line comment "// ${REUSE_GATE_NONE} <the reason>".`,
  ].join(" ");
}
