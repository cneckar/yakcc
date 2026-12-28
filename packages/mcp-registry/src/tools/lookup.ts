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
  /** The checks it fails: "examples[i]", "postconditions[j] on examples[i]". */
  readonly failed?: readonly string[];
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
        got?: readonly {
          args: string;
          expected: string;
          returns?: string;
          throws?: string;
          postconditions?: readonly number[];
        }[];
      }
    | undefined,
  posts: readonly string[] = [],
): string {
  const r = c?.examples;
  if (c === undefined || r === undefined || r.executable !== true) return "";
  const total = r.total ?? 0;
  if (total < 3 || r.passed !== total - 1) return "";
  const g = c.got?.[0];
  const post = g?.postconditions?.[0];
  const miss =
    g === undefined
      ? ""
      : post !== undefined && g.throws === undefined && g.returns === g.expected
        ? // It returns the expected value there: what fails is a postcondition (set 1 on the pin, 12-27).
          ` On ${g.args} it returns ${g.returns}, as you expected, but your postcondition \`${(posts[post] ?? `postconditions[${post}]`).slice(0, 160)}\` fails there. If the postcondition does not hold on every example, fix it and search again.`
        : ` On ${g.args} you expected ${g.expected}; it ${g.throws !== undefined ? `throws ${g.throws}` : `returns ${g.returns}`}. If your expected value is the wrong one, fetch it.`;
  return `The closest, ${c.id}, reproduces ${r.passed} of ${total}.${miss} If the one it misses is a case your code can handle around it (an invalid input, a format), fetch it and do that. Otherwise w`;
}

/**
 * One differing example (#2347, steward 21:50 UTC 12-28, ruling 2; the `one-off-check` arm): the
 * first-ranked candidate reproduces every example but one, and at least two. On set 4, 31 answers
 * of `none` recalled the right module at rank 1 and showed its value beside the session's under the
 * headline "write it yourself"; 28 of the 30 shown wrote it. The answer is a `check`: the one
 * example, the module's value beside the session's, which of the two to verify and how. No reuse
 * is decided. A value the module answers with `undefined` or a throw where the session expected
 * `null` or a throw is the same case (ruling 3). Undefined where it does not apply: a failure that
 * is a postcondition on the expected value has its own line.
 */
