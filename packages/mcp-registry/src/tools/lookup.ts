// SPDX-License-Identifier: Apache-2.0
/**
 * Tool: yakcc_lookup — one compact lookup (#2347, track B of the release plan #2345).
 *
 * @decision DEC-MCP-LOOKUP-001
 * @title One call that an agent can commit after, in a few hundred tokens
 * @status decided (lane:reuse; design approved on #2347, 12-21 18:30)
 * @rationale
 *   yakcc_find_modules answers with JSON of up to ~1.2k tokens and, with examples, runs every
 *   recalled candidate (20 to 35 s in step 0's measurement). The agent needs less: for each
 *   candidate its signature, what it touches, its property-test status and how it did on the
 *   examples, and one decision. This tool is find_modules' search and decision underneath, with:
 *   - a compact text answer, one short card per candidate (aim: ≤ 60 tokens a card);
 *   - a hard time budget on running (YAKCC_LOOKUP_BUDGET_MS, default 3500): candidates are run
 *     in rank order until it runs out, the rest listed as `not run`, never as failed; a "none"
 *     with unrun candidates is not a none (it reads `unread`);
 *   - a fast arm (YAKCC_LOOKUP_MODE=fast, the steward's measured alternative): retrieval and the
 *     static fit of each candidate's declared parameters to the examples, nothing run. It says
 *     `none` when no candidate's parameters admit the examples, and `unread` otherwise: with no
 *     property tests stored to check against, a fitting signature alone never decides a reuse.
 *   A retrieval score never decides (B12 AUROC 0.64; the hook's 0.78).
 */

import { projectArm } from "@yakcc/contracts";
import { type ModuleEntry, hostLine } from "@yakcc/discovery-search";
import type { HttpClient } from "../http-client.js";
import {
  EXAMPLES_JSON,
  MIN_EXAMPLES,
  type ModuleExample,
  type ModuleToolDeps,
  defaultModuleDeps,
  kindsAdmit,
  makeFindModulesTool,
  rootSignature,
} from "./modules.js";
import type { MCPContent, ToolModule } from "./types.js";

/**
 * The call's budget, in milliseconds, unless YAKCC_LOOKUP_BUDGET_MS says otherwise: from the call to
 * the answer, the search and the first loads included (#2346, steward 12-23 19:15); a candidate
 * still running at its end is listed as not run. 3.5 s, not
 * 4, so the 5 s bar has headroom: main's p95 sat at 4.6-4.9 s on CI with 4 s (the steward, #1667
 * 12-22 03:30; measured on #2346: on the 25k seed 0.5 s more ran about one more candidate a call
 * and decided none).
 */
export const LOOKUP_BUDGET_MS = 3_500;

/** The longest a card's one-line description is, in characters. */
const SAYS_CHARS = 140;

type Mode = "run" | "fast";

/** The arm from the environment: `fast` only when asked for (the steward, 12-21 18:30). */
/**
 * What a `none` tells the session to do. The `no-marker` arm (#2346 item 2) asks for no comment in
 * the code: in cost run A, 14 of 21 excalidraw diffs kept the `// yakcc: NONE` marker.
 */
export function writeIt(env: NodeJS.ProcessEnv = process.env, reason = "<reason>"): string {
  return projectArm(undefined, env).settings.noMarker
    ? "Write it yourself, with no comment about yakcc in the code."
    : `Write it yourself, starting with // yakcc: NONE ${reason}.`;
}

export function lookupMode(env: NodeJS.ProcessEnv = process.env): Mode {
  return env.YAKCC_LOOKUP_MODE === "fast" ? "fast" : "run";
}

function budgetFrom(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.YAKCC_LOOKUP_BUDGET_MS);
  return Number.isFinite(n) && n > 0 ? n : LOOKUP_BUDGET_MS;
}

/** What a candidate reaches, in a few words: `pure`, or its host line. Unknown: `?`. */
export function reachLabel(e: ModuleEntry | undefined): string {
  const host = e === undefined ? null : hostLine(e);
  if (host === null) return "?";
  return /^no host APIs\b/.test(host) ? host.replace(/^no host APIs/, "pure") : host;
}

