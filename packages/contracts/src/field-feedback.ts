// SPDX-License-Identifier: Apache-2.0
/**
 * Field feedback (DEC-FIELD-FEEDBACK-001): the events a client of the library records as a request
 * moves through the reuse funnel, and the one registry that says what each may carry.
 *
 *   stated -> searched -> decided -> fetched -> kept, at some cost
 *
 * Emitters (the MCP server, the hooks), `yakcc stats` and a collector all read this file, so a
 * field metric and a lab metric of the same name are computed from the same events.
 *
 * Two rules hold for every kind:
 * - **Additive.** A kind or a code is never reused with a new meaning. A receiver keeps kinds,
 *   codes and fields it does not know.
 * - **Nothing a user wrote goes on the wire.** `wireEvent` keeps only the fields listed here as
 *   wire fields: counts, sizes, times, codes, and ids of public registry roots. Source text, a
 *   need's words, example values and paths are not fields of any kind.
 */

/** The envelope version that carries funnel events. Version 2 carries the edit hook's events. */
export const FIELD_FEEDBACK_SCHEMA_VERSION = 3 as const;

/** Why a search ended without a reuse, or what was wrong with a module: what the model says. */
export const REASON_CODES = [
  "nothing-recalled",
  "behaviour-differs",
  "too-large",
  "wrong-shape",
  "needs-fixed-options",
  "not-runnable",
  "licence",
  "unclear-result",
  "other",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

type FieldType = "number" | "boolean" | "string" | "code" | "strings";

/** One field of an event kind: its type, whether it must be there, and whether it may be sent. */
export interface FieldRule {
  readonly type: FieldType;
  readonly required?: boolean;
  /** Kept on this machine only (false), or also sent in `global` mode (true, the default). */
  readonly wire?: boolean;
  /** For `code` and `string` fields with a closed set of values. */
  readonly oneOf?: readonly string[];
}

// `check` (#2347 (ii)): no candidate reproduces the examples, but some return values of their shape.
const DECISIONS = [
  "reuse",
  "ambiguous",
  "none",
  "unverified",
  "error",
  "check",
  "same-result-examples",
  // The module index was still being built: nothing searched, nothing decided; ask again
  // (the steward, #1667 12-28 13:40). Its own outcome, never `none` or `unverified`.
  "building",
] as const;

/**
 * The registry: every event kind and its fields. `root` is a registry root's public id
 * (`<package>@<version>/<file>#<name>`); an emitter gives it only for a root that came from the
 * commons or the seed, and `own: true` for one shaved from the user's own code.
 */
export const EVENT_KINDS = {
  /** A session began. Its context is on the envelope. */
  "session.start": {},
  /** The prompt hook showed candidates for a request. */
  "prompt.cards": { shown: { type: "number", required: true } },
  /** A search tool was called. */
  search: {
    tool: { type: "string", required: true },
    examples: { type: "number", required: true },
    spec: { type: "boolean", required: true },
    postconditions: { type: "number" },
    recalled: { type: "number" },
    ran: { type: "number" },
    passed: { type: "number" },
    decision: { type: "code", required: true, oneOf: DECISIONS },
    why: { type: "string" },
    root: { type: "string" },
    own: { type: "boolean" },
    closure: { type: "number" },
    adapter: { type: "boolean" },
    ms: { type: "number", required: true },
  },
  /** A module or atom was written into the project. */
  fetch: {
    tool: { type: "string", required: true },
    root: { type: "string" },
    own: { type: "boolean" },
    closure: { type: "number" },
    chars: { type: "number" },
    ok: { type: "boolean", required: true },
    ms: { type: "number", required: true },
    /** The root fetched was one a `check` had just shown (#2347 (ii), the steward 00:45 UTC 12-28). */
    afterCheck: { type: "boolean" },
  },
  /** Code was written under a NONE. */
  none: {
    lines: { type: "number" },
    reason: { type: "code", oneOf: REASON_CODES },
  },
  /** The reuse gate held a write. */
  "gate.held": { why: { type: "string", required: true } },
  /** What the model reports. `detail` is its own words and never leaves the machine. */
  said: {
    about: { type: "code", required: true, oneOf: ["candidate", "module", "interface"] },
    code: { type: "code", required: true, oneOf: REASON_CODES },
    root: { type: "string" },
    /** A root shaved from the user's own code, sent without its id. */
    own: { type: "boolean" },
    /** About a fetched module: changed (adapted) or removed (discarded). */
    outcome: { type: "code", oneOf: ["adapted", "discarded"] },
    detail: { type: "string", wire: false },
  },
  /** What became of a fetched module by the end of the session. */
  kept: {
    root: { type: "string" },
    own: { type: "boolean" },
    verdict: { type: "code", required: true, oneOf: ["unchanged", "changed", "gone"] },
    called: { type: "boolean", required: true },
    /** Which text the fetch wrote (the fetch's ladder, #1667 12-26 17:45). */
    written: { type: "code", oneOf: ["readable", "types-unchecked", "emitter"] },
  },
  /** A need nothing met: its shape only. */
  unmet: {
    shape: { type: "string", required: true },
    arity: { type: "number", required: true },
    effects: { type: "strings" },
    reason: { type: "code", oneOf: REASON_CODES },
    /** The readable signature the shape hashes, `(string, number) => boolean`: never sent (#2033). */
    types: { type: "string", wire: false },
  },
  /** A yakcc tool failed. */
  "tool.error": {
    tool: { type: "string", required: true },
    code: { type: "string", required: true },
  },
  /**
   * What a global project's session end sent of what it wrote instead of reusing (the steward,
   * #1667 14:50 UTC 12-31): counts only, never a name, a path or code.
   */
  contributed: {
    writes: { type: "number" },
    atoms: { type: "number" },
    links: { type: "number" },
    verified: { type: "number" },
    sent: { type: "number" },
    failed: { type: "number" },
    refused: { type: "number" },
  },
  /** A session ended. */
  "session.end": {
    writes: { type: "number" },
    noneLines: { type: "number" },
    turns: { type: "number" },
    /** How many writes were made under a NONE (#2031). */
    noneWrites: { type: "number" },
    /** How many yakcc calls handed a module or an atom over (#2031). */
    fetched: { type: "number" },
    /**
     * Of the fetches the session's end settled, how many were still in the file and how many were
     * gone (#2634 item 10): reuse is counted from the kept ones.
     */
    fetchedKept: { type: "number" },
    fetchedRemoved: { type: "number" },
    /**
     * Lookups that answered `check`, and of the fetches of a root a `check` showed, how many were
     * kept and how many removed (#2347 (ii)): whether a `check` ends in a kept module.
     */
    checks: { type: "number" },
    fetchedAfterCheck: { type: "number" },
    fetchedAfterCheckKept: { type: "number" },
    fetchedAfterCheckRemoved: { type: "number" },
    /**
     * Of those, how many wrote the readable text with its types not checked, and how many the
     * emitter's text because the readable one was not ready in time (#1667 12-26 17:45).
     */
    fetchedTypesUnchecked: { type: "number" },
    fetchedEmitter: { type: "number" },
    /** yakcc_get_module calls answered "not ready yet, fetch again" (from the transcript). */
    fetchedNotReady: { type: "number" },
    // Spend and work (#2457), from the client's own record of the session (session-spend.ts).
    // Numbers and the model id only; dollars are the collector's, from its price table.
    /** False when the client's record held no usage: the token fields are then absent, not zero. */
    usageKnown: { type: "boolean" },
    inputTokens: { type: "number" },
    cacheReadTokens: { type: "number" },
    cacheWriteTokens: { type: "number" },
    /** Of the cache writes, those kept for an hour (priced at 2x input, against 1.25x). */
    cacheWrite1hTokens: { type: "number" },
    outputTokens: { type: "number" },
    /** The model with the most output tokens, and how many models answered. */
    model: { type: "string" },
    models: { type: "number" },
    /** API responses (distinct assistant messages); `turns` counts transcript lines, about twice as many. */
    requests: { type: "number" },
    toolCalls: { type: "number" },
    seconds: { type: "number" },
    /** Code lines written and files touched: the work the spend is read against. */
    linesWritten: { type: "number" },
    filesTouched: { type: "number" },
    /** True when the record was longer than the hook reads and only its end was counted. */
    partial: { type: "boolean" },
    /** The client's own total for the session, in its unit, when its record states one (#2457). */
    clientCost: { type: "number" },
    /** Of each token total, the part from requests over 100k context (a long-context rate, #2457). */
    longInputTokens: { type: "number" },
    longCacheReadTokens: { type: "number" },
    longCacheWriteTokens: { type: "number" },
    longCacheWrite1hTokens: { type: "number" },
    longOutputTokens: { type: "number" },
    /** A long request from a model with no observed long-context rate: priced at the normal rate. */
    longContextUnpriced: { type: "boolean" },
  },
} as const satisfies Record<string, Record<string, FieldRule>>;

export type EventKind = keyof typeof EVENT_KINDS;

/** A funnel event: when, what kind, the request it belongs to, and the kind's fields. */
export interface FunnelEvent {
  /** Milliseconds since the epoch. */
  readonly t: number;
  readonly kind: string;
  /** Groups the events of one user request: an opaque id, never the request's text. */
  readonly request?: string;
  readonly [field: string]: unknown;
}

/** Who was at work: what a north star is segmented by, so drift shows per model and prompt. */
export interface SessionContext {
  /** The MCP client's name and version, from `initialize`. */
  readonly client?: { readonly name: string; readonly version?: string };
  /** The model id, when the client gives one. */
  readonly model?: string;
  /** The discovery prompt's revision. */
  readonly promptRevision?: string;
  /** The searched catalog: how many roots, and its graph format. */
  readonly catalog?: { readonly roots: number; readonly format?: number };
  /** The experiment arm, when the project is in one. */
  readonly arm?: string;
  /**
   * Groups one install's sessions by project, so a field interval can be taken over projects as a
   * lab one is over tasks (#2457): 16 hex digits of a hash of the project's directory and a random
   * salt kept on this machine only. The same project gives the same value on one install and an
   * unrelated one anywhere else; the directory cannot be read back from it.
   */
  readonly project?: string;
  /**
   * A benchmark run's tags (#2793 P4): the kind of project a session works in, the agent that ran
   * it and the experiment it belongs to. A runner sets them from the environment
   * (`SESSION_TAG_ENV`); in normal use none is set and the envelope carries none of the three.
   */
  readonly projectType?: string;
  readonly agent?: string;
  readonly experiment?: string;
}

/** Each session tag and the variable a runner sets it from (#2793 P4). */
export const SESSION_TAG_ENV = {
  projectType: "YAKCC_PROJECT_TYPE",
  agent: "YAKCC_AGENT",
  experiment: "YAKCC_EXPERIMENT",
} as const;
export type SessionTag = keyof typeof SESSION_TAG_ENV;

/**
 * A tag's value is an id a runner chose, never text a user wrote: a lowercase letter or digit,
 * then letters, digits, `.`, `_` or `-`, 64 characters at most.
 */
export const SESSION_TAG_VALUE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * The session tags the environment sets. A variable that is unset, empty or not an id gives no
 * tag, so a normal session has none.
 */
export function sessionTagsFromEnv(
  env: Record<string, string | undefined>,
): Partial<Record<SessionTag, string>> {
  const tags: Partial<Record<SessionTag, string>> = {};
  for (const [tag, name] of Object.entries(SESSION_TAG_ENV) as [SessionTag, string][]) {
    const v = env[name];
    if (v !== undefined && SESSION_TAG_VALUE.test(v)) tags[tag] = v;
  }
  return tags;
}

export interface FunnelEnvelope {
  readonly schemaVersion: typeof FIELD_FEEDBACK_SCHEMA_VERSION;
  readonly sessionId: string;
  readonly emittedAt: number;
  readonly source: {
    readonly cliVersion: string;
    readonly platform: string;
    readonly nodeVersion: string;
  };
  readonly context: SessionContext;
  readonly events: readonly FunnelEvent[];
}

/** The longest string a wire field may hold: an id or a code, never a text. */
export const MAX_WIRE_STRING = 200;

const BASE_FIELDS = new Set(["t", "kind", "request"]);
const isShort = (x: unknown): x is string => typeof x === "string" && x.length <= MAX_WIRE_STRING;
const rulesOf = (kind: string): Record<string, FieldRule> | undefined =>
  Object.hasOwn(EVENT_KINDS, kind)
    ? (EVENT_KINDS[kind as EventKind] as Record<string, FieldRule>)
    : undefined;

function fieldError(name: string, rule: FieldRule, v: unknown): string | null {
  const isText = isShort;
  switch (rule.type) {
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? null : `${name} is not a number`;
    case "boolean":
      return typeof v === "boolean" ? null : `${name} is not a boolean`;
    case "strings":
      return Array.isArray(v) && v.every(isText) ? null : `${name} is not a list of short strings`;
    case "code":
      // A code this version does not know is kept: a newer client may say more.
      return isText(v) ? null : `${name} is not a code`;
    default:
      return isText(v) ? null : `${name} is not a string of at most ${MAX_WIRE_STRING} characters`;
  }
}

/** What is wrong with an event of a known kind; none for a kind this version does not know. */
export function funnelEventErrors(e: FunnelEvent): string[] {
  const errors: string[] = [];
  if (typeof e.t !== "number" || !Number.isFinite(e.t)) errors.push("t is not a time");
  if (typeof e.kind !== "string" || e.kind === "") return [...errors, "kind is missing"];
  if (e.request !== undefined && fieldError("request", { type: "string" }, e.request))
    errors.push("request is not a short string");
  const rules = rulesOf(e.kind);
  if (rules === undefined) return errors;
  for (const [name, rule] of Object.entries(rules)) {
    const v = e[name];
    if (v === undefined) {
      if (rule.required) errors.push(`${e.kind}: ${name} is required`);
      continue;
    }
    const bad = fieldError(name, rule, v);
    if (bad !== null) errors.push(`${e.kind}: ${bad}`);
  }
  return errors;
}

/**
 * The event as it may leave the machine: for a known kind, only its registered wire fields; an
 * event of an unknown kind is not sent, since nothing says what its fields hold. Null when there
 * is nothing to send or the event is not valid.
 */
export function wireEvent(e: FunnelEvent): FunnelEvent | null {
  const rules = rulesOf(e.kind);
  if (rules === undefined || funnelEventErrors(e).length > 0) return null;
  const out: Record<string, unknown> = { t: e.t, kind: e.kind };
  if (e.request !== undefined) out.request = e.request;
  for (const [name, rule] of Object.entries(rules)) {
    if (rule.wire === false || e[name] === undefined) continue;
    out[name] = e[name];
  }
  return out as FunnelEvent;
}

/** The verdict on an envelope a collector receives. */
export interface EnvelopeVerdict {
  readonly ok: boolean;
  readonly errors: readonly string[];
  /** Kinds this version does not know: kept by a receiver, never a reason to refuse. */
  readonly unknownKinds: readonly string[];
}

/**
 * Check an envelope as a collector would: its frame, each known kind's fields, that no field the
 * registry keeps on the machine was sent, and that a field it does not know is a count, a flag or
 * a short string. Unknown kinds pass.
 */
export function validateFunnelEnvelope(x: unknown): EnvelopeVerdict {
  const errors: string[] = [];
  const unknownKinds = new Set<string>();
  const o = (x ?? {}) as Record<string, unknown>;
  if (o.schemaVersion !== FIELD_FEEDBACK_SCHEMA_VERSION)
    errors.push(`schemaVersion is not ${FIELD_FEEDBACK_SCHEMA_VERSION}`);
  if (typeof o.sessionId !== "string" || o.sessionId === "") errors.push("sessionId is missing");
  if (typeof o.emittedAt !== "number") errors.push("emittedAt is not a time");
  if (typeof o.source !== "object" || o.source === null) errors.push("source is missing");
  if (typeof o.context !== "object" || o.context === null) errors.push("context is missing");
  else
    for (const tag of Object.keys(SESSION_TAG_ENV)) {
      const v = (o.context as Record<string, unknown>)[tag];
      if (v !== undefined && !(typeof v === "string" && SESSION_TAG_VALUE.test(v)))
        errors.push(`context.${tag} is not a tag`);
    }
  if (!Array.isArray(o.events))
    return { ok: false, errors: [...errors, "events is not a list"], unknownKinds: [] };
  o.events.forEach((raw, i) => {
    const e = (raw ?? {}) as FunnelEvent;
    for (const m of funnelEventErrors(e)) errors.push(`events[${i}]: ${m}`);
    const rules = typeof e.kind === "string" ? rulesOf(e.kind) : undefined;
    if (rules === undefined) {
      if (typeof e.kind === "string" && e.kind !== "") unknownKinds.add(e.kind);
      return;
    }
    for (const name of Object.keys(e)) {
      if (BASE_FIELDS.has(name)) continue;
      const rule = rules[name];
      // A field a newer client added is kept, as long as it is a count, a flag or a short id.
      if (rule === undefined) {
        const v = (e as Record<string, unknown>)[name];
        const short = typeof v === "number" || typeof v === "boolean" || isShort(v);
        if (!short && !(Array.isArray(v) && v.every(isShort)))
          errors.push(`events[${i}]: ${e.kind}.${name} is not a count, a flag or a short string`);
      } else if (rule.wire === false) errors.push(`events[${i}]: ${e.kind}.${name} is not sent`);
    }
  });
  return { ok: errors.length === 0, errors, unknownKinds: [...unknownKinds].sort() };
}
