// SPDX-License-Identifier: Apache-2.0
/**
 * The funnel event a yakcc tool call makes (DEC-FIELD-FEEDBACK-001, #2029). Pure: the server
 * passes the tool's name, its arguments, its parsed result and the time taken, and records what
 * comes back. Only counts, flags, codes and public root ids are taken: never the need's words,
 * an example's values, source text or a path.
 */

import { createHash } from "node:crypto";
import { isOwnPackage } from "@yakcc/hooks-base";
import { parseFeedback } from "./tools/feedback.js";

/** A public registry root: `<package>@<version>/<file>#<name>`, from the commons or the seed. */
const PUBLIC_ROOT = /^(@[^/@\s]+\/)?[^/@\s]+@[^/\s]+\/[^\s#]+#[^\s#]+$/;

export interface ToolEvent {
  readonly kind: "search" | "fetch" | "tool.error" | "unmet" | "said";
  readonly fields: Record<string, unknown>;
}

const SEARCH_TOOLS = new Set(["lookup", "find_modules", "resolve", "check_duplicates"]);
const FETCH_TOOLS = new Set(["get_module", "reference", "compile"]);

/** The tool's short name, as the registry writes it: `yakcc_find_modules` → `find_modules`. */
export function shortTool(name: string): string {
  return name.replace(/^yakcc_/, "");
}

/**
 * A root as an event may hold it: the id when public, else only that it is the user's own. A
 * versioned root of a package the project itself names is the user's own too (the steward's
 * ruling 3, #1667 12-23 14:40: a self-fetch is not reuse), and its id is not sent.
 * `projectRoot` defaults to the working directory, which is the project's for the MCP server.
 */
export function rootFields(
  id: unknown,
  projectRoot: string = process.cwd(),
): { root?: string; own?: boolean } {
  if (typeof id !== "string" || id === "") return {};
  return PUBLIC_ROOT.test(id) && id.length <= 200 && !isOwnPackage(projectRoot, id)
    ? { root: id }
    : { own: true };
}

/** `decideByExamples`' reason, as a code: its words are the tool's, but a code is what is sent. */
export function whyCode(why: unknown): string | undefined {
  if (typeof why !== "string") return undefined;
  if (/give at least/.test(why)) return "too-few-examples";
  // The glue arm's own reasons (#2347, ruling 5).
  if (/your glue reproduces every example without any module/.test(why)) return "glue-alone";
  if (/your glue reproduces every example with \d+ candidates/.test(why)) return "glue-several";
  if (/your glue is longer/.test(why)) return "glue-too-long";
  if (/the only candidate/.test(why)) return "only-one-passes";
  if (/the need names it/.test(why)) return "named";
  if (/calls every other candidate/.test(why)) return "entry-point";
  if (/candidates reproduce every example/.test(why)) return "several-pass";
  if (/no candidate reproduces/.test(why)) return "none-passes";
  if (/could be run/.test(why)) return "not-runnable";
  return "other";
}

const count = (v: unknown): number | undefined => (Array.isArray(v) ? v.length : undefined);
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};

function searchFields(tool: string, args: Record<string, unknown>, out: Record<string, unknown>) {
  const spec = obj(args.spec);
  const examples = count(args.examples) ?? count(spec.examples) ?? 0;
  const candidates = Array.isArray(out.candidates) ? (out.candidates as unknown[]).map(obj) : [];
  const runs = candidates.map((c) => obj(c.examples));
  const ran = runs.filter((r) => r.executable === true).length;
  const passed = runs.filter(
    (r) => typeof r.total === "number" && r.total > 0 && r.passed === r.total,
  ).length;
  let decision = typeof out.decision === "string" ? out.decision : undefined;
  if (decision === undefined) {
    if (tool === "resolve") decision = candidates.length === 0 ? "none" : "unverified";
    else if (tool === "check_duplicates") decision = count(out.links) ? "reuse" : "none";
    else decision = candidates.length === 0 ? "none" : "unverified";
  }
  const decided = candidates.find((c) => c.id === out.id);
  const decidedRun = obj(decided?.examples);
  // A reuse through the session's glue (the glue arm, #2347) names its root as a reuse does.
  const reused = decision === "reuse" || decision === "reuse-with-glue";
  return {
    tool,
    examples,
    spec: args.spec !== undefined,
    postconditions: count(spec.postconditions),
    recalled: candidates.length,
    ran: candidates.length > 0 ? ran : undefined,
    passed: candidates.length > 0 ? passed : undefined,
    decision,
    why: whyCode(out.why),
    ...(reused ? rootFields(out.id) : {}),
    closure:
      reused && typeof decided?.closureTokens === "number" ? decided.closureTokens : undefined,
    adapter: reused && decidedRun.adapter !== undefined ? true : undefined,
  };
}

function fetchFields(tool: string, args: Record<string, unknown>, out: Record<string, unknown>) {
  const id = out.id ?? out.root ?? out.atom_id ?? args.id ?? args.root;
  const written =
    typeof out.bundle === "string"
      ? out.bundle.length
      : typeof out.source === "string"
        ? out.source.length
        : typeof out.code === "string"
          ? out.code.length
          : undefined;
  return { tool, ...rootFields(id), chars: written, ok: true };
}