/** A card's first line from the index text: "pkg › name(params) → result". */
function headOf(text: string): { head: string; says: string } {
  const lines = text.split("\n");
  const head = (lines[0] ?? "").replace(/\s*\[entry\]\s*$/, "").trim();
  const raw = (lines[1] ?? "").trim();
  const firstSentence = /^(.+?[.!?])(\s|$)/.exec(raw)?.[1] ?? raw;
  const says =
    firstSentence.length > SAYS_CHARS
      ? `${firstSentence.slice(0, SAYS_CHARS - 1)}…`
      : firstSentence;
  return { head, says };
}

/** The property-test status the index carries for an entry, when it carries one. */
export function testsLabel(e: ModuleEntry | undefined): string {
  const t = (e as { propertyTests?: { count: number; passed: boolean } } | undefined)
    ?.propertyTests;
  if (t === undefined || t.count === 0) return "property tests: none";
  return `property tests: ${t.count} ${t.passed ? "pass" : "FAIL"}`;
}

interface Run {
  readonly executable: boolean;
  readonly passed?: number;
  readonly total?: number;
  readonly reason?: string;
  readonly notRun?: true;
  readonly adapter?: string;
}

function runLabel(r: Run | undefined, fits: boolean | undefined): string | undefined {
  if (r === undefined)
    return fits === undefined
      ? undefined
      : fits
        ? "fits your examples' types"
        : "does not fit your examples' types";
  if (r.notRun) return "not run (time budget)";
  if (!r.executable) return `could not run: ${(r.reason ?? "").slice(0, 100)}`;
  return `passes ${r.passed}/${r.total} of your examples${r.adapter !== undefined ? ` behind ${r.adapter}` : ""}`;
}

/**
 * For a none whose first candidate fails one check only (#2347): name it, so a case the module
 * does not cover is handled around it rather than the whole written again (semver's minVersion
 * throws where B16's task wants null; phase 6 sessions shown it fetched it and caught the throw).
 */
export function nearMissLine(
  c:
    | {
        id: string;
        examples?: Run;
        got?: readonly { args: string; expected: string; returns?: string; throws?: string }[];
      }
    | undefined,
): string {
  const r = c?.examples;
  if (c === undefined || r === undefined || r.executable !== true) return "";
  const total = r.total ?? 0;
  if (total < 3 || r.passed !== total - 1) return "";
  const g = c.got?.[0];
  const miss =
    g === undefined
      ? ""
      : ` On ${g.args} you expected ${g.expected}; it ${g.throws !== undefined ? `throws ${g.throws}` : `returns ${g.returns}`}. If your expected value is the wrong one, fetch it.`;
  return `The closest, ${c.id}, reproduces ${r.passed} of ${total}.${miss} If the one it misses is a case your code can handle around it (an invalid input, a format), fetch it and do that. Otherwise w`;
}

/** One candidate's card: three or four short lines. */
export function card(
  n: number,
  c: { id: string; module: string; closureTokens: number; examples?: Run },
  entry: ModuleEntry | undefined,
  fits?: boolean,
): string {
  const { head, says } = headOf(c.module);
  const lines = Math.max(1, Math.round((c.closureTokens * 4) / 35));
  const out = [`${n}. ${head}   [${reachLabel(entry)}]   ${testsLabel(entry)}   ~${lines} lines`];
  if (says) out.push(`   ${says}`);
  const ran = runLabel(c.examples, fits);
  if (ran !== undefined) out.push(`   ${ran}`);
  out.push(`   id: ${c.id}`);
  return out.join("\n");
}

const DECISION_WORD: Record<string, string> = {
  reuse: "reuse",
  "reuse-with-glue": "reuse",
  ambiguous: "ambiguous",
  none: "none",
  unverified: "unread",
};

