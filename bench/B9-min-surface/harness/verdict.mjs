// SPDX-License-Identifier: Apache-2.0
//
// bench/B9-min-surface/harness/verdict.mjs
//
// @decision DEC-BENCH-B9-B2-DESIGN-001
// @title B9 retires Axis 1 reachable-function/LOC bars; keeps shape escapes, refusal, equivalence and capabilities
// @status accepted
// @rationale
//   On B9's six single-file micro-tasks, Arm B already has 1 reachable function, making the
//   original >=90% reachable-function reduction bar mathematically unreachable for any valid
//   implementation. Transitive reachable-function reduction belongs to B10. B9 keeps:
//   - Axis 2 correctness floor: shape_escapes === 0 across applicable attack classes
//   - Axis 2 directional target: refused_early_rate >= 95% across applicable attack classes
//   - Axis 3 correctness floor: 100% byte-equivalence on >= 20 valid inputs
//   - Host capability floor: Arm A introduces no host capability absent from Arm B
//   Axis 1 (reachable_functions, bytes, loc) is recorded as informational telemetry only.

export const RETIRED_BARS = Object.freeze([
  "axis_1_reachable_function_reduction_pct",
  "axis_1_loc_reduction_pct",
]);

/**
 * Compare host capabilities reported by `primitiveReport` for Arm A vs Arm B.
 * Returns any capabilities present in Arm A that are absent in Arm B.
 */
export function evaluateCapabilityDelta(capabilities) {
  if (!capabilities?.arm_a || !capabilities?.arm_b) {
    return { extraInArmA: [], checked: false };
  }
  const armBCaps = new Set(capabilities.arm_b.capabilities ?? []);
  const extraInArmA = (capabilities.arm_a.capabilities ?? []).filter((cap) => !armBCaps.has(cap));
  return { extraInArmA, checked: true };
}

/**
 * Compute B9 verdict from per-task measurements per DEC-BENCH-B9-B2-DESIGN-001.
 *
 * @param {Record<string, any>} taskResults
 * @param {{ dryRun?: boolean, noNetwork?: boolean }} [opts]
 */
export function computeVerdict(taskResults, opts = {}) {
  const dryRun = opts.dryRun === true;
  const noNetwork = opts.noNetwork === true;
  const warnings = [];
  const correctnessIssues = [];

  for (const [taskId, taskData] of Object.entries(taskResults)) {
    for (const [strategy, stratData] of Object.entries(taskData.arm_a_strategies ?? {})) {
      // An arm A that could not be made is not a pass on any axis (#1659).
      if (stratData.error) {
        correctnessIssues.push(`Task ${taskId}/${strategy}: no arm A (${stratData.error})`);
        continue;
      }
      const a2 = stratData.axis2;
      if (a2 && !a2.error) {
        if (a2.summary.shape_escapes > 0) {
          correctnessIssues.push(
            `Task ${taskId}/${strategy}: shape_escapes=${a2.summary.shape_escapes} (correctness floor: 0) — file bug WI`,
          );
        }
        if (a2.summary.refused_early_rate < 95) {
          warnings.push(
            `Task ${taskId}/${strategy}: refused_early_rate=${a2.summary.refused_early_rate.toFixed(1)}% (directional target: ≥95%)`,
          );
        }
      }
      // Axis 1 (reachable_functions, bytes, loc) is informational only per DEC-BENCH-B9-B2-DESIGN-001:
      // the >=90% reachable-function reduction bar is retired; B10 carries transitive function reduction.
    }

    const capDelta = evaluateCapabilityDelta(taskData.capabilities);
    if (capDelta.checked && capDelta.extraInArmA.length > 0) {
      correctnessIssues.push(
        `Task ${taskId}: unexpected host capability in Arm A not in Arm B (${capDelta.extraInArmA.join(", ")})`,
      );
    }

    const a3 = taskData.axis3;
    if (a3 && !a3.error) {
      if (a3.equivalence_rate < 100) {
        correctnessIssues.push(
          `Task ${taskId}: axis3 equivalence_rate=${a3.equivalence_rate.toFixed(1)}% (correctness floor: 100%) — file bug WI`,
        );
      }
      if (a3.total < 20) {
        warnings.push(`Task ${taskId}: axis3 corpus_size=${a3.total} (directional target: ≥20)`);
      }
    }
  }

  const base = {
    decision: "DEC-BENCH-B9-B2-DESIGN-001",
    retired_bars: [...RETIRED_BARS],
    correctness_issues: correctnessIssues,
    directional_warnings: warnings,
  };

  if (correctnessIssues.length > 0) {
    return {
      ...base,
      string: "WARN-DIRECTIONAL",
      note: "Correctness floor missed (shape escapes, equivalence, capabilities, or missing Arm A).",
    };
  }

  if (warnings.length > 0) {
    return {
      ...base,
      string: "WARN-DIRECTIONAL",
    };
  }

  return {
    ...base,
    string: dryRun || noNetwork ? "PENDING" : "PASS-DIRECTIONAL",
    note: dryRun
      ? "Dry-run mode — live measurements required"
      : noNetwork
        ? "No-network mode — Arm B skipped"
        : "All active B9 bars met (shape escapes, refusal, equivalence, capabilities)",
  };
}
