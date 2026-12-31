// SPDX-License-Identifier: Apache-2.0
// Criterion 6b and 6d (#1667, the steward 12-31 14:26), held over the committed pack: every pinned
// root has a row in readable.json marked readable or machine-shaped by the instrument (more than
// three `$` locals in its file, or a module replayed whole), the mark agrees with the row's own
// columns, and at least 75% of the pinned roots are marked readable.
// Run: node --test bench/starter-pack/readable-mark.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BARS, isReadable, summarize } from "./readable.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pack = JSON.parse(readFileSync(join(here, "readable.json"), "utf8"));
const admitted = JSON.parse(readFileSync(join(here, "admitted.json"), "utf8")).roots;
const rows = pack.rows.filter((r) => r.error === undefined);

test("the instrument: more than three `$` locals, or a module replayed whole, is machine-shaped", () => {
  assert.equal(isReadable({ dollarLocals: 3, wrapper: false }), true);
  assert.equal(isReadable({ dollarLocals: 4, wrapper: false }), false);
  assert.equal(isReadable({ dollarLocals: 0, wrapper: true }), false);
});

test("every pinned root has a measured row in readable.json, and no row is of a root not pinned", () => {
  const measured = new Set(rows.map((r) => r.root));
  const pinned = new Set(admitted.map((r) => r.root));
  assert.deepEqual(
    [...pinned].filter((r) => !measured.has(r)),
    [],
  );
  assert.deepEqual(
    [...measured].filter((r) => !pinned.has(r)),
    [],
  );
});

test("every row's mark is the instrument's, read from the row's own columns", () => {
  const wrong = rows.filter(
    (r) => r.readable !== isReadable(r) || r.generatedNames !== r.dollarLocals,
  );
  assert.deepEqual(
    wrong.map((r) => r.root),
    [],
  );
});

test("the summary's readable count is the rows', and at least 75% of the pinned roots are readable (6d)", () => {
  const count = rows.filter((r) => r.readable).length;
  assert.deepEqual(pack.summary.readable, summarize(rows).readable);
  assert.equal(pack.summary.readable.count, count);
  assert.equal(BARS.readableShare, 0.75);
  assert.ok(
    count / admitted.length >= BARS.readableShare,
    `${count} of ${admitted.length} pinned roots readable, under ${BARS.readableShare}`,
  );
});