export function oneOffLead(
  c:
    | {
        id: string;
        examples?: Run;
        got?: readonly {
          args: string;
          expected: string;
          returns?: string;
          throws?: string;
          postconditions?: readonly number[];
        }[];
      }
    | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { text: string; outputs: { args: string; expected: string; returns: string }[] } | undefined {
  const r = c?.examples;
  if (c === undefined || r === undefined || r.executable !== true) return undefined;
  const total = r.total ?? 0;
  const passed = r.passed ?? 0;
  if (total < 3 || passed !== total - 1 || passed < 2) return undefined;
  const g = c.got?.[0];
  if (g === undefined) return undefined;
  if (g.throws === undefined && g.returns === g.expected) return undefined;
  const shown = (v: string | undefined) =>
    v === undefined || v === '{"$type":"undefined"}' ? "undefined" : v;
  const returns = shown(g.returns);
  const theirs = g.throws !== undefined ? `throws ${g.throws}` : `returns ${returns}`;
  // Input the need may not define: one side gives no value (undefined, null, a throw). The input
  // line comes first then, and where the session expected no value there is no value to verify.
  const nothing = (v: string) => v === "undefined" || v === "null" || /^throws?\b/.test(v);
  const expectedNothing = nothing(g.expected);
  const undefinedInput = expectedNothing || g.throws !== undefined || nothing(returns);
  const value = `If you worked out ${g.expected} yourself, the module's run is the better evidence: check its value against what the need defines (a reference implementation or a published test vector), not against your own arithmetic.`;
  const input = `If ${g.args} is input the need does not define (an invalid input), drop that example and handle that input around the module as your need says.`;
  const verify = expectedNothing
    ? input
    : undefinedInput
      ? `${input} ${value}`
      : `${value} ${input}`;
  const write = writeIt(env);
  const text = [
    `Decision — check: ${c.id} reproduces ${passed} of your ${total} examples. It differs on one:`,
    `   on ${g.args} it ${theirs} (you expected ${g.expected})`,
    `Verify that one example before you decide; nothing was decided for you. ${verify}`,
    `If the module is right there, fetch it with yakcc_get_module({ id: "${c.id}", into: "<your file>" }). If your value is right and the need defines it, the module does something else: ${write.slice(0, 1).toLowerCase()}${write.slice(1)}`,
  ].join("\n");
  return { text, outputs: [{ args: g.args, expected: g.expected, returns: theirs }] };
}

/**
 * For a candidate whose only failed checks are the session's postconditions (#2634, steward 12-26
 * 13:20): the line naming the first such postcondition and the example it failed on. Undefined when
 * it fails an example's own value, or nothing.
 */
export function postconditionOnlyLine(
  c: { readonly id: string; readonly examples?: Run },
  examples: readonly { args?: unknown }[],
  posts: readonly string[],
): string | undefined {
  const failed = c.examples?.executable ? (c.examples.failed ?? []) : [];
  if (failed.length === 0) return undefined;
  const parsed = failed.map((l) => /^postconditions\[(\d+)\] on examples\[(\d+)\]$/.exec(l));
  if (parsed.some((m) => m === null)) return undefined;
  const [, j, i] = parsed[0] as RegExpExecArray;
  const post = posts[Number(j)];
  const ex = examples[Number(i)];
  if (post === undefined || ex === undefined) return undefined;
  const args = (JSON.stringify(ex.args ?? []) ?? "[]").slice(0, 120);
  return `${c.id} passes every example; it fails your postcondition \`${post.slice(0, 160)}\` on ${args}${failed.length > 1 ? ` (and ${failed.length - 1} more check${failed.length > 2 ? "s" : ""} of your postconditions)` : ""}: check the postcondition.`;
}

/** Every string anywhere in a value (arrays and plain objects walked). */
function stringsIn(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
  else if (v !== null && typeof v === "object")
    for (const x of Object.values(v as Record<string, unknown>)) stringsIn(x, out);
  return out;
}

/**
 * True when the examples pass strings and every one of them is ASCII (#2634 item 9, the steward
 * 12-25 18:45): a check on them cannot tell apart what differs only outside ASCII, such as which
 * encoding a string is hashed in.
 */
export function asciiOnly(examples: readonly { args?: unknown }[]): boolean {
  const strings = examples.flatMap((e) => stringsIn(e.args));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the ASCII range is the point
  return strings.length > 0 && strings.every((t) => /^[\x00-\x7f]*$/.test(t));
}

/** A need that names an encoding or Unicode: there, ASCII examples cannot decide. */
export function namesEncoding(need: string): boolean {
  return /\b(utf-?8|utf-?16|unicode|encod(e|es|ed|ing)|non-?ascii|emoji|code ?points?|multi-?byte|charset|character set)\b/i.test(
    need,
  );
}

/** What to say when the examples were ASCII only (#2634 item 9). */
export const ASCII_ONLY_LINE =
  "Verified on ASCII text only: every string in your examples is ASCII, so what differs only outside ASCII (an encoding, accents, emoji) was not checked.";

/** One candidate's card: three or four short lines. */
export function card(
  n: number,
  c: {
    id: string;
    module: string;
    closureTokens?: number;
    writesLines?: number;
    writesUpToLines?: number;
    examples?: Run;
  },
  entry: ModuleEntry | undefined,
  fits?: boolean,
): string {
  const { head, says } = headOf(c.module);
  // What a fetch writes, where the server knows it (#2634 item 13); before that, at most the
  // emitter's raw text; never an estimate shown as a measure (the steward, #1667 12-27 08:00: a
  // closure-token estimate said ~27 lines for a fetch that wrote 4,207).
  const size =
    c.writesLines !== undefined
      ? `${c.writesLines} lines`
      : c.writesUpToLines !== undefined
        ? `up to ${c.writesUpToLines} lines`
        : "size not made yet";
  const out = [`${n}. ${head}   [${reachLabel(entry)}]   ${testsLabel(entry)}   ${size}`];
  if (says) out.push(`   ${says}`);
  const ran = runLabel(c.examples, fits);
  if (ran !== undefined) out.push(`   ${ran}`);
  out.push(`   id: ${c.id}`);
  return out.join("\n");
}

const DECISION_WORD: Record<string, string> = {
  reuse: "reuse",
  ambiguous: "ambiguous",
  none: "none",
  unverified: "unread",
  check: "check",
  "same-result-examples": "same-result-examples",
};

/**
 * The `check` answer's lead (#2347 (ii), the steward 00:45 UTC 12-28): each candidate's contract line
 * and its outputs beside the session's expected values. Where two give different outputs on the same
 * arguments the answer says so, so that the choice is made by what each function is, not by shape.
 */
export function checkLead(
  check: readonly {
    id: string;
    contract: string;
    outputs: readonly { args: string; expected: string; returns: string }[];
  }[],
  differ: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const lines = [
    `Decision — check: no candidate reproduces your expected values, but ${check.length === 1 ? "this one returns values" : `these ${check.length} return values`} of the same shape on your arguments. Your expected values may be the wrong ones.`,
  ];
  check.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.id}: ${c.contract}`);
    for (const o of c.outputs.slice(0, 4))
      lines.push(`   on ${o.args} it returns ${o.returns} (you expected ${o.expected})`);
  });
  if (differ)
    lines.push(
      "These candidates give different outputs on the same arguments: they do different things. Choose by what each function is (its contract line above), not by the shape of its output.",
    );
  lines.push(
    `If one candidate's outputs are what the need describes, your expected values are wrong: fetch it with yakcc_get_module({ id: "<its id>", into: "<your file>" }). Otherwise ${writeIt(env).slice(0, 1).toLowerCase()}${writeIt(env).slice(1)}`,
  );
  return lines.join("\n");
}

