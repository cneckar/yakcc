// SPDX-License-Identifier: MIT
/**
 * The need-spec (#1854): what a caller needs from a module, stated so that a candidate can be
 * checked against it by running, not judged by reading.
 *
 * @decision DEC-NEED-SPEC-001
 * @title Search is decided by an executable need-spec; prose only recalls
 * @status accepted (#1854)
 * @rationale
 *   Prose cannot tell near modules apart. lodash's `cloneDeep` and `baseClone` read alike; the
 *   difference is that `baseClone(v)` without its flags shares nested objects. semver's
 *   `maxSatisfying` and `satisfies` both "match ranges"; one returns a version, the other a
 *   boolean. In real sessions (B18) the raw request ranked merge and flat-copy helpers above
 *   both clone functions. What separates them is behavior, so the need is stated as behavior:
 *   example calls and postconditions that run, and the host APIs it may use. The prose `need`
 *   finds candidates and never decides.
 *
 *   A need-spec is a checkable subset of SpecYak: `inputs`/`outputs` and `effects` are as there;
 *   `examples` and `postconditions` are the parts SpecYak leaves as prose
 *   (`propertyTests`, `postconditions: string[]`), made executable. Anything unstated is
 *   "don't care". Who writes the spec is left open: the coding model, or a dedicated (possibly
 *   tuned) spec writer. A spec is scored by running, so producers can be compared, and trained,
 *   without hand labels.
 */

/** One example call: arguments (tagged JSON), and the result, that it throws, or neither. */
export interface NeedExample {
  readonly args: readonly unknown[];
  /** The exact result (tagged JSON: `{ $date }`, `{ $map }`, `{ $set }`, `{ $bytes }` …). */
  readonly returns?: unknown;
  /** The call must throw. */
  readonly throws?: true;
}

/** A need-spec. */
export interface NeedSpec {
  /** One or two sentences: what it takes, what it returns, the behavior that matters. Recall only. */
  readonly need: string;
  /** Parameter names and TypeScript types, in order. */
  readonly inputs?: readonly { readonly name: string; readonly type: string }[];
  /** The result's TypeScript type. */
  readonly output?: string;
  /**
   * The host APIs the module may use (`[]`: none). Unstated: any. Names as the module index
   * reports them: "random", "io", "timers", "node:<builtin>" (e.g. "node:crypto"). "time" is
   * always allowed: the index says it for any use of `Date`, a clock read or date arithmetic.
   */
  readonly effects?: readonly string[];
  /** Example calls. Each candidate is run on every one. */
  readonly examples: readonly NeedExample[];
  /**
   * Executable postconditions: JavaScript function expressions `(out, ...args) => boolean`,
   * checked on every example that does not throw. `args` are the arguments as passed, after the
   * call (so `out !== args[0]` says the result is not the input). Must return `true`.
   */
  readonly postconditions?: readonly string[];
  /**
   * Examples kept apart from `examples` (#2022 step 3): not used to choose a candidate, only to
   * confirm one found with an argument fixed. Same shape as `examples`.
   */
  readonly heldOut?: readonly NeedExample[];
}

/** Limits that keep a spec cheap to run against many candidates. */
export const NEED_SPEC_LIMITS = {
  examples: 20,
  postconditions: 10,
  postconditionChars: 600,
} as const;

/** Why a value is not a need-spec, or the spec. */
export function validateNeedSpec(
  v: unknown,
):
  | { readonly ok: true; readonly spec: NeedSpec }
  | { readonly ok: false; readonly errors: string[] } {
  const errors: string[] = [];
  const o = v as Record<string, unknown> | null;
  if (typeof o !== "object" || o === null || Array.isArray(o))
    return { ok: false, errors: ["a need-spec is an object"] };
  if (typeof o.need !== "string" || o.need.trim().length === 0)
    errors.push("need must be a non-empty string");
  if (o.inputs !== undefined) {
    if (
      !Array.isArray(o.inputs) ||
      !o.inputs.every(
        (p) =>
          typeof p === "object" &&
          p !== null &&
          typeof (p as { name?: unknown }).name === "string" &&
          typeof (p as { type?: unknown }).type === "string",
      )
    )
      errors.push("inputs must be a list of { name, type }");
  }
  if (o.output !== undefined && typeof o.output !== "string") errors.push("output must be a type");
  if (
    o.effects !== undefined &&
    (!Array.isArray(o.effects) || !o.effects.every((e) => typeof e === "string"))
  )
    errors.push("effects must be a list of host API names");
  const posts = o.postconditions;
  if (posts !== undefined) {
    if (
      !Array.isArray(posts) ||
      posts.length > NEED_SPEC_LIMITS.postconditions ||
      !posts.every(
        (p) =>
          typeof p === "string" &&
          p.trim().length > 0 &&
          p.length <= NEED_SPEC_LIMITS.postconditionChars,
      )
    )
      errors.push(
        `postconditions must be at most ${NEED_SPEC_LIMITS.postconditions} function expressions of at most ${NEED_SPEC_LIMITS.postconditionChars} characters`,
      );
  }
  const checked = Array.isArray(posts) && posts.length > 0;
  const exampleList = (field: "examples" | "heldOut", list: unknown): void => {
    if (!Array.isArray(list) || list.length > NEED_SPEC_LIMITS.examples) {
      errors.push(`${field} must be a list of at most ${NEED_SPEC_LIMITS.examples}`);
      return;
    }
    list.forEach((e, i) => {
      const ex = e as Record<string, unknown> | null;
      if (typeof ex !== "object" || ex === null || !Array.isArray(ex.args))
        errors.push(`${field}[${i}] needs args: [...]`);
      else if (ex.throws !== undefined && ex.throws !== true)
        errors.push(`${field}[${i}].throws must be true when given`);
      else if (ex.throws === true && "returns" in ex)
        errors.push(`${field}[${i}] cannot both return and throw`);
      else if (ex.throws !== true && !("returns" in ex) && !checked)
        errors.push(`${field}[${i}] says nothing: give returns, throws: true, or postconditions`);
    });
  };
  exampleList("examples", o.examples);
  if (o.heldOut !== undefined) exampleList("heldOut", o.heldOut);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, spec: o as unknown as NeedSpec };
}
