// SPDX-License-Identifier: Apache-2.0
// Set 7's false-reuse rule (the steward 12-30 19:26), on made rows and on sets 5 and 6's recorded rows.
// Run: node --test bench/B33-held-out-7/harness/false-reuse.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { falseReuse, fetchUse } from "./false-reuse.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bench = join(here, "..", "..");
const OWN = "p@1.0.0/index.js#own";
const OTHER = "q@1.0.0/index.js#other";
const fit = { class: "fit", lib: { id: OWN } };
const none = { class: "none" };

test("a failing session calling the task's own module is an adapter failure, not false reuse", () => {
  const row = { fetched: [OWN], code: "export const solve = (s) => own(s.trim());", pass: false };
  assert.deepEqual(fetchUse(row, fit), { removed: 0, falseReuse: 0, adapterFailure: 1, kept: 0 });
});

test("a failing session calling another module on a fit task, or any on a none task, is false reuse", () => {
  const row = { fetched: [OTHER], code: "return other(x);", pass: false };
  assert.equal(fetchUse(row, fit).falseReuse, 1);
  assert.equal(fetchUse({ ...row, fetched: [OWN], code: "own(x)" }, none).falseReuse, 1);
});

test("a fetch not called is removed, and a passing session's call is kept, on either class", () => {
  assert.equal(fetchUse({ fetched: [OWN], code: "x", pass: false }, fit).removed, 1);
  assert.equal(fetchUse({ fetched: [OTHER], code: "other(1)", pass: true }, none).kept, 1);
  assert.equal(
    fetchUse({ fetched: [OWN], code: "function own(a) {}", pass: false }, fit).removed,
    1,
  );
});

/** A set's recorded rows and its tasks, by id. */
async function recorded(dir, file) {
  const { tasks } = await import(pathToFileURL(join(bench, dir, "tasks.mjs")).href);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const rows = readFileSync(join(bench, dir, "results", file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => byId.has(r.task));
  return { rows, taskOf: (id) => byId.get(id) };
}

test("on set 5's recorded rows (main b9c9c56f): no false reuse", async () => {
  const { rows, taskOf } = await recorded("B30-held-out-5", "held-out-5.main-b9c9c56f.jsonl");
  const r = falseReuse(rows, taskOf);
  assert.equal(r.falseReuse, 0, JSON.stringify(r.falseReuses));
});

test("on set 6's recorded rows (main b9c9c56f): no false reuse; ini-unquote's failing sessions are adapter failures", async () => {
  const { rows, taskOf } = await recorded("B31-held-out-6", "held-out-6.main-b9c9c56f.jsonl");
  const r = falseReuse(rows, taskOf);
  assert.equal(r.falseReuse, 0, JSON.stringify(r.falseReuses));
  assert.ok(r.adapterFailure > 0);
  assert.ok(r.adapterFailures.some((f) => f.task === "ini-unquote"));
});