/**
 * The answer. It opens with "Decision" (a capital letter, so the server never reads it as an
 * error code) and carries find_modules' own result, unserialized, for the funnel (#2029).
 */
/** How long a lookup waits for the module index before it says the index is being built. */
export const BUILDING_WAIT_MS = 3_500;
/** A build seen under way is given this long to finish before the lookup says it is building. */
export const BUILDING_GRACE_MS = 1_000;

function answer(textOut: string, inner: unknown): MCPContent[] {
  const block: MCPContent = { type: "text", text: textOut };
  Object.defineProperty(block, "funnel", { value: inner, enumerable: false });
  return [block];
}

/**
 * The description's first sentences: when to call. The default routes by size (about 15 lines); the
 * `no-route` arm (#2347) asks for a lookup before any generic function, at any size.
 */
/**
 * The head of a `reuse` answer. Its first line, "Decision — reuse <id>: …", is read by four others: the
 * edit hook's reuse gate, the ship gate, B18's harness and the packed-install smoke
 * (`reuse-head.test.ts` checks each reader's own pattern against it).
 */
export function reuseHead(
  id: string,
  why: string,
  opts: { caveat?: string | undefined; ascii?: boolean; fetch?: string | undefined } = {},
): string {
  const caveat = opts.caveat !== undefined ? ` Caveat: ${opts.caveat}` : "";
  const ascii = opts.ascii ? `\n${ASCII_ONLY_LINE}` : "";
  const fetch =
    opts.fetch ?? `yakcc_get_module({ id: ${JSON.stringify(id)}, into: "<your file>" })`;
  return `Decision — reuse ${id}: ${why}${caveat}${ascii}\nFetch it: ${fetch}`;
}

export function lookupLead(noRoute: boolean): string {
  return noRoute
    ? "Call once before writing a generic function, whatever its size: a standard, a format, a parser, a hash, or an algorithm with rules. Not for this project's own logic."
    : "Call once before writing a generic function of more than about 15 lines: a standard, a format, a parser, a hash, or an algorithm with many rules. Not for this project's own logic, and not for code you can write correctly in 15 lines.";
}

