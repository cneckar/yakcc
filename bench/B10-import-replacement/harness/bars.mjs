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
// Amended 2026-12-21 (the steward, #2128 and #1667): Tight compares the package's functions shipped
// (emitted less own) with the need, which has no task ("a bar a perfect emitter fails measures the
// bar"). Reduction counts, as before, the tasks whose need is under half their package, and passes
// a task when at least 90% of the package functions it does not need are left out: (package −
// shipped) ÷ (package − need) ≥ 0.9, package and shipped counting the package's functions only
// (less own). The cut "need at most a tenth" was withdrawn the same night: it removed the two worst
// tasks from the count. A bar that holds only on a task whose result rests on a rule under the
// held-out census (`provisional`) is PROVISIONAL, with its count without that task beside it, and
// B10 is not reported as met.

/** Never worse: emitted ≤ pkg on all tasks. */
export const NEVER_WORSE = "never_worse";
/** Tight: emitted − own ≤ 1.25 × reached on at least 12 of 15. */
export const TIGHT = "tight";
/**
 * Reduction: (pkg − emitted) ÷ (pkg − own − reached) ≥ 0.9 on two thirds of the tasks whose
 * reached is under half of pkg.
 */
export const REDUCTION = "reduction";

const known = (n) => typeof n === "number" && Number.isFinite(n);

/** The share of the package functions a task does not need that it leaves out. */
export function leftOut(r) {
  const own = r.own ?? 0;
  const pkg = r.pkg - own;
  const shipped = r.emitted - own;
  return pkg - r.reached > 0 ? (pkg - shipped) / (pkg - r.reached) : undefined;
}

/**
 * @param {{ task: string, emitted?: number, own?: number, pkg?: number, reached?: number }[]} rows
 * @param {{ tightNeeded?: number, provisional?: Record<string, readonly string[]> }} [opts] Tight's
 *   count (12 of 15; scaled for fewer tasks); each task whose pass rests on a rule under the census,
 *   with the bars it rests on
 */
export function threeBars(rows, opts = {}) {
  const n = rows.length;
  const tightNeeded = opts.tightNeeded ?? Math.ceil((12 * n) / 15);
  const provisional = opts.provisional ?? {};
  const measured = (r) => known(r.emitted) && known(r.pkg);

  const neverWorse = rows.filter((r) => measured(r) && r.emitted <= r.pkg).map((r) => r.task);
  const tight = rows
    .filter(
      (r) => known(r.emitted) && known(r.reached) && r.emitted - (r.own ?? 0) <= 1.25 * r.reached,
    )
    .map((r) => r.task);

  const unmeasured = rows.filter((r) => !measured(r) || !known(r.reached)).map((r) => r.task);
  const counted = rows
    .filter((r) => measured(r) && known(r.reached) && r.reached < r.pkg / 2)
    .map((r) => r.task);
  const scores = Object.fromEntries(
    rows.filter((r) => counted.includes(r.task)).map((r) => [r.task, leftOut(r)]),
  );
  const reduced = counted.filter((t) => (scores[t] ?? -1) >= 0.9);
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
        "≥ 90% of the package functions the task does not need left out, on two thirds of the tasks whose reached is under half the package",
      passed: reduced.length,
      needed: reductionNeeded,
      of: counted.length,
      counted,
      scores,
      misses: counted.filter((t) => !reduced.includes(t)),
      unmeasured,
    },
  };
  const passing = { [NEVER_WORSE]: neverWorse, [TIGHT]: tight, [REDUCTION]: reduced };
  for (const [name, b] of Object.entries(bars)) {
    const held = b.passed >= b.needed;
    const resting = passing[name].filter((t) => provisional[t]?.includes(name) === true);
    b.passedWithout = b.passed - resting.length;
    // A bar that holds only on a task under the census is not reported as holding.
    b.provisional = held && resting.length > 0 && b.passedWithout < b.needed;
    b.holds = held && !b.provisional;
  }
  bars[REDUCTION].holds &&= unmeasured.length === 0;
  const all = Object.values(bars);
  return {
    ...bars,
    provisional: all.some((b) => b.provisional) ? Object.keys(provisional) : [],
    holds: all.every((b) => b.holds),
  };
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
  const without = (bars.provisional ?? []).join(", ");
  const verdict = (b) =>
    b.holds
      ? "HOLDS"
      : b.provisional
        ? `PROVISIONAL (without ${without}: ${b.passedWithout}, MISS)`
        : "MISS";
  const line = (name, b) =>
    `  ${name}: ${b.passed} of ${b.of} (needs ${b.needed}) ${verdict(b)}${b.misses.length > 0 ? ` | misses: ${b.misses.join(", ")}` : ""}`;
  const r = bars[REDUCTION];
  return [
    line("Never worse", bars[NEVER_WORSE]),
    line("Tight", bars[TIGHT]),
    line("Reduction", r),
    `    counted (reached under half the package): ${r.counted.map((t) => `${t} ${r.scores[t] === undefined ? "?" : `${Math.round(100 * r.scores[t])}%`}`).join(", ") || "none"}`,
    ...(r.unmeasured.length > 0 ? [`    unmeasured: ${r.unmeasured.join(", ")}`] : []),
    `  B10: ${bars.holds ? "PASS" : (bars.provisional ?? []).length > 0 ? `NOT MET (provisional on ${without}, under the held-out census)` : "MISS"}`,
  ].join("\n");
}
