// SPDX-License-Identifier: Apache-2.0
/**
 * Module candidates shown with the user's request, before the model decides (#1705).
 *
 * @decision DEC-HOOK-PROMPT-CONTEXT-001
 * @title The system searches the library for every request; the model only picks
 * @status accepted (#1705)
 * @rationale
 *   Left to judge when to search, a model writes standard-defined code itself and gets it wrong
 *   or long. In B16 phase 2 (#1655) the routed small model passed 0.75 of the hard tasks against
 *   0.93 when made to search. In B14 through the hook path, it wrote md5 and ISO parsing at once
 *   for 1.7x the routed cost. A retrieval score does not decide either (B12: AUROC 0.64), so no
 *   threshold picks a module. A floor does keep away cards far from the request
 *   (DEC-MCP-PROMPT-CARD-FLOOR-001, #2957): with nothing near, no cards are shown. What B13 measured is reliable is the pick: shown the right module, the
 *   model picks it 95% of the time, and says none every time it is absent. So the search runs for
 *   every request without being asked, and its top candidates go in front of the model as
 *   context; the model picks one (and fetches it) or writes the code. It costs a few hundred input
 *   tokens per request and no model turn.
 */

import { projectArm } from "@yakcc/contracts";
import { searchCall } from "./search-call.js";

/** A candidate as yakcc_find_modules returns it: its id and its card. */
export interface PromptCandidate {
  readonly id: string;
  /** The module card (name, calls, closure size, description). */
  readonly module: string;
}

export interface PromptContextInput {
  /** The user's request. */
  readonly prompt: string;
  /** The module search (yakcc_find_modules over the registry); undefined when there is none. */
  readonly search?: (need: string, k: number) => Promise<readonly PromptCandidate[]>;
}

/**
 * The context's first words. The edit hook reads them in the transcript as a search already made
 * (transcriptShowsSearch), so it does not advise searching again.
 */
export const PROMPT_CONTEXT_MARKER = "yakcc searched its module library for this request";

/**
 * Whether a prompt is the person's (#1667, steward 06:20 UTC 01-02). Claude Code runs
 * UserPromptSubmit on turns it starts on its own too: its hooks documentation names a background
 * subagent reporting back, a message another session sends, and a session-scoped scheduled task
 * firing. No field of the payload says which (Claude Code 2.1.358), so they are told by the text
 * they arrive as: a subagent's report opens `<task-notification>`, another session's message
 * `<cross-session-message`. Such a turn is shown no cards, so it starts no new reuse gate: the
 * request the person made is still the one being worked on, and a lookup made for it still counts.
 */
export function isPersonsPrompt(prompt: string): boolean {
  return !/^\s*<(?:task-notification|cross-session-message)\b/.test(prompt);
}

/** How many candidates are shown with a request. */
export const PROMPT_CANDIDATES = 3;

/** Requests shorter than this many words are not searched ("yes", "run the tests"). */
export const PROMPT_MIN_WORDS = 6;

