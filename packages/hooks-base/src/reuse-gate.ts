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
 */
import { codeLines } from "./code-intent.js";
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
  for (const line of lines.slice(start + 1)) {
    if (line.includes(REUSE_GATE_MARKER)) denials++;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = o as { type?: unknown; message?: { content?: unknown } };
    if (msg.type !== "assistant" || !Array.isArray(msg.message?.content)) continue;
    for (const c of msg.message.content as {
      type?: unknown;
      name?: unknown;
      text?: unknown;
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
      )
        return undefined;
      if (c.type === "text" && typeof c.text === "string" && c.text.includes(REUSE_GATE_NONE))
        saidNone = true;
    }
  }
  if (denials >= REUSE_GATE_MAX_DENIALS) return undefined;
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
    'Use one when it does what is asked: yakcc_get_module({ id, into: "<this file>" }) writes the whole module into the file, every file it needs included and no imports; then add the code that calls it with Edit.',
    "If none of the shown modules does it, or you cannot tell, search the library by need-spec first: yakcc_find_modules({ spec: { need, examples, postconditions } }) runs every candidate on example calls from the task and names the one to use.",
    `Only if that search decides none does, write the code yourself with a first-line comment "// ${REUSE_GATE_NONE} <the reason>".`,
  ].join(" ");
}
