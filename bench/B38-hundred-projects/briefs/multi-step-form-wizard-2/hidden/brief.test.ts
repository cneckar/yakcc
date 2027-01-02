import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeAnswers, buildSubmission, buildReview, diffAnswers,
  mergeDrafts, restoreDraft, planAutosave,
} from "../src/index.ts";

const opts = [{ value: "ts", label: "TypeScript" }, { value: "go", label: "Go" }];
const basic: any = [{ id: "s", title: "About", fields: [
  { id: "name", label: "Name", type: "text" },
  { id: "age", label: "Age", type: "number" },
  { id: "ok", label: "Agree", type: "boolean" },
  { id: "langs", label: "Languages", type: "multi", options: opts },
  { id: "one", label: "One", type: "choice", options: opts },
  { id: "nick", label: "Nickname", type: "text", required: true },
] }];

const branching: any = [
  { id: "s1", title: "Start", fields: [
    { id: "kind", label: "Kind", type: "choice", required: true,
      options: [{ value: "person", label: "Person" }, { value: "company", label: "Company" }] },
  ] },
  { id: "s2", title: "Company", showIf: { field: "kind", equals: "company" }, fields: [
    { id: "vat", label: "VAT", type: "boolean", required: true },
    { id: "num", label: "Number", type: "text", required: true, showIf: { field: "vat", equals: true } },
  ] },
  { id: "s3", title: "Extra", fields: [
    { id: "tags", label: "Tags", type: "multi", options: opts },
    { id: "why", label: "Why", type: "text", showIf: { field: "tags", equals: "go" } },
    { id: "ref", label: "Ref", type: "text", showIf: { field: "num", equals: "7" } },
  ] },
];

test("normalizeAnswers", () => {
  const raw = { name: "  Ada ", age: " -3.5 ", ok: "false", langs: ["go", "x", "ts", "go"], one: "go", extra: 1 };
  const copy = structuredClone(raw);
  assert.deepEqual(normalizeAnswers(basic, raw), { name: "Ada", age: -3.5, ok: false, langs: ["ts", "go"], one: "go" });
  assert.deepEqual(raw, copy);
  assert.deepEqual(normalizeAnswers(basic, { name: "   ", age: "1,000", ok: "yes", langs: [], one: "Go" }), {});
  for (const age of ["1e3", ".5", "5.", "+5", "", NaN, Infinity, true])
    assert.deepEqual(normalizeAnswers(basic, { age }), {}, String(age));
  assert.deepEqual(normalizeAnswers(basic, { name: 5, ok: 1, langs: "ts" }), {});
  assert.deepEqual(normalizeAnswers(basic, { age: 0, ok: true }), { age: 0, ok: true });
  assert.deepEqual(normalizeAnswers(branching, { num: " 1 " }), { num: "1" });
});

test("buildSubmission: hidden steps and fields", () => {
  assert.deepEqual(buildSubmission(branching, { kind: "person", vat: true, num: "7", ref: "r" }),
    { data: { kind: "person" }, missing: [] });
  assert.deepEqual(buildSubmission(branching, { kind: "company" }),
    { data: { kind: "company" }, missing: ["vat"] });
  assert.deepEqual(buildSubmission(branching, {}), { data: {}, missing: ["kind"] });
  assert.deepEqual(buildSubmission(branching, { kind: "company", vat: false, num: "7", ref: "r", zz: "1" }),
    { data: { kind: "company", vat: false }, missing: [] });
});

test("buildSubmission: chained and array conditions", () => {
  assert.deepEqual(buildSubmission(branching, { kind: "company", vat: true, tags: ["ts", "go"], why: "w" }),
    { data: { kind: "company", vat: true, tags: ["ts", "go"], why: "w" }, missing: ["num"] });
  assert.deepEqual(buildSubmission(branching, { kind: "company", vat: true, num: "7", ref: "r" }).data,
    { kind: "company", vat: true, num: "7", ref: "r" });
});

test("buildReview", () => {
  assert.deepEqual(buildReview(basic, { ok: false, langs: ["go", "ts"] }), [{ stepId: "s", title: "About", items: [
    { fieldId: "ok", label: "Agree", display: "No", missing: false },
    { fieldId: "langs", label: "Languages", display: "TypeScript, Go", missing: false },
    { fieldId: "nick", label: "Nickname", display: "Not provided", missing: true },
  ] }]);
  assert.deepEqual(
    buildReview(basic, { name: "Ada", age: 0, ok: true, one: "ts", nick: "A" })[0].items.map((i: any) => i.display),
    ["Ada", "0", "Yes", "TypeScript", "A"]);
  // s2 hidden; s3 visible but has no items
  assert.deepEqual(buildReview(branching, { kind: "person", vat: true }).map((s: any) => s.stepId), ["s1"]);
  assert.deepEqual(
    buildReview(branching, { kind: "company", vat: false, num: "7" })[1].items.map((i: any) => i.fieldId),
    ["vat"]);
});

