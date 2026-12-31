// SPDX-License-Identifier: Apache-2.0
/**
 * Why an atom was written instead of an existing one, checked by running both (#2793 P5 (1);
 * the steward, #1667 12-29 22:26; DEC-REGISTRY-WRITTEN-INSTEAD-OF-001).
 *
 * A session that turns a candidate down gives a reason. For a reason about behaviour the link
 * records the example on which the two differ, and it is `verified` only when both were run on it
 * and returned different things (or one threw and the other did not). Otherwise it is
 * `unverified`, whatever the session said. On sets 4 and 5 the reason a declining session gave was
 * false when run in 182 of 806 sessions; in 104 of them a declined candidate returned exactly what
 * the session's own code returned on every input it cited (bench/B30-held-out-5/README.md, P5).
 *
 * A candidate that agrees with the new code on every example once its arguments are put in another
 * order is not a difference in behaviour but in shape: such a link stays `unverified` and says so,
 * because what the session needed was an adapter around the candidate (P5 (4)).
 *
 * `too-large` and `wrong-shape` are about the code, not its behaviour: `verified` records the two
 * sizes in code lines, or the two signatures, and needs no run.
 */
import { codeLines } from "@yakcc/contracts";
import type { WrittenInsteadOf } from "@yakcc/registry";
import { type Loaded, call, loadFunction } from "./behavior.js";

/** The reasons about behaviour, checked by running both. */
export const BEHAVIOUR_REASONS: ReadonlySet<string> = new Set(["behaviour-differs"]);

/** Who checks a link, as `observedBy` records it. */
export const WRITTEN_INSTEAD_CHECKER = "yakcc_written_instead@1";

/** At most this many argument orders are tried before a difference is called one of behaviour. */
const MAX_ORDERS = 24;

export interface WrittenInsteadClaim {
  readonly newRoot: string;
  readonly declinedRoot: string;
  readonly reason: string;
  /** The atom written: its source and the function's name in it. */
  readonly newCode: string;
  readonly newName: string;
  /** The atom declined: its source (a fetch text) and the function's name in it. */
  readonly declinedCode: string;
  readonly declinedName: string;
  /**
   * Argument lists to run both on, as JSON values in the codec's tagged forms: the example the
   * session cited first, then any others it gave (a lookup's examples). The first on which the two
   * differ is the one recorded.
   */
  readonly examples: readonly (readonly unknown[])[];
  /** For `wrong-shape`: the two declared signatures, as the catalog renders them. */
  readonly signatures?: { readonly new: string; readonly declined: string };
  readonly createdAt?: number;
}

/** A call's output as a JSON value; a key too large to keep is kept as the key. */
function outputOf(key: string): unknown {
  return key.startsWith("#") ? { $large: key } : (JSON.parse(key) as unknown);
}

function orders(n: number): number[][] {
  const out: number[][] = [];
  const walk = (prefix: number[], rest: number[]): void => {
    if (out.length >= MAX_ORDERS) return;
    if (rest.length === 0) {
      out.push(prefix);
      return;
    }
    for (const [i, x] of rest.entries())
      walk([...prefix, x], [...rest.slice(0, i), ...rest.slice(i + 1)]);
  };
  walk([], [...Array(n).keys()]);
  return out;
}

/** An order of the arguments under which `declined` returns what `written` does on every example. */
function agreesUnderSomeOrder(
  written: Loaded,
  declined: Loaded,
  examples: readonly (readonly unknown[])[],
): number[] | undefined {
  const mine = examples.map((args) => call(written, args));
  if (mine.some((r) => !r.ok)) return undefined;
  const n = examples[0]?.length ?? 0;
  for (const order of orders(n)) {
    if (order.every((j, i) => j === i)) continue;
    const agrees = examples.every((args, i) => {
      const r = call(
        declined,
        order.map((j) => args[j]),
      );
      const m = mine[i];
      return r.ok && m !== undefined && m.ok && r.key === m.key;
    });
    if (agrees) return order;
  }
  return undefined;
}

/** The link a claim earns: verified when a run (or the sizes, or the signatures) bears it out. */
export function checkWrittenInstead(claim: WrittenInsteadClaim): WrittenInsteadOf {
  const base = {
    newRoot: claim.newRoot,
    declinedRoot: claim.declinedRoot,
    reason: claim.reason,
    observedBy: WRITTEN_INSTEAD_CHECKER,
    ...(claim.createdAt !== undefined ? { createdAt: claim.createdAt } : {}),
  };
  const unverified = (why: string, more: Record<string, unknown> = {}): WrittenInsteadOf => ({
    ...base,
    status: "unverified",
    detail: { why, ...more },
  });

  if (claim.reason === "too-large") {
    const newLines = codeLines(claim.newCode);
    const declinedLines = codeLines(claim.declinedCode);
    return declinedLines > newLines
      ? { ...base, status: "verified", detail: { newLines, declinedLines } }
      : unverified("the declined atom is not larger", { newLines, declinedLines });
  }
  if (claim.reason === "wrong-shape") {
    const s = claim.signatures;
    if (s === undefined) return unverified("no signatures given");
    return s.new.trim() !== s.declined.trim()
      ? { ...base, status: "verified", detail: { signatures: { ...s } } }
      : unverified("the two signatures are the same", { signatures: { ...s } });
  }
  if (!BEHAVIOUR_REASONS.has(claim.reason)) return unverified("not a reason a run can check");
  if (claim.examples.length === 0) return unverified("no example given");

  let written: Loaded;
  let declined: Loaded;
  try {
    written = loadFunction(claim.newCode, claim.newName);
  } catch (err) {
    return unverified("the new atom does not load", {
      error: String((err as Error)?.message ?? err),
    });
  }
  try {
    declined = loadFunction(claim.declinedCode, claim.declinedName);
  } catch (err) {
    return unverified("the declined atom does not load", {
      error: String((err as Error)?.message ?? err),
    });
  }

  const order = agreesUnderSomeOrder(written, declined, claim.examples);
  if (order !== undefined)
    return unverified("the same behaviour with the arguments reordered", { order });

  for (const args of claim.examples) {
    const a = call(written, args);
    const b = call(declined, args);
    if ((!a.ok && a.error === "timeout") || (!b.ok && b.error === "timeout")) continue;
    if (a.ok && b.ok && a.key === b.key) continue;
    if (!a.ok && !b.ok) continue;
    return {
      ...base,
      status: "verified",
      example: [...args],
      newOut: a.ok ? outputOf(a.key) : { $throws: a.error },
      declinedOut: b.ok ? outputOf(b.key) : { $throws: b.error },
    };
  }
  return unverified("both return the same on every example given", { ran: claim.examples.length });
}