/** The context to add to the request, if any. */
export async function contextForPrompt(input: PromptContextInput): Promise<string | undefined> {
  if (input.search === undefined) return undefined;
  const prompt = input.prompt.trim();
  if (prompt.split(/\s+/).filter(Boolean).length < PROMPT_MIN_WORDS) return undefined;
  let found: readonly PromptCandidate[];
  try {
    found = await input.search(prompt, PROMPT_CANDIDATES);
  } catch {
    return undefined;
  }
  if (found.length === 0) return undefined;
  const head = `${PROMPT_CONTEXT_MARKER}; a search by its words need not be repeated.`;
  const tail =
    // "These were found from the words…" and "do not write the code yet" (#2347, 12-22): #2356
    // cut both, and B18 sessions fetched a near card (semver's satisfies for a maxSatisfying task)
    // without the search that names the right module.
    `These were found from your request's words. Use one that does exactly what is asked, at any size: its fetch line writes the whole module into your file, every file it needs and no imports, then your code (append). If none does, or you cannot tell, do not write the code yet: first call ${searchCall()} once; the edit hook holds a write made before it. ${
      projectArm(undefined, process.env).settings.noMarker
        ? "If it decides none, write the code."
        : 'If it decides none, start the code with "// yakcc: NONE <the reason>".'
    }`;
  // The cap (#2347): the whole context stays within PROMPT_CONTEXT_MAX_CHARS. A card keeps what
  // decides a pick, its name, its description and the cases it handles (isTaxID's "cases: bg-BG
  // cs-CZ de-DE …"), and drops its structure lines first; a candidate that no longer fits is left
  // out. With the cases cut, B16's national-ID sessions stopped fetching isTaxID (phase9b-noskip).
  let room = PROMPT_CONTEXT_MAX_CHARS - head.length - tail.length - 4;
  const shown = found.slice(0, PROMPT_CANDIDATES);
  const fetchOf = (id: string) =>
    `fetch: yakcc_get_module({ id: ${JSON.stringify(id)}, into: "<your file>", append: "<your code>" })`;
  // What each card needs uncut; room left by a short card goes to the longer ones.
  const need = shown.map((c) => pickCard(c.module, Number.MAX_SAFE_INTEGER).length);
  const cards: string[] = [];
  for (const [i, c] of shown.entries()) {
    const fetch = fetchOf(c.id);
    const fixed = `${i + 1}. \n`.length + fetch.length + 2;
    if (room - fixed < PROMPT_CARD_MIN_CHARS) break;
    const later = shown
      .slice(i + 1)
      .reduce(
        (n, d, j) =>
          n + Math.min(need[i + 1 + j] ?? 0, PROMPT_CARD_MIN_CHARS * 2) + fetchOf(d.id).length + 6,
        0,
      );
    const body = pickCard(c.module, Math.max(PROMPT_CARD_MIN_CHARS, room - fixed - later));
    const card = `${i + 1}. ${body}\n${fetch}`;
    room -= card.length + 2;
    cards.push(card);
  }
  if (cards.length === 0) return undefined;
  return [head, "", cards.join("\n\n"), "", tail].join("\n");
}

/**
 * The context's length cap (#2347): about 400 tokens at four characters a token, the bar's
 * "≤ 400 tokens on the first message". Cards are code-like and tokenize denser, so a margin.
 */
export const PROMPT_CONTEXT_MAX_CHARS = 1500;

/** A card is not cut shorter than this; a candidate that would be is left out. */
const PROMPT_CARD_MIN_CHARS = 120;

/** A card's lines kept under the cap, in this order of need: what it is, then what it handles. */
const CARD_KEPT = /^cases:/;

/**
 * A module card within `max` characters: its first line (name and signature), its "cases:" line
 * if it has one, and its description, cut to what is left. Structure lines (calls, closure, host
 * APIs, loops, about, licence) go first: they help pick less than what the module handles.
 */
export function pickCard(text: string, max: number): string {
  const lines = text.trim().split("\n");
  const name = lines[0] ?? "";
  const description = lines[1] ?? "";
  const kept = lines.slice(2).filter((l) => CARD_KEPT.test(l));
  const whole = [name, description, ...kept].filter(Boolean).join("\n");
  if (whole.length <= max) return whole;
  if (name.length + 1 >= max) return cutCard(name, max);
  // The description, up to a third of what is left (at least a line's start), then the cases.
  let left = max - name.length - 1;
  const parts = [name];
  if (description) {
    const d = cutCard(
      description,
      Math.min(description.length, Math.max(80, Math.floor(left / 3))),
    );
    parts.push(d);
    left -= d.length + 1;
  }
  for (const k of kept) {
    if (left < 20) break;
    const cut = cutCard(k, left);
    parts.push(cut);
    left -= cut.length + 1;
  }
  return parts.join("\n");
}

/** A module card cut to `max` characters at a line end where it can be, marked when cut. */
export function cutCard(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const nl = cut.lastIndexOf("\n");
  return `${(nl > max / 2 ? cut.slice(0, nl) : cut).trimEnd()}…`;
}
