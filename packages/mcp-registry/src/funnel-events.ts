// SPDX-License-Identifier: Apache-2.0
/**
 * The funnel event a yakcc tool call makes (DEC-FIELD-FEEDBACK-001, #2029). Pure: the server
 * passes the tool's name, its arguments, its parsed result and the time taken, and records what
 * comes back. Only counts, flags, codes and public root ids are taken: never the need's words,
 * an example's values, source text or a path.
 */

/** A public registry root: `<package>@<version>/<file>#<name>`, from the commons or the seed. */
const PUBLIC_ROOT = /^(@[^/@\s]+\/)?[^/@\s]+@[^/\s]+\/[^\s#]+#[^\s#]+$/;

export interface ToolEvent {
  readonly kind: "search" | "fetch" | "tool.error";
  readonly fields: Record<string, unknown>;
}

const SEARCH_TOOLS = new Set(["find_modules", "resolve", "check_duplicates"]);
const FETCH_TOOLS = new Set(["get_module", "reference", "compile"]);

/** The tool's short name, as the registry writes it: `yakcc_find_modules` → `find_modules`. */
export function shortTool(name: string): string {
  return name.replace(/^yakcc_/, "");
}

/** A root as an event may hold it: the id when public, else only that it is the user's own. */
export function rootFields(id: unknown): { root?: string; own?: boolean } {
  if (typeof id !== "string" || id === "") return {};
  return PUBLIC_ROOT.test(id) && id.length <= 200 ? { root: id } : { own: true };
}

/** `decideByExamples`' reason, as a code: its words are the tool's, but a code is what is sent. */
export function whyCode(why: unknown): string | undefined {
  if (typeof why !== "string") return undefined;
  if (/give at least/.test(why)) return "too-few-examples";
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
    ...(decision === "reuse" ? rootFields(out.id) : {}),
    closure:
      decision === "reuse" && typeof decided?.closureTokens === "number"
        ? decided.closureTokens
        : undefined,
    adapter: decision === "reuse" && decidedRun.adapter !== undefined ? true : undefined,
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
  if (SEARCH_TOOLS.has(tool))
    return [{ kind: "search", fields: { ...searchFields(tool, args, out), ms: Math.round(ms) } }];
  if (FETCH_TOOLS.has(tool))
    return [{ kind: "fetch", fields: { ...fetchFields(tool, args, out), ms: Math.round(ms) } }];
  return [];
}