/**
 * The answer. It opens with "Decision" (a capital letter, so the server never reads it as an
 * error code) and carries find_modules' own result, unserialized, for the funnel (#2029).
 */
function answer(textOut: string, inner: unknown): MCPContent[] {
  const block: MCPContent = { type: "text", text: textOut };
  Object.defineProperty(block, "funnel", { value: inner, enumerable: false });
  return [block];
}

/**
 * The description's first sentences: when to call. The default routes by size (about 15 lines); the
 * `no-route` arm (#2347) asks for a lookup before any generic function, at any size.
 */
export function lookupLead(noRoute: boolean): string {
  return noRoute
    ? "Call once before writing a generic function, whatever its size: a standard, a format, a parser, a hash, or an algorithm with rules. Not for this project's own logic."
    : "Call once before writing a generic function of more than about 15 lines: a standard, a format, a parser, a hash, or an algorithm with many rules. Not for this project's own logic, and not for code you can write correctly in 15 lines.";
}

/** What the glue arm adds to the tool's description (#2347, ruling 5). */
export const GLUE_LEAD =
  " When a module would do the core but needs a few lines around it (an options object, a returned object to drive, arguments to convert), give `glue` and each candidate runs behind it.";

/**
 * Whether a card says its module cannot be called with plain arguments as they are: it returns an
 * object or a function, or takes an options object (the glue arm's hint, ruling 5).
 */
