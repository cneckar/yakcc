// SPDX-License-Identifier: Apache-2.0
/**
 * Tool: yakcc_feedback (#2030, DEC-FIELD-FEEDBACK-001 item 3).
 *
 * What the model knows and the tools cannot see: why a candidate it was shown did not fit, what it
 * did with a module it fetched, or that a tool's result could not be acted on. One call, a closed
 * code (`REASON_CODES`), never required: the server records it as a `said` event, and the model's
 * own words (`detail`) stay on this machine. The handler only checks the call and answers; the
 * server's funnel recorder makes the event from the arguments (`eventForCall`), so a project with
 * no recorder loses nothing but the report.
 *
 * With the `check-claims` arm (#2129), a `behaviour-differs` report about a candidate may say where:
 * `input` (the arguments) and `expected`. The tool runs the candidate there and answers with what it
 * returns. That answer stays in the tool's result: the event is made from `parseFeedback`, which
 * does not read `input` or `expected`.
 */

import { REASON_CODES, projectArm } from "@yakcc/contracts";
import type { HttpClient } from "../http-client.js";
import type { ModuleToolDeps } from "./modules.js";
import type { MCPContent, ToolModule } from "./types.js";

export const FEEDBACK_ABOUT = ["candidate", "module", "interface"] as const;
export const FEEDBACK_OUTCOMES = ["adapted", "discarded"] as const;

/** A code a newer prompt may know and this version does not: kept, as the registry keeps it. */
const CODE = /^[a-z][a-z0-9-]{0,63}$/;

export interface FeedbackArgs {
  readonly about: (typeof FEEDBACK_ABOUT)[number];
  readonly code: string;
  readonly root?: string;
  readonly outcome?: (typeof FEEDBACK_OUTCOMES)[number];
  readonly detail?: string;
}

/** The call's arguments as a report, or what is wrong with them. */
export function parseFeedback(args: unknown): FeedbackArgs | { readonly error: string } {
  const a =
    args !== null && typeof args === "object" && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {};
  if (!(FEEDBACK_ABOUT as readonly unknown[]).includes(a.about))
    return { error: `about must be one of ${FEEDBACK_ABOUT.join(", ")}` };
  if (typeof a.code !== "string" || !CODE.test(a.code))
    return { error: `code must be one of ${REASON_CODES.join(", ")}` };
  if (a.root !== undefined && (typeof a.root !== "string" || a.root === ""))
    return { error: "root must be a root id" };
  if (a.about === "module" && a.root === undefined)
    return { error: "a report about a module names its root" };
  if (a.outcome !== undefined && !(FEEDBACK_OUTCOMES as readonly unknown[]).includes(a.outcome))
    return { error: `outcome must be one of ${FEEDBACK_OUTCOMES.join(", ")}` };
  if (a.outcome !== undefined && a.about !== "module")
    return { error: "outcome is for a report about a module" };
  if (a.detail !== undefined && typeof a.detail !== "string")
    return { error: "detail must be a string" };
  return {
    about: a.about as FeedbackArgs["about"],
    code: a.code,
    ...(a.root !== undefined ? { root: a.root as string } : {}),
    ...(a.outcome !== undefined
      ? { outcome: a.outcome as (typeof FEEDBACK_OUTCOMES)[number] }
      : {}),
    ...(a.detail !== undefined ? { detail: (a.detail as string).slice(0, 2000) } : {}),
  };
}

/** The most arguments a claim's input may hold. */
const MAX_CLAIM_ARGS = 10;

/** Where a `behaviour-differs` report says the candidate differs (#2129), or what is wrong with it. */
export function parseClaim(
  args: unknown,
):
  | {
      readonly input: readonly unknown[];
      readonly expected?: unknown;
      readonly hasExpected: boolean;
    }
  | { readonly error: string }
  | undefined {
  const a =
    args !== null && typeof args === "object" && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {};
  if (a.input === undefined)
    return a.expected === undefined ? undefined : { error: "expected is given with input" };
  if (!Array.isArray(a.input) || a.input.length > MAX_CLAIM_ARGS)
    return {
      error: `input must be the call's arguments, as an array of at most ${MAX_CLAIM_ARGS}`,
    };
  return {
    input: a.input,
    hasExpected: "expected" in a,
    ...("expected" in a ? { expected: a.expected } : {}),
  };
}