export function makeLookupTool(
  deps: ModuleToolDeps = defaultModuleDeps,
  env: NodeJS.ProcessEnv = process.env,
): ToolModule {
  const packFirst = projectArm(undefined, env).settings.packFirst;
  const find = makeFindModulesTool(deps, { packFirst });
  return {
    name: "yakcc_lookup",
    description: `${lookupLead(projectArm(undefined, env).settings.noRoute)} Give the need in a sentence and two or more example calls taken from the task; each candidate is run on them. The answer says reuse (fetch it with yakcc_get_module), none (write it yourself and do not search again), ambiguous (add an example that tells them apart), or unread (decide from the cards).`,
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
      },
      required: ["need"],
    },
    async handler(args: unknown, http: HttpClient): Promise<MCPContent[]> {
      const a = (args ?? {}) as Record<string, unknown>;
      const need = typeof a.need === "string" ? a.need : "";
      const examples = Array.isArray(a.examples) ? (a.examples as ModuleExample[]) : [];
      const posts = Array.isArray(a.postconditions) ? (a.postconditions as string[]) : [];
      const k = typeof a.k === "number" ? a.k : undefined;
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
          }
        : { need };
      if (k !== undefined) innerArgs.k = k;
      // An index still being built is not waited for (the steward, #1667 12-28 13:40): the lookup
      // says so at once, with when to ask again and how far the build is, and decides nothing. A
      // root missing from a partial index would read as "nothing fits", and waiting out a build
      // (11 s on two packages) is how a client's limit is hit. An index that loads within the
      // wait (a file, or the build's last roots) is searched as usual.
      if (deps.indexBuilding !== undefined) {
        const loaded = deps.loadIndex(http).then(
          () => true,
          () => true,
        );
        let done = false;
        void loaded.then(() => {
          done = true;
        });
        // Until the index loads, or a build is seen under way (the catalog is read before it
        // starts), within the wait.
        const waited = Date.now();
        let build: ReturnType<NonNullable<typeof deps.indexBuilding>> = null;
        while (!done && Date.now() - waited < BUILDING_WAIT_MS) {
          await Promise.race([loaded, new Promise((res) => setTimeout(res, 100))]);
          build = done ? null : deps.indexBuilding();
          if (build !== null && Date.now() - waited >= BUILDING_GRACE_MS) break;
        }
        if (build !== null) {
          const retryAfterSeconds = build.secondsLeft;
          const progress = { done: build.done, total: build.total };
          return answer(
            JSON.stringify({
              index: "building",
              retryAfterSeconds,
              progress,
              note: `This project's module index is being built (${build.done} of ${build.total} roots embedded), so nothing was searched and nothing decided. Ask again in about ${retryAfterSeconds} s, with the same arguments.`,
            }),
            { decision: "building", why: "index-building", candidates: [], progress },
          );
        }
      }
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
        writesLines?: number;
        writesUpToLines?: number;
        examples?: Run;
        got?: {
          args: string;
          expected: string;
          returns?: string;
          throws?: string;
          postconditions?: number[];
        }[];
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
      const ascii = running && projectArm(undefined, env).settings.asciiAsk && asciiOnly(examples);
      // A need that names an encoding, checked on ASCII alone: ask for one example outside ASCII
      // before deciding reuse (#2634 item 9: a CRC-32 "of a string's UTF-8 bytes" passed three
      // ASCII examples and hashed UTF-16 code units).
      if (ascii && inner.decision === "reuse" && namesEncoding(need)) {
        const id = String(inner.id);
        return answer(
          [
            `Decision — ambiguous: ${id} reproduces every example, but every string in them is ASCII and the need names an encoding. Call again with one more example whose text is not ASCII (an accented letter, CJK or an emoji), with the value the need asks for.`,
            ...candidates.slice(0, 3).map((c, i) => card(i + 1, c, byId.get(c.id))),
            `(${Date.now() - started} ms)`,
          ].join("\n"),
          { ...inner, decision: "ambiguous", why: "ascii-only", reuseOnAscii: id },
        );
      }
      const oneOff =
        inner.decision === "none" && projectArm(undefined, env).settings.oneOffCheck
          ? oneOffLead(candidates[0], env)
          : undefined;
      if (oneOff !== undefined && candidates[0] !== undefined) {
        const first = candidates[0];
        return answer(
          [
            oneOff.text,
            ...candidates.map((c, i) => card(i + 1, c, byId.get(c.id))),
            `(${Date.now() - started} ms)`,
          ].join("\n"),
          {
            ...inner,
            decision: "check",
            why: "one-off",
            noneWhy: inner.why,
            check: [
              {
                id: first.id,
                contract: (first.module.split("\n")[0] ?? first.id).slice(0, 300),
                outputs: oneOff.outputs,
              },
            ],
          },
        );
      }
      const decision = typeof inner.decision === "string" ? inner.decision : "unverified";
      const word = DECISION_WORD[decision] ?? decision;
      const why = typeof inner.why === "string" ? inner.why : "";
      const fetch = typeof inner.fetch === "string" ? inner.fetch : undefined;
      const lead =
        word === "reuse"
          ? reuseHead(String(inner.id), why, {
              caveat: typeof inner.caveat === "string" ? inner.caveat : undefined,
              ascii,
              fetch,
            })
          : word === "none"
            ? `Decision — none: ${why}. ${nearMissLine(candidates[0], posts) || "W"}${writeIt(env).slice(1)} Do not search again with a broader need.`
            : word === "ambiguous"
              ? `Decision — ambiguous: ${why}`
              : word === "same-result-examples"
                ? `Decision — same-result-examples: ${why}.`
                : word === "check" && Array.isArray(inner.check)
                  ? checkLead(
                      inner.check as Parameters<typeof checkLead>[0],
                      inner.checkDiffer === true,
                      env,
                    )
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
      if (word !== "reuse" && projectArm(undefined, env).settings.postconditionLine) {
        const line = candidates
          .map((c) => postconditionOnlyLine(c, examples, posts))
          .find((l) => l !== undefined);
        if (line !== undefined) extra.push(line);
      }
      return answer(
        [lead, ...shownCards, ...extra, `(${Date.now() - started} ms)`].join("\n"),
        inner,
      );
    },
  };
}

export const lookupTool = makeLookupTool();
