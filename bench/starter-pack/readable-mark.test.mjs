// SPDX-License-Identifier: Apache-2.0
// Criterion 6b and 6d (#1667, the steward 12-31 14:26), held over the committed pack: every pinned
// root has a row in readable.json marked readable or machine-shaped by the instrument (more than
// three `$` locals in its file, a module replayed whole, a top-level binding nothing reads, a
// statement that does nothing, or a module value written as `let X; X = void 0; { X = … }`), the
// mark agrees with the row's own columns, and at least 60% of the pinned roots are marked readable.
// The floor's history: it was 75% on the morning of 12-31, against a mark that counted only generated names; the mark now also counts unread bindings, statements that do nothing and the let-void module form, and on that mark 159 of 252 read as written (63.1%); 60% is the floor from the steward's ruling of 17:42 UTC 12-31 on #1667, and 90% is the next release's goal (#2896).
// Run: node --test bench/starter-pack/readable-mark.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BARS, isNoop, isReadable, summarize, voidThenSet } from "./readable.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ts = createRequire(join(here, "..", "..", "packages", "cli", "package.json"))("typescript");
const pack = JSON.parse(readFileSync(join(here, "readable.json"), "utf8"));
const admitted = JSON.parse(readFileSync(join(here, "admitted.json"), "utf8")).roots;
const rows = pack.rows.filter((r) => r.error === undefined);

test("the instrument: more than three `$` locals, or a module replayed whole, is machine-shaped", () => {
  assert.equal(isReadable({ dollarLocals: 3, wrapper: false }), true);
  assert.equal(isReadable({ dollarLocals: 4, wrapper: false }), false);
  assert.equal(isReadable({ dollarLocals: 0, wrapper: true }), false);
});

test("so is an unread binding, a statement that does nothing, or a let-void module value (17:29)", () => {
  const clean = {
    dollarLocals: 0,
    wrapper: false,
    unreadBindings: 0,
    noopStatements: 0,
    voidThenSet: 0,
  };
  assert.equal(isReadable(clean), true);
  assert.equal(isReadable({ ...clean, unreadBindings: 1 }), false);
  assert.equal(isReadable({ ...clean, noopStatements: 1 }), false);
  assert.equal(isReadable({ ...clean, voidThenSet: 1 }), false);
});

test("the two new columns count what the steward's third read refused", () => {
  const sf = (t) => ts.createSourceFile("m.ts", t, ts.ScriptTarget.ES2022, true);
  const st = (t) => sf(t).statements[0].expression;
  assert.equal(isNoop(ts, st("void 0;")), true);
  assert.equal(isNoop(ts, st("x;")), true);
  assert.equal(isNoop(ts, st('"use strict";')), false);
  assert.equal(isNoop(ts, st("void f();")), false);
  assert.equal(voidThenSet(ts, sf("let X: any;\nX = void 0;\n{\n  X = [1];\n}\n")), 1);
  assert.equal(voidThenSet(ts, sf("let X = [1];\n")), 0);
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

test("the summary's readable count is the rows', and at least 60% of the pinned roots are readable (6d)", () => {
  const count = rows.filter((r) => r.readable).length;
  assert.deepEqual(pack.summary.readable, summarize(rows).readable);
  assert.equal(pack.summary.readable.count, count);
  assert.equal(BARS.readableShare, 0.6);
  assert.ok(
    count / admitted.length >= BARS.readableShare,
    `${count} of ${admitted.length} pinned roots readable, under ${BARS.readableShare}`,
  );
});
