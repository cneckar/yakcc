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
 *   threshold is applied. What B13 measured is reliable is the pick: shown the right module, the
 *   model picks it 95% of the time, and says none every time it is absent. So the search runs for
 *   every request without being asked, and its top candidates go in front of the model as
 *   context; the model picks one (and fetches it) or writes the code. It costs a few hundred input
 *   tokens per request and no model turn.
 */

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
    'Use the one that does what is asked, whatever its size: its fetch line writes the whole module into your file, every file it needs and no imports, then your code that calls it (append). If none does, or you cannot tell, call yakcc_lookup({ need, examples }) once before writing; the edit hook holds a write made before it. If it decides none, write the code starting with "// yakcc: NONE <the reason>"; for small code or this project\'s own logic, "// yakcc: skip <the reason>" (DEC-HOOK-REUSE-GATE-001).';
  // The cap (#2347): the whole context stays within PROMPT_CONTEXT_MAX_CHARS. A card's text is
  // cut to what is left, and a candidate that no longer fits is left out.
  let room = PROMPT_CONTEXT_MAX_CHARS - head.length - tail.length - 4;
  const cards: string[] = [];
  for (const [i, c] of found.slice(0, PROMPT_CANDIDATES).entries()) {
    const fetch = `fetch: yakcc_get_module({ id: ${JSON.stringify(c.id)}, into: "<your file>", append: "<your code>" })`;
    const fixed = `${i + 1}. ${c.id}\n`.length + fetch.length + 3;
    if (room - fixed < PROMPT_CARD_MIN_CHARS) break;
    const share = Math.floor(room / (Math.min(found.length, PROMPT_CANDIDATES) - i)) - fixed;
    const body = cutCard(c.module, Math.max(PROMPT_CARD_MIN_CHARS, share));
    const card = `${i + 1}. ${c.id}\n${body}\n${fetch}`;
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

/** A module card cut to `max` characters at a line end where it can be, marked when cut. */
export function cutCard(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const nl = cut.lastIndexOf("\n");
  return `${(nl > max / 2 ? cut.slice(0, nl) : cut).trimEnd()}…`;
}