const DESCRIPTION =
  "Optional, one call, no answer needed: say why a module yakcc showed or found did not fit, what you did with a module you fetched (adapted or discarded it), or that a yakcc result could not be acted on. Give a code; detail is your own words and stays on this machine.";

const CLAIM_DESCRIPTION =
  " For code behaviour-differs about a candidate, give input (the arguments where you believe it differs) and expected (what your need wants there): yakcc runs the candidate on that input and answers with what it actually returns.";

/**
 * yakcc_feedback. `checkClaims` is the project's experiment-arm setting (#2129): off, the tool is
 * as before; on, `input` and `expected` are in its schema and a claim is checked by running.
 */
export function makeFeedbackTool(
  opts: {
    readonly checkClaims?: boolean;
    readonly deps?: Pick<ModuleToolDeps, "loadIndex" | "loadRunnable">;
  } = {},
): ToolModule {
  const checkClaims = opts.checkClaims ?? projectArm().settings.checkClaims;
  return {
    name: "yakcc_feedback",
    description: checkClaims ? DESCRIPTION + CLAIM_DESCRIPTION : DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        about: {
          type: "string",
          enum: [...FEEDBACK_ABOUT],
          description:
            "candidate: a shown or found module you did not use; module: one you fetched; interface: a yakcc result you could not act on.",
        },
        code: {
          type: "string",
          enum: [...REASON_CODES],
          description: "Why, as one code.",
        },
        root: {
          type: "string",
          description: "The module's id, as yakcc gave it. Required for about: module.",
        },
        outcome: {
          type: "string",
          enum: [...FEEDBACK_OUTCOMES],
          description: "For about: module: you changed it (adapted) or removed it (discarded).",
        },
        detail: {
          type: "string",
          description: "Optional, your own words. Kept on this machine, never sent.",
        },
        ...(checkClaims
          ? {
              input: {
                type: "array",
                description:
                  "For behaviour-differs about a candidate: the arguments, as an array, where you believe it differs. Kept on this machine, never sent.",
              },
              expected: {
                description:
                  "What your need wants the candidate to return on input. Kept on this machine, never sent.",
              },
            }
          : {}),
      },
      required: ["about", "code"],
      additionalProperties: false,
    },

    async handler(args: unknown, http: HttpClient): Promise<MCPContent[]> {
      const parsed = parseFeedback(args);
      if ("error" in parsed) return answer({ error: "invalid_input", message: parsed.error });
      const recorded = { recorded: true, about: parsed.about, code: parsed.code };
      if (!checkClaims) return answer(recorded);
      const claim = parseClaim(args);
      if (claim === undefined) return answer(recorded);
      if ("error" in claim) return answer({ ...recorded, unchecked: claim.error });
      if (
        parsed.about !== "candidate" ||
        parsed.code !== "behaviour-differs" ||
        parsed.root === undefined
      )
        return answer({
          ...recorded,
          unchecked: "input is checked for code behaviour-differs about a candidate, with its root",
        });
      // Loaded here, not at the top: modules.js imports the funnel recorder, which imports this file.
      const { checkClaim, defaultModuleDeps } = await import("./modules.js");
      const checked = await checkClaim(parsed.root, claim, http, opts.deps ?? defaultModuleDeps);
      return answer({
        ...recorded,
        checked,
        ...("matches" in checked && checked.matches === true
          ? {
              note: "The candidate returns what you expect on this input, so it does not differ here.",
            }
          : "matches" in checked && checked.matches === false
            ? { note: "The candidate returns this on your input, not what you expect." }
            : {}),
      });
    },
  };
}

const answer = (body: unknown): MCPContent[] => [{ type: "text", text: JSON.stringify(body) }];

/** The tool as the project's arm sets it. */
export const feedbackTool: ToolModule = makeFeedbackTool();
