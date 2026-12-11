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
  const cards = found
    .slice(0, PROMPT_CANDIDATES)
    .map(
      (c, i) =>
        `${i + 1}. ${c.id}\n${c.module}\nfetch: yakcc_get_module({ id: ${JSON.stringify(c.id)}, into: "<your file>", append: "<your code that calls it>" })`,
    )
    .join("\n\n");
  return [
    `${PROMPT_CONTEXT_MARKER}; a search by its words need not be repeated.`,
    "",
    cards,
    "",
    'Use the one that does what is asked, whatever its size: fetch it with yakcc_get_module and call it rather than writing that code. It is the published package\'s own code. Its fetch line writes the whole module into your file, every file it needs included and no imports, then your code that calls it (append): the file is then complete. These were found from the words of your request. If none of them does what is asked, or you cannot tell, do not write the code yet: first search the library by need-spec, yakcc_find_modules({ spec: { need, examples, postconditions } }), which runs every candidate on example calls from the task and names the one to use (DEC-NEED-SPEC-001). The edit hook holds a write made before that search. If the search decides none does, write the code yourself, starting it with the comment "// yakcc: NONE <the reason>" (DEC-HOOK-REUSE-GATE-001).',
  ].join("\n");
}