export function needsGlue(card: string): boolean {
  // A card's first line: `pkg@v › name(params) → Return [entry]`; the return is not always given.
  const head = (card.split("\n")[0] ?? "").replace(/(?:\s*\[[^\]]*\])+\s*$/, "");
  const arrow = head.lastIndexOf(" → ");
  const open = head.indexOf("(");
  const params = open < 0 ? "" : head.slice(open + 1, arrow < 0 ? head.lastIndexOf(")") : arrow);
  const ret = arrow < 0 ? "" : head.slice(arrow + 3).trim();
  const takesOptions = /\b(?:options|opts|config|settings)\b/i.test(params);
  const returnsThing =
    /^(?:\{|\(|object\b|Map<|Set<|Promise<)/.test(ret) ||
    (/^[A-Z]/.test(ret) &&
      !/^(?:String|Number|Boolean|BigInt|Array|Uint8Array|Date|RegExp|Record)\b/.test(ret));
  return takesOptions || returnsThing;
}

export function makeLookupTool(
  deps: ModuleToolDeps = defaultModuleDeps,
  env: NodeJS.ProcessEnv = process.env,
): ToolModule {
  const packFirst = projectArm(undefined, env).settings.packFirst;
  const glueArm = projectArm(undefined, env).settings.glue;
  const find = makeFindModulesTool(deps, { packFirst });
  return {
    name: "yakcc_lookup",
    description: `${lookupLead(projectArm(undefined, env).settings.noRoute)} Give the need in a sentence and two or more example calls taken from the task; each candidate is run on them. The answer says reuse (fetch it with yakcc_get_module), none (write it yourself and do not search again), ambiguous (add an example that tells them apart), or unread (decide from the cards).${glueArm ? GLUE_LEAD : ""}`,
    inputSchema: {
      type: "object",
      properties: {
        need: {
          type: "string",
          description:
            "What the code must do, in one or two sentences: inputs, output, the behavior that matters.",
        },
        examples: {
          type: "array",
          maxItems: 20,
          description: `Example calls from the task: { "args": [...], "returns": value } or { "args": [...], "throws": true }. ${EXAMPLES_JSON}`,
          items: {
            type: "object",
            properties: { args: { type: "array" }, returns: {}, throws: { type: "boolean" } },
            required: ["args"],
          },
        },
        postconditions: {
          type: "array",
          maxItems: 10,
          items: { type: "string" },
          description:
            "Optional (out, ...args) => boolean checks for what a value cannot say; a bare expression over out and args is read as one.",
        },
        k: { type: "number", description: "How many candidates (1-10, default 5)." },
        ...(glueArm
          ? {
              glue: {
                type: "string",
                description:
                  "Optional, when a module would do the core but cannot be called with your examples' arguments: a function expression (lib, ...args) => result, where lib is the candidate's export and args are an example's arguments. Each candidate runs as glue(candidate, ...args). Keep it short: glue that does the job without the module, or fits several modules, decides nothing.",
              },
            }
          : {}),
      },
      required: ["need"],
    },
    async handler(args: unknown, http: HttpClient): Promise<MCPContent[]> {
      const a = (args ?? {}) as Record<string, unknown>;
      const need = typeof a.need === "string" ? a.need : "";
      const examples = Array.isArray(a.examples) ? (a.examples as ModuleExample[]) : [];
      const posts = Array.isArray(a.postconditions) ? (a.postconditions as string[]) : [];
      const k = typeof a.k === "number" ? a.k : undefined;
      // The glue arm only (#2347, ruling 5); without the arm a glue argument is not read.
      const glue =
        glueArm && typeof a.glue === "string" && a.glue.trim() !== "" ? a.glue : undefined;
      const mode = lookupMode(env);
      // Fewer than MIN_EXAMPLES decides nothing whatever runs (decideByExamples), so it runs
      // nothing: it answers in the time of a search (#2346, steward 12-23 19:15: 1-example lookups
      // in cost run A took 5.3-5.5 s to say "give at least 2").
      const running = mode === "run" && examples.length >= MIN_EXAMPLES;
      const started = Date.now();
      const innerArgs: Record<string, unknown> = running
        ? {
            ...(posts.length > 0
              ? { spec: { need, examples, postconditions: posts } }
              : { need, examples }),
            // The budget covers the whole call, the search and the first loads included.
            deadline: started + budgetFrom(env),
            ...(glue !== undefined ? { glue } : {}),
          }
        : { need };
      if (k !== undefined) innerArgs.k = k;
      const r = await find.handler(innerArgs, http);
      const raw = (r[0] as MCPContent | undefined)?.text ?? "";
      let inner: Record<string, unknown>;
      try {
        inner = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return r;
      }
      // No module index (#2347, lane:c 12-22): a registry seeded with blocks but no root catalog
      // (`init --no-seed`, then the bundled seed) has nothing to look up, and in local mode the
      // commons is not asked. An error leaves the session nothing to act on; this decides none.
      if (inner.error === "index_unavailable") {
        const why = typeof inner.message === "string" ? inner.message : "";
        return answer(
          `Decision — none: this project's registry has no module index to search${why ? ` (${why})` : ""}. ${writeIt(env, "no module index")} Do not search again.`,
          { decision: "none", why: "index_unavailable", message: why },
        );
      }
      if (typeof inner.error === "string") return r;
      const candidates = (Array.isArray(inner.candidates) ? inner.candidates : []) as {
        id: string;
        module: string;
        closureTokens: number;
        examples?: Run;
        got?: { args: string; expected: string; returns?: string; throws?: string }[];
      }[];
      let byId = new Map<string, ModuleEntry>();
      try {
        const index = await deps.loadIndex(http);
        byId = new Map(index.entries.map((e) => [e.id, e]));
        if (mode !== "run" && examples.length > 0) {
          // The fast arm's static fit: declared parameter kinds against the examples' arguments.
          const fitted: { c: (typeof candidates)[number]; fits: boolean }[] = [];
          for (const c of candidates) {
            const e = byId.get(c.id);
            const own = e === undefined ? undefined : index.sources[e.closure[0] as string];
            const sig =
              own === undefined || e === undefined
                ? null
                : await rootSignature(own, e.name).catch(() => null);
            // A value, not a function, never fits; a root whose parameters cannot be read might.
            const isValue = /\(a value\)/.test(c.module.split("\n")[0] ?? "");
            fitted.push({
              c,
              fits: isValue ? false : sig === null ? true : kindsAdmit(sig, examples),
            });
          }
          const fitting = fitted.filter((f) => f.fits);
          const decision = fitting.length === 0 ? "none" : "unread";
          const shown = decision === "none" ? fitted.slice(0, 2) : fitting;
          const body = shown.map((f, i) => card(i + 1, f.c, byId.get(f.c.id), f.fits));
          const head =
            decision === "none"
              ? `Decision — none: no candidate's declared parameters admit your examples' arguments. ${writeIt(env)} Nearest:`
              : `Decision — unread: ${fitting.length} candidate${fitting.length === 1 ? "" : "s"} fit your examples' types; nothing was run. Reuse one only if its card states your need.`;
          return answer([head, ...body, `(${Date.now() - started} ms)`].join("\n"), {
            ...inner,
            decision: decision === "unread" ? "unverified" : "none",
          });
        }
      } catch {
        // Cards without what the index adds (reach, tests) are still cards.
      }
      const glued = inner.decision === "reuse" && inner.glue === true;
      // Its own decision in the funnel (ruling 5): a reuse verified through the session's glue.
      if (glued) inner.decision = "reuse-with-glue";
      const decision = typeof inner.decision === "string" ? inner.decision : "unverified";
      const word = DECISION_WORD[decision] ?? decision;
      const why = typeof inner.why === "string" ? inner.why : "";
      const fetch = typeof inner.fetch === "string" ? inner.fetch : undefined;
      const lead =
        word === "reuse"
          ? `Decision — reuse ${String(inner.id)}${glued ? " with your glue" : ""}: ${why}${typeof inner.caveat === "string" ? ` Caveat: ${inner.caveat}` : ""}\nFetch it: ${fetch ?? `yakcc_get_module({ id: ${JSON.stringify(inner.id)}, into: "<your file>" })`}`
          : word === "none"
            ? `Decision — none: ${why}. ${nearMissLine(candidates[0]) || "W"}${writeIt(env).slice(1)} Do not search again with a broader need.`
            : word === "ambiguous"
              ? `Decision — ambiguous: ${why}`
              : examples.length === 0
                ? "Decision — unread: no examples, so nothing was run. Reuse a candidate only if its card states your need; or call again with two example calls."
                : examples.length < MIN_EXAMPLES && mode === "run"
                  ? `Decision — unread: ${examples.length} example, so nothing was run; one example is matched by too much to decide. Reuse a candidate only if its card states your need; or call again with at least ${MIN_EXAMPLES} example calls.`
                  : `Decision — unread: ${why}`;
      const shownCards = (word === "reuse" ? candidates.slice(0, 3) : candidates).map((c, i) =>
        card(i + 1, c, byId.get(c.id)),
      );
      const extra: string[] = [];
      const ask = inner.ask as { distinguish?: unknown } | undefined;
      if (word === "ambiguous" && ask?.distinguish !== undefined)
        extra.push(`They differ on: ${JSON.stringify(ask.distinguish).slice(0, 600)}`);
      if (typeof inner.suspect === "string") extra.push(inner.suspect);
      // The glue arm, a lookup without glue that nothing passed (ruling 5): a candidate that ran
      // and whose card says it returns an object or a function, or takes an options object, may do
      // the core behind a few lines; say how to ask.
      if (glueArm && glue === undefined && (word === "none" || word === "unread")) {
        const needs = candidates.filter(
          (c) => c.examples?.executable === true && needsGlue(c.module),
        );
        if (needs.length > 0)
          extra.push(
            `Needs glue: ${needs
              .slice(0, 3)
              .map((c) => c.id)
              .join(
                ", ",
              )} ${needs.length === 1 ? "returns" : "return"} an object or a function, or ${needs.length === 1 ? "takes" : "take"} options, so ${needs.length === 1 ? "it" : "they"} cannot be called with your arguments as they are. If one does the core, call again with \`glue\`: (lib, ...args) => result.`,
          );
      }
      return answer(
        [lead, ...shownCards, ...extra, `(${Date.now() - started} ms)`].join("\n"),
        inner,
      );
    },
  };
}

export const lookupTool = makeLookupTool();
