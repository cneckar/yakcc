// SPDX-License-Identifier: Apache-2.0
//
// bench/B10-import-replacement/harness/bars.mjs
//
// B10's three bars (DEC-BENCH-B10-V2-001), from each task's counts:
//   emitted  arm A's functions (the counter's total);
//   own      of those, the ones emitted from the task's own file (rooted at the task; 0 otherwise);
//   pkg      arm B's functions (importing the package);
//   reached  rooted at the task, the need (arm A rooted at the export the task calls); rooted at
//            the export, column (a) of arm-a-origins.mjs: the package's own functions it reaches.
// A task with no count (its arm A was not made) is a miss on Never worse and Tight, and is listed
// as unmeasured for Reduction, which then cannot pass: its set is computed from reached.
//
// Amended 2026-12-21 (the steward, #2128, "a bar a perfect emitter fails measures the bar"):
// Tight compares the package's functions shipped (emitted less own) with the need, which has no
// task; Reduction counts the tasks whose need is at most a tenth of their package.

/** Never worse: emitted ≤ pkg on all tasks. */
export const NEVER_WORSE = "never_worse";
/** Tight: emitted − own ≤ 1.25 × reached on at least 12 of 15. */
export const TIGHT = "tight";
/** Reduction: ≥ 90% fewer than pkg on two thirds of the tasks whose reached is at most a tenth of pkg. */
export const REDUCTION = "reduction";

const known = (n) => typeof n === "number" && Number.isFinite(n);

/**
 * @param {{ task: string, emitted?: number, own?: number, pkg?: number, reached?: number }[]} rows
 * @param {{ tightNeeded?: number }} [opts] Tight's count (12 of 15; scaled for fewer tasks)
 */
export function threeBars(rows, opts = {}) {
  const n = rows.length;
  const tightNeeded = opts.tightNeeded ?? Math.ceil((12 * n) / 15);
  const measured = (r) => known(r.emitted) && known(r.pkg);

  const neverWorse = rows.filter((r) => measured(r) && r.emitted <= r.pkg).map((r) => r.task);
  const tight = rows
    .filter(
      (r) => known(r.emitted) && known(r.reached) && r.emitted - (r.own ?? 0) <= 1.25 * r.reached,
    )
    .map((r) => r.task);

  const unmeasured = rows.filter((r) => !measured(r) || !known(r.reached)).map((r) => r.task);
  const counted = rows
    .filter((r) => measured(r) && known(r.reached) && r.reached <= r.pkg / 10)
    .map((r) => r.task);
  const reduced = rows
    .filter((r) => counted.includes(r.task) && r.emitted <= 0.1 * r.pkg)
    .map((r) => r.task);
  // At least two thirds: passed × 3 ≥ 2 × counted.
  const reductionNeeded = Math.ceil((2 * counted.length) / 3);

  const misses = (passed) => rows.map((r) => r.task).filter((t) => !passed.includes(t));
  const bars = {
    [NEVER_WORSE]: {
      claim: "emitted functions ≤ the package's, on every task",
      passed: neverWorse.length,
      needed: n,
      of: n,
      misses: misses(neverWorse),
    },
    [TIGHT]: {
      claim: "the package's functions emitted (emitted less the task's own) ≤ 1.25 × reached",
      passed: tight.length,
      needed: tightNeeded,
      of: n,
      misses: misses(tight),
    },
    [REDUCTION]: {
      claim:
        "≥ 90% fewer than the package, on two thirds of the tasks whose reached is at most a tenth of it",
      passed: reduced.length,
      needed: reductionNeeded,
      of: counted.length,
      counted,
      misses: counted.filter((t) => !reduced.includes(t)),
      unmeasured,
    },
  };
  for (const b of Object.values(bars)) b.holds = b.passed >= b.needed;
  bars[REDUCTION].holds &&= unmeasured.length === 0;
  return { ...bars, holds: Object.values(bars).every((b) => b.holds) };
}

/**
 * Each task's *reached* for the bars. Rooted at the task (DEC-BENCH-B10-V2-001, amended
 * 2026-12-17), the need: arm A rooted at the export the task calls, as run.mjs counted it into the
 * shave-emit record (`need.reachable_functions`), unknown when it was not made or fails its check.
 * Rooted at the export, column (a) of arm-a-origins.mjs (`origins`, task → { a }).
 * @param {{ task_id: string, arm_a?: { shave_emit?: { rooted_at?: string, need?: { check?: { ok?: boolean }, reachable_functions?: number | null } } } }[]} results
 * @param {Map<string, { a?: number }>} origins
 */
export function reachedOf(results, origins) {
  const record = (r) => r.arm_a?.shave_emit;
  const byTask = results.some((r) => record(r)?.rooted_at === "task");
  const of = (r) => {
    if (!byTask) return origins.get(r.task_id)?.a;
    const need = record(r)?.need;
    return need?.check?.ok === true && known(need.reachable_functions)
      ? need.reachable_functions
      : undefined;
  };
  return {
    is: byTask ? "need: arm A rooted at the export the task calls" : "origins column (a)",
    reached: new Map(results.map((r) => [r.task_id, of(r)])),
  };
}

/** The bars as lines for a terminal or a README. */
export function barsText(bars) {
  const line = (name, b) =>
    `  ${name}: ${b.passed} of ${b.of} (needs ${b.needed}) ${b.holds ? "HOLDS" : "MISS"}${b.misses.length > 0 ? ` | misses: ${b.misses.join(", ")}` : ""}`;
  const r = bars[REDUCTION];
  return [
    line("Never worse", bars[NEVER_WORSE]),
    line("Tight", bars[TIGHT]),
    line("Reduction", r),
    `    counted (reached ≤ a tenth of the package): ${r.counted.join(", ") || "none"}`,
    ...(r.unmeasured.length > 0 ? [`    unmeasured: ${r.unmeasured.join(", ")}`] : []),
    `  B10: ${bars.holds ? "PASS" : "MISS"}`,
  ].join("\n");
}