test("diffAnswers", () => {
  assert.deepEqual(
    diffAnswers(basic, { age: 1, langs: ["ts", "go"], zz: "a" }, { name: "hi", age: 2, langs: ["go", "ts"], zz: "b" }),
    [{ fieldId: "name", kind: "added" }, { fieldId: "age", kind: "changed" }]);
  assert.deepEqual(diffAnswers(basic, { name: "hi", ok: false }, { ok: false }), [{ fieldId: "name", kind: "removed" }]);
  assert.deepEqual(diffAnswers(basic, { langs: ["ts"] }, { langs: ["ts", "go"] }), [{ fieldId: "langs", kind: "changed" }]);
  assert.deepEqual(diffAnswers(branching, {}, { num: "1" }), [{ fieldId: "num", kind: "added" }]);
});

test("mergeDrafts", () => {
  assert.deepEqual(mergeDrafts({ a: "1", b: "1" }, { a: "2", b: "1" }, { a: "1" }), { merged: { a: "2" }, conflicts: [] });
  assert.deepEqual(mergeDrafts({ n: 1 }, { n: 2 }, { n: 3 }), { merged: { n: 2 }, conflicts: ["n"] });
  assert.deepEqual(mergeDrafts({}, { x: true }, { y: false }), { merged: { x: true, y: false }, conflicts: [] });
  assert.deepEqual(mergeDrafts({ z: 1, a: 1 }, { z: 3, a: 2 }, {}), { merged: { z: 3, a: 2 }, conflicts: ["a", "z"] });
  assert.deepEqual(mergeDrafts({ m: ["a"] }, { m: ["b", "c"] }, { m: ["c", "b"] }).conflicts, []);
  assert.deepEqual(mergeDrafts({ m: ["a", "b"] }, { m: ["b", "a"] }, { m: ["c"] }), { merged: { m: ["c"] }, conflicts: [] });
});

const restoreOptions = { currentVersion: 3, now: 5000, maxAgeMs: 1000, migrations: {
  1: (a: any) => ({ full: a.name }), 2: (a: any) => ({ ...a, full: a.full + "!" }),
} };
const draft = (version: unknown, savedAt: unknown, answers: unknown) => JSON.stringify({ version, savedAt, answers });

test("restoreDraft", () => {
  const o = restoreOptions;
  assert.deepEqual(restoreDraft(draft(1, 4500, { name: "Ada" }), o), { ok: true, answers: { full: "Ada!" }, savedAt: 4500 });
  assert.deepEqual(restoreDraft(draft(3, 4000, { q: [null] }), o), { ok: true, answers: { q: [null] }, savedAt: 4000 });
  for (const bad of ["{", "null", "[]", draft(0, 1, {}), draft(1.5, 1, {}), draft("1", 1, {}),
    draft(1, "1", {}), draft(1, 1, []), draft(1, 1, null), draft(9, 1, null)])
    assert.deepEqual(restoreDraft(bad, o), { ok: false, reason: "corrupt" }, bad);
  assert.deepEqual(restoreDraft(draft(4, 0, {}), o), { ok: false, reason: "future-version" });
  assert.deepEqual(restoreDraft(draft(1, 3999, {}), { ...o, migrations: {} }), { ok: false, reason: "expired" });
  assert.deepEqual(restoreDraft(draft(1, 4500, {}), { ...o, migrations: { 1: (a: any) => a } }),
    { ok: false, reason: "no-migration" });
});

test("planAutosave", () => {
  const c = { debounceMs: 500, maxWaitMs: 2000 };
  assert.deepEqual(planAutosave({ dirtySince: null, lastEditAt: null }, 10, c), { save: false, waitMs: null });
  assert.deepEqual(planAutosave({ dirtySince: 1000, lastEditAt: 1200 }, 1300, c), { save: false, waitMs: 400 });
  assert.deepEqual(planAutosave({ dirtySince: 1000, lastEditAt: 1200 }, 1700, c), { save: true, waitMs: 0 });
  assert.deepEqual(planAutosave({ dirtySince: 1000, lastEditAt: 2900 }, 3000, c), { save: true, waitMs: 0 });
  assert.deepEqual(planAutosave({ dirtySince: 1000, lastEditAt: 2900 }, 2950, c), { save: false, waitMs: 50 });
});
