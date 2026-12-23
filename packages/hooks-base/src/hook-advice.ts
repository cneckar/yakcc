// SPDX-License-Identifier: Apache-2.0
/**
 * What the hook tells the model about code it is writing (#1654), within the hook's latency cap.
 *
 * @decision DEC-HOOK-ADVICE-001
 * @title The hook's result reaches the model: candidates to pick from, or advice to search
 * @status accepted (#1654)
 * @rationale
 *   The hook found matches and discarded them (it always exited 0 with empty output), so it
 *   measured reuse and never caused it. Now, for code over the route-by-size threshold
 *   (DEC-V3-DISCOVERY-D4-001 revision 2, 3):
 *   - registry candidates for the code's description: named, with how to use one, and the
 *     model answers PICK or NONE, the hand-over #1569 asks for. The model decides; nothing is
 *     reused on a score;
 *   - no candidates and no search this session, for code over SEARCH_FIRST_LINES (#1569): one
 *     piece of advice to search first, once per session;
 *   - otherwise nothing.
 *   It is advice: the edit is never blocked. The lookup is lexical (no embedding model to load:
 *   a cold embedding takes over a second, past the cap), so it fits the hook's budget.
 */
import { ROUTE_LINES, codeLines, describeCode, words } from "./code-intent.js";
import { PROMPT_CONTEXT_MARKER } from "./prompt-context.js";
import { searchCall } from "./search-call.js";

/** A candidate as the hook shows it. */
export interface AdviceCandidate {
  readonly blockMerkleRoot: string;
  readonly name: string;
  readonly behavior?: string;
  /** The registry's trust level of it, when it has one (#1570). */
  readonly trust?: "corroborated" | "conforming" | "claimed";
}

/** Corroborated first, a peer's claimed-only one last (#1570); unrated with conforming. */
const trustRank = (t: AdviceCandidate["trust"]): number =>
  t === "corroborated" ? 0 : t === "claimed" ? 2 : 1;

export interface AdviceInput {
  /** The code being written. */
  readonly code: string;
  /** The registry's lexical lookup; undefined when there is no registry. */
  readonly lookup?: (query: string, limit: number) => Promise<readonly AdviceCandidate[]>;
  /** Whether the session already searched (a yakcc_lookup, yakcc_find_modules or yakcc_resolve call). */
  readonly searched: boolean;
  /** Whether the hook already advised this session to search. */
  readonly advisedUnsearched: boolean;
  /**
   * Lines at or below which the hook says nothing (default ROUTE_LINES). The `no-route` arm (#2347)
   * passes 0, so candidates are shown for code of any size, as its rules ask a lookup at any size.
   */
  readonly routeLines?: number;
}

export interface Advice {
  /** The text for the model (Claude Code: hookSpecificOutput.additionalContext). */
  readonly message: string;
  readonly kind: "candidates" | "search-first";
}

/** How many candidates the hook shows. */
export const ADVICE_CANDIDATES = 3;

/**
 * Lines of code written without a search past which the hook advises searching first: three
 * times the route-by-size threshold. The discovery prompt (D4 revision 3) has the model write an
 * algorithm it knows from memory even at two or three times ROUTE_LINES; advising a search below
 * this cost B14's hook arm a turn on such writes (#1569).
 */
export const SEARCH_FIRST_LINES = 3 * ROUTE_LINES;

/** The hook's message for the code, if any. */
export async function adviseForEmission(input: AdviceInput): Promise<Advice | undefined> {
  const lines = codeLines(input.code);
  if (lines <= (input.routeLines ?? ROUTE_LINES)) return undefined;
  const intent = describeCode(input.code);
  if (intent === undefined) return undefined;
  // A lexical hit on the parameters' words or types alone ("input", "string") is no candidate:
  // one must share words with the function's own name (two of them, or its one word).
  const nameWords = words(intent.name).filter((w) => w.length > 2);
  const needed = Math.min(2, nameWords.length);
  const relevant = (c: AdviceCandidate): boolean => {
    const text = `${c.name} ${c.behavior ?? ""}`.toLowerCase();
    return needed > 0 && nameWords.filter((w) => text.includes(w)).length >= needed;
  };
  const found = (
    input.lookup !== undefined ? await input.lookup(intent.query, ADVICE_CANDIDATES * 3) : []
  )
    .filter(relevant)
    .map((c, i) => ({ c, i }))
    .sort((x, y) => trustRank(x.c.trust) - trustRank(y.c.trust) || x.i - y.i)
    .map(({ c }) => c)
    .slice(0, ADVICE_CANDIDATES);
  if (found.length > 0) {
    const list = found
      .map(
        (c, i) =>
          `${i + 1}. atom ${c.blockMerkleRoot.slice(0, 8)} ${c.name}${c.behavior ? `: ${c.behavior}` : ""}${
            c.trust === "claimed"
              ? " [claimed by a peer only: not checked by running; use it only if it does what your code does]"
              : c.trust !== undefined
                ? ` [${c.trust}]`
                : ""
          }`,
      )
      .join("\n");
    return {
      kind: "candidates",
      message: [
        `yakcc: you are writing \`${intent.signature}\` (${lines} lines). The registry has code that may already do this:`,
        list,
        "Answer PICK <n> or NONE. On a PICK, read it with yakcc_get_atom; if it does exactly what you need, use it instead of your code: yakcc_reference({ atom_id, project_root }) when .yakcc/manifest.json exists, else yakcc_compile({ atom_id }). Otherwise keep your code.",
      ].join("\n"),
    };
  }
  if (!input.searched && !input.advisedUnsearched && lines > SEARCH_FIRST_LINES)
    return {
      kind: "search-first",
      message: `yakcc: you are writing \`${intent.signature}\` (${lines} lines) without having searched. For code this long, unless you know it from memory, call ${searchCall()} once first, with example calls from the task; reuse what it decides, or write the code after a none (DEC-V3-DISCOVERY-D4-001). This is said once per session.`,
    };
  return undefined;
}

/**
 * Whether a session transcript shows a search: a yakcc_find_modules or yakcc_resolve tool call, or
 * the prompt hook's module candidates (#1705), which are a search the system made for the request.
 * Reads the transcript's last `tailBytes`, which is where a recent call is.
 */
export function transcriptShowsSearch(text: string): boolean {
  return (
    /"name"\s*:\s*"[^"]*yakcc_(?:lookup|find_modules|resolve)"/.test(text) ||
    text.includes(PROMPT_CONTEXT_MARKER)
  );
}
