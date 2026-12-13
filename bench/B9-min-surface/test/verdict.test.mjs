// SPDX-License-Identifier: Apache-2.0
//
// bench/B9-min-surface/test/verdict.test.mjs
//
// Unit tests for DEC-BENCH-B9-B2-DESIGN-001:
// - Axis 1 reachable-function and LOC bars are retired (informational only)
// - Axis 2 shape_escapes > 0 remains a hard correctness issue
// - Axis 2 refused_early_rate < 95% remains a directional warning
// - Axis 3 equivalence_rate < 100% remains a hard correctness issue
// - Extra host capability in Arm A vs Arm B is flagged as a correctness issue
// - corpus-spec.json records Axis 1 retirement across all 6 tasks
// - shave-emit.mjs root-query parser extracts catalog candidates deterministically

import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseRootQueryOutput } from "../harness/shave-emit.mjs";
import { RETIRED_BARS, computeVerdict, evaluateCapabilityDelta } from "../harness/verdict.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_B9_ROOT = resolve(__dirname, "..");

function makePassingTask(overrides = {}) {
  return {
    arm_a_strategies: {
      "A-shave-emit": {
        axis1: { reachable_functions: { count: 1 }, bytes: 2400, loc: 80 },
        axis2: { summary: { shape_escapes: 0, refused_early_rate: 100 } },
      },
    },
    arm_b_axis1: { reachable_functions: { count: 1 }, bytes: 1000, loc: 30 },
    axis3: { equivalence_rate: 100, total: 25 },
    capabilities: {
      arm_a: { capabilities: [] },
      arm_b: { capabilities: [] },
    },
    ...overrides,
  };
}

test("DEC-BENCH-B9-B2-DESIGN-001: 0% or negative reachable-fn reduction does not warn or fail", () => {
  const verdict = computeVerdict({
    "parse-coord-pair": makePassingTask({
      arm_a_strategies: {
        "A-shave-emit": {
          // Larger function count and byte size than Arm B — informational only now
          axis1: { reachable_functions: { count: 3 }, bytes: 3715, loc: 120 },
          axis2: { summary: { shape_escapes: 0, refused_early_rate: 100 } },
        },
      },
    }),
  });

  strictEqual(verdict.string, "PASS-DIRECTIONAL");
  strictEqual(verdict.decision, "DEC-BENCH-B9-B2-DESIGN-001");
  deepStrictEqual(verdict.retired_bars, [...RETIRED_BARS]);
  deepStrictEqual(verdict.correctness_issues, []);
  deepStrictEqual(verdict.directional_warnings, []);
});

test("DEC-BENCH-B9-B2-DESIGN-001: shape_escapes > 0 remains a correctness failure", () => {
  const verdict = computeVerdict({
    "parse-int-list": makePassingTask({
      arm_a_strategies: {
        "A-shave-emit": {
          axis1: { reachable_functions: { count: 1 }, bytes: 3715, loc: 120 },
          axis2: { summary: { shape_escapes: 1, refused_early_rate: 98.6 } },
        },
      },
    }),
  });

  strictEqual(verdict.string, "WARN-DIRECTIONAL");
  strictEqual(verdict.correctness_issues.length, 1);
  ok(verdict.correctness_issues[0].includes("shape_escapes=1"));
});

test("DEC-BENCH-B9-B2-DESIGN-001: refused_early_rate < 95% remains a directional warning", () => {
  const verdict = computeVerdict({
    "parse-int-list": makePassingTask({
      arm_a_strategies: {
        "A-shave-emit": {
          axis1: { reachable_functions: { count: 1 }, bytes: 1000, loc: 30 },
          axis2: { summary: { shape_escapes: 0, refused_early_rate: 91.5 } },
        },
      },
    }),
  });

  strictEqual(verdict.string, "WARN-DIRECTIONAL");
  deepStrictEqual(verdict.correctness_issues, []);
  strictEqual(verdict.directional_warnings.length, 1);
  ok(verdict.directional_warnings[0].includes("refused_early_rate=91.5%"));
});

test("DEC-BENCH-B9-B2-DESIGN-001: extra host capability in Arm A flags a correctness issue", () => {
  const delta = evaluateCapabilityDelta({
    arm_a: { capabilities: ["fs", "net"] },
    arm_b: { capabilities: ["fs"] },
  });
  strictEqual(delta.checked, true);
  deepStrictEqual(delta.extraInArmA, ["net"]);

  const verdict = computeVerdict({
    "csv-row-narrow": makePassingTask({
      capabilities: {
        arm_a: { capabilities: ["process"] },
        arm_b: { capabilities: [] },
      },
    }),
  });
  strictEqual(verdict.string, "WARN-DIRECTIONAL");
  strictEqual(verdict.correctness_issues.length, 1);
  ok(verdict.correctness_issues[0].includes("unexpected host capability"));
});

test("DEC-BENCH-B9-B2-DESIGN-001: axis3 divergence < 100% remains a correctness failure", () => {
  const verdict = computeVerdict({
    "digits-to-sum": makePassingTask({
      axis3: { equivalence_rate: 96, total: 25 },
    }),
  });
  strictEqual(verdict.string, "WARN-DIRECTIONAL");
  strictEqual(verdict.correctness_issues.length, 1);
  ok(verdict.correctness_issues[0].includes("equivalence_rate=96.0%"));
});

test("corpus-spec.json marks Axis 1 retired on all 6 tasks while preserving shape-escape floor", () => {
  const spec = JSON.parse(readFileSync(join(BENCH_B9_ROOT, "corpus-spec.json"), "utf8"));
  strictEqual(spec.tasks.length, 6);
  for (const t of spec.tasks) {
    strictEqual(t.directional_targets.axis_1_bar_status, "retired", `${t.id} axis_1_bar_status`);
    strictEqual(t.directional_targets.axis_1_retired_by, "DEC-BENCH-B9-B2-DESIGN-001");
    strictEqual(t.directional_targets.axis_1_reachable_function_reduction_pct_target, null);
    strictEqual(t.directional_targets.axis_1_loc_reduction_pct_target, null);
    strictEqual(t.directional_targets.axis_2_shape_escapes_correctness_floor, 0);
    strictEqual(t.directional_targets.axis_2_refused_early_rate_pct_target, 95);
    strictEqual(t.directional_targets.axis_3_byte_equivalence_pct_correctness_floor, 100);
  }
});

test("shave-emit parseRootQueryOutput extracts catalog candidates cleanly", () => {
  const sample = [
    "a1b2c3d4e5f6  @yakcc/examples › listOfInts(input)  (closure 4)",
    "deadbeef1234  semver@7.8.0 › coerce(version)  (closure 12)",
    "not a root line",
  ].join("\n");
  const parsed = parseRootQueryOutput(sample);
  strictEqual(parsed.length, 2);
  strictEqual(parsed[0].root, "a1b2c3d4e5f6");
  strictEqual(parsed[0].name, "listOfInts");
  strictEqual(parsed[1].root, "deadbeef1234");
  strictEqual(parsed[1].name, "coerce");
});
