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
 */

import { REASON_CODES } from "@yakcc/contracts";
import type { HttpClient } from "../http-client.js";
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

export const feedbackTool: ToolModule = {
  name: "yakcc_feedback",
  description:
    "Optional, one call, no answer needed: say why a module yakcc showed or found did not fit, what you did with a module you fetched (adapted or discarded it), or that a yakcc result could not be acted on. Give a code; detail is your own words and stays on this machine.",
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
    },
    required: ["about", "code"],
    additionalProperties: false,
  },

  async handler(args: unknown, _http: HttpClient): Promise<MCPContent[]> {
    const parsed = parseFeedback(args);
    const body =
      "error" in parsed
        ? { error: "invalid_input", message: parsed.error }
        : { recorded: true, about: parsed.about, code: parsed.code };
    return [{ type: "text", text: JSON.stringify(body) }];
  },
};
