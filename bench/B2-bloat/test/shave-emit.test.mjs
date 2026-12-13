// SPDX-License-Identifier: Apache-2.0
//
// bench/B2-bloat/test/shave-emit.test.mjs
//
// Unit tests for bench/B2-bloat/harness/shave-emit.mjs (DEC-BENCH-B9-B2-DESIGN-001):
// - dependenciesOf discovers ajv's runtime dependencies for staging
// - requireClosure resolves ajv's dist/2020.js internal closure
// - evaluateB2Result separates end-to-end correctness from the held size bar

import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ENTRY,
  SIZE_BAR_STATUS,
  dependenciesOf,
  evaluateB2Result,
  requireClosure,
} from "../harness/shave-emit.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH = resolve(__dirname, "..");

test("DEC-BENCH-B9-B2-DESIGN-001: evaluateB2Result passes correctness and marks size bar held", () => {
  const evaluation = evaluateB2Result({
    arm_b: { bytes: 127_705, gzip: 38_382, cases: { passed: 156, failed: 0, total: 156 } },
    arm_a: { bytes: 240_000, gzip: 64_000, cases: { passed: 156, failed: 0, total: 156 } },
    reduction: { bytes: -0.879, gzip: -0.667 },
  });

  strictEqual(evaluation.decision, "DEC-BENCH-B9-B2-DESIGN-001");
  strictEqual(evaluation.size_bar_status, SIZE_BAR_STATUS);
  strictEqual(evaluation.correctness.ok, true);
  strictEqual(evaluation.correctness.holes, 0);
  strictEqual(evaluation.correctness.passed, 156);
  strictEqual(evaluation.correctness.total, 156);
  strictEqual(evaluation.size_telemetry.arm_a_bytes, 240_000);
});

test("DEC-BENCH-B9-B2-DESIGN-001: evaluateB2Result fails correctness on closure holes", () => {
  const evaluation = evaluateB2Result({
    arm_b: { bytes: 127_705, gzip: 38_382, cases: { passed: 156, failed: 0, total: 156 } },
    arm_a: {
      error: "error: the closure is not closed: 4 hole(s)",
      holes: [
        'hole: require("fast-deep-equal")',
        'hole: require("fast-uri")',
      ],
    },
  });

  strictEqual(evaluation.correctness.ok, false);
  strictEqual(evaluation.correctness.holes, 2);
  strictEqual(evaluation.size_telemetry, null);
  strictEqual(evaluation.size_bar_status, SIZE_BAR_STATUS);
});

test("DEC-BENCH-B9-B2-DESIGN-001: evaluateB2Result fails correctness when any schema case fails", () => {
  const evaluation = evaluateB2Result({
    arm_b: { bytes: 127_705, gzip: 38_382, cases: { passed: 156, failed: 0, total: 156 } },
    arm_a: { bytes: 180_000, gzip: 50_000, cases: { passed: 154, failed: 2, total: 156 } },
    reduction: { bytes: -0.41, gzip: -0.30 },
  });

  strictEqual(evaluation.correctness.ok, false);
  strictEqual(evaluation.correctness.passed, 154);
  strictEqual(evaluation.correctness.total, 156);
  ok(evaluation.correctness.reason.includes("154/156"));
});

test("dependenciesOf and requireClosure resolve ajv runtime deps when installed", (t) => {
  const ajvDir = join(BENCH, "node_modules/ajv");
  if (!existsSync(join(ajvDir, "package.json"))) {
    t.skip("bench/B2-bloat/node_modules/ajv not installed");
    return;
  }
  const deps = dependenciesOf(ajvDir);
  const names = [...deps.keys()].sort();
  ok(names.includes("fast-deep-equal"), `expected fast-deep-equal in ${names.join(", ")}`);
  ok(names.includes("fast-uri"), `expected fast-uri in ${names.join(", ")}`);
  ok(names.includes("json-schema-traverse"), `expected json-schema-traverse in ${names.join(", ")}`);

  const files = requireClosure(ajvDir, [ENTRY]);
  ok(files.length > 50, `expected >50 internal ajv files in closure, got ${files.length}`);
  deepStrictEqual(new Set(files).size, files.length);
});