/** A value's kind, as the shape of an unmet need records it: never the value. */
function kindOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "object" && v !== null && "$date" in v) return "Date";
  return typeof v;
}

/** The search's outcome as the closed reason a need went unmet (REASON_CODES). */
function unmetReason(out: Record<string, unknown>): string {
  const candidates = Array.isArray(out.candidates) ? out.candidates.length : 0;
  if (candidates === 0) return "nothing-recalled";
  const why = whyCode(out.why);
  if (why === "none-passes") return "behaviour-differs";
  if (why === "not-runnable") return "not-runnable";
  return "other";
}

/**
 * The shape of a need nothing met (#2033, DEC-FIELD-FEEDBACK-001): its parameter types and result
 * type (the spec's, or the kinds of the first example's values), and the effects it asked for.
 * `shape` is the sha256 of that, so the same need in another project is the same shape;
 * `types` is the readable signature, kept on this machine. Never the need's words or an example's
 * values. Undefined when the call gives nothing to take a shape from.
 */
export function unmetFields(
  args: Record<string, unknown>,
  out: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const spec = obj(args.spec);
  const examples = (Array.isArray(spec.examples) ? spec.examples : args.examples) as unknown;
  const first = obj(Array.isArray(examples) ? examples[0] : undefined);
  const declared = Array.isArray(spec.inputs)
    ? (spec.inputs as unknown[]).map((i) => obj(i).type).filter((t) => typeof t === "string")
    : undefined;
  const inputs =
    declared !== undefined && declared.length > 0
      ? (declared as string[])
      : Array.isArray(first.args)
        ? (first.args as unknown[]).map(kindOf)
        : undefined;
  if (inputs === undefined) return undefined;
  const output =
    typeof spec.output === "string"
      ? spec.output
      : first.throws === true
        ? "throws"
        : "returns" in first
          ? kindOf(first.returns)
          : "unknown";
  const effects = Array.isArray(spec.effects)
    ? [...new Set((spec.effects as unknown[]).filter((e) => typeof e === "string"))].sort()
    : undefined;
  const shape = createHash("sha256")
    .update(JSON.stringify({ inputs, output, effects: effects ?? null }))
    .digest("hex");
  const types = `(${inputs.join(", ")}) => ${output}`;
  return {
    shape,
    arity: inputs.length,
    ...(effects !== undefined ? { effects: effects.map((e) => e.slice(0, 200)) } : {}),
    reason: unmetReason(out),
    types: types.length <= 200 ? types : `${types.slice(0, 199)}…`,
  };
}

/**
 * The events for one tool call: none for a tool the funnel does not follow (the atom lookups
 * and the shave tools); for an error, `tool.error` with its code, after a failed `fetch` for a
 * tool that writes. `payload` is the tool's first content block, parsed when it is
 * JSON; `isError` is the server's flag.
 */
export function eventForCall(
  name: string,
  args: Record<string, unknown>,
  payload: unknown,
  ms: number,
  isError: boolean,
): ToolEvent[] {
  const tool = shortTool(name);
  const out = obj(payload);
  const errorCode =
    typeof out.error === "string"
      ? out.error.slice(0, 200)
      : isError
        ? "internal_error"
        : undefined;
  const followed = SEARCH_TOOLS.has(tool) || FETCH_TOOLS.has(tool);
  if (errorCode !== undefined) {
    if (!followed) return [];
    const failed: ToolEvent = { kind: "tool.error", fields: { tool, code: errorCode } };
    return FETCH_TOOLS.has(tool)
      ? [{ kind: "fetch", fields: { tool, ok: false, ms: Math.round(ms) } }, failed]
      : [failed];
  }
  if (SEARCH_TOOLS.has(tool)) {
    const search = searchFields(tool, args, out);
    const events: ToolEvent[] = [{ kind: "search", fields: { ...search, ms: Math.round(ms) } }];
    // A module search that met nothing: the need's shape, for what to shave next (#2033). That is
    // `none` (candidates ran, none passed) and `unverified` because nothing could be run (nothing
    // recalled, or nothing runnable); not `unverified` for too few examples, which is no need.
    const metNothing =
      search.decision === "none" ||
      (search.decision === "unverified" && search.why === "not-runnable");
    const unmet =
      (tool === "find_modules" || tool === "lookup") && metNothing
        ? unmetFields(args, out)
        : undefined;
    if (unmet !== undefined) events.push({ kind: "unmet", fields: unmet });
    return events;
  }
  if (FETCH_TOOLS.has(tool))
    return [{ kind: "fetch", fields: { ...fetchFields(tool, args, out), ms: Math.round(ms) } }];
  if (tool === "feedback") {
    // What the model says (#2030): its code and outcome; a root as rootFields gives it; its own
    // words as `detail`, which the registry marks as never sent.
    const said = parseFeedback(args);
    if ("error" in said) return [];
    const { root, own } = rootFields(said.root);
    return [
      {
        kind: "said",
        fields: {
          about: said.about,
          code: said.code,
          ...(root !== undefined ? { root } : {}),
          ...(own === true ? { own } : {}),
          ...(said.outcome !== undefined ? { outcome: said.outcome } : {}),
          ...(said.detail !== undefined ? { detail: said.detail } : {}),
        },
      },
    ];
  }
  return [];
}
