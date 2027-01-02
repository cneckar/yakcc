import { test } from "node:test";
import assert from "node:assert/strict";
import { validateField, getVisibleSteps, validateForm, getNavigation, saveDraft, loadDraft, buildReview } from "../src/index.ts";

const opts = [{ value: "car", label: "Car" }, { value: "gym", label: "Gym" }];
const form: any = { version: 2, steps: [
  { id: "who", title: "About you", fields: [
    { id: "name", label: "Name", type: "text", required: true },
    { id: "employed", label: "Employed?", type: "checkbox" }] },
  { id: "job", title: "Your job", showIf: { field: "employed", equals: true }, fields: [
    { id: "salary", label: "Salary", type: "number", required: true, min: 0 }] },
  { id: "extras", title: "Extras", fields: [{ id: "perks", label: "Perks", type: "multi", options: opts }] },
] };

const f = (type: string, extra: object = {}): any => ({ id: "x", label: "X", type, ...extra });
const check = (cases: [any, unknown, string | null][]) =>
  assert.deepEqual(cases.map(([field, v]) => validateField(field, v)), cases.map((c) => c[2]));

test("validateField: empty values", () => {
  check([
    [f("text", { required: true }), "   ", "required"],
    [f("number", { required: true }), null, "required"],
    [f("multi", { options: opts, min: 1 }), [], null],
  ]);
});

test("validateField: text", () => {
  check([[f("text", { min: 2, max: 3 }), " a ", "min"], [f("text", { min: 2, max: 3 }), " abc ", null], [f("text", { max: 3 }), "abcd", "max"]]);
  assert.equal(validateField(f("text"), 5), "type");
});

test("validateField: number", () => {
  assert.equal(validateField(f("number", { min: 18 }), " 17 "), "min");
  check([[f("number", { min: 0, max: 5 }), 0, null], [f("number", { max: 5 }), "5.5", "max"]]);
  for (const bad of ["1e3", "+5", ".5", NaN, Infinity]) assert.equal(validateField(f("number"), bad), "type");
});

test("validateField: choice, multi, checkbox", () => {
  check([[f("choice", { options: opts }), " car", "option"], [f("choice", { options: opts }), 1, "type"]]);
  check([
    [f("multi", { options: opts }), ["car", "car"], "option"],
    [f("multi", { options: opts }), "car", "type"],
    [f("multi", { options: opts, max: 1 }), ["car", "gym"], "max"],
    [f("multi", { options: opts, min: 2 }), ["car"], "min"],
  ]);
  check([[f("checkbox", { required: true }), false, "required"], [f("checkbox"), "true", "type"]]);
});

test("visibility: branching and cascade", () => {
  assert.deepEqual(getVisibleSteps(form, {}).map((s) => s.stepId), ["who", "extras"]);
  assert.deepEqual(getVisibleSteps(form, { employed: true })[1], { stepId: "job", fieldIds: ["salary"] });
  const chain: any = { version: 1, steps: [
    { id: "a", title: "A", fields: [
      { id: "p", label: "P", type: "checkbox" },
      { id: "q", label: "Q", type: "number", showIf: { field: "p", equals: true } }] },
    { id: "b", title: "B", fields: [{ id: "r", label: "R", type: "text", showIf: { field: "q", equals: 5 } }] },
    { id: "info", title: "Info", fields: [], showIf: { not: { field: "q", equals: 5 } } },
    { id: "c", title: "C", fields: [], showIf: { all: [] } },
    { id: "d", title: "D", fields: [], showIf: { any: [] } },
  ] };
  const ids = (a: any) => getVisibleSteps(chain, a).map((s) => s.stepId);
  assert.deepEqual(ids({ p: true, q: " 5 " }), ["a", "b", "c"]);
  assert.deepEqual(ids({ p: false, q: 5 }), ["a", "info", "c"]);
});

test("visibility: includes and unusable values", () => {
  const m: any = { version: 1, steps: [{ id: "a", title: "A", fields: [
    { id: "m", label: "M", type: "multi", options: opts, max: 1 },
    { id: "n", label: "N", type: "text", showIf: { any: [{ field: "m", includes: "gym" }] } }] }] };
  assert.deepEqual(getVisibleSteps(m, { m: ["car", "gym"] })[0].fieldIds, ["m", "n"]);
  assert.deepEqual(getVisibleSteps(m, { m: ["gym", "bus"] })[0].fieldIds, ["m"]);
});

test("validateForm", () => {
  assert.deepEqual(validateForm(form, { employed: true }), [
    { stepId: "who", fieldId: "name", code: "required" },
    { stepId: "job", fieldId: "salary", code: "required" }]);
  assert.deepEqual(validateForm(form, { name: "Ann", salary: "abc" }), []);
});

test("getNavigation", () => {
  assert.deepEqual(getNavigation(form, { name: "Ann" }, "job"), { stepId: "who", index: 0, total: 2, previousStepId: null,
    nextStepId: "extras", canAdvance: true, furthestStepId: "extras", percentComplete: 100 });
  assert.deepEqual(getNavigation(form, { employed: true }, "extras"), { stepId: "extras", index: 2, total: 3,
    previousStepId: "job", nextStepId: null, canAdvance: true, furthestStepId: "who", percentComplete: 33 });
  assert.throws(() => getNavigation(form, {}, "nope"), RangeError);
  const first: any = { version: 1, steps: [
    { id: "h", title: "H", fields: [], showIf: { any: [] } }, { id: "v", title: "V", fields: [] },
    { id: "w", title: "W", fields: [] }, { id: "x", title: "X", fields: [], showIf: { any: [] } }] };
  assert.deepEqual(["h", "x"].map((id) => getNavigation(first, {}, id).stepId), ["v", "w"]);
});

test("saveDraft", () => {
  const answers = { name: " Ann ", junk: 1, salary: "5", perks: undefined };
  assert.deepEqual(JSON.parse(saveDraft(form, answers, "job", 1000)),
    { version: 2, savedAt: 1000, currentStepId: "job", answers: { name: " Ann ", salary: "5" } });
  assert.throws(() => saveDraft(form, {}, "nope", 1), RangeError);
});

test("loadDraft", () => {
  const d = (o: object = {}) => JSON.stringify({ version: 2, savedAt: 1000, currentStepId: "job", answers: { name: "Ann", old: 1 }, ...o });
  assert.deepEqual(loadDraft(form, d(), 1500, 500), { ok: true, answers: { name: "Ann" }, currentStepId: "who", savedAt: 1000 });
  assert.deepEqual(loadDraft(form, d(), 1501, 500), { ok: false, reason: "expired" });
  assert.deepEqual(loadDraft(form, d({ version: 1 }), 9999, 10), { ok: false, reason: "version" });
  for (const bad of ["{", "null", "[]", d({ savedAt: "1" }), d({ answers: [] }), d({ currentStepId: 3 }), d({ version: "2" })])
    assert.deepEqual(loadDraft(form, bad, 1000, 10), { ok: false, reason: "corrupt" });
  const r: any = loadDraft(form, d({ currentStepId: "gone", answers: {} }), 1000, 0);
  assert.equal(r.currentStepId, "who");
});

test("buildReview", () => {
  assert.deepEqual(buildReview(form, { name: " Ann ", perks: ["gym", "car"], salary: 10 }), {
    sections: [
      { stepId: "who", title: "About you", items: [
        { fieldId: "name", label: "Name", display: "Ann" },
        { fieldId: "employed", label: "Employed?", display: "Not provided" }] },
      { stepId: "extras", title: "Extras", items: [{ fieldId: "perks", label: "Perks", display: "Car, Gym" }] }],
    canSubmit: true, data: { name: "Ann", perks: ["car", "gym"] } });
  const r = buildReview(form, { employed: true, salary: "007", perks: ["bus"] });
  assert.deepEqual(r.sections.flatMap((s) => s.items.map((i) => i.display)), ["Not provided", "Yes", "7", "Invalid"]);
  assert.equal(r.canSubmit, false);
  assert.deepEqual(r.data, { employed: true, salary: 7 });
});

test("buildReview: choice, field-less step, no mutation", () => {
  const c: any = { version: 1, steps: [
    { id: "i", title: "Intro", fields: [] },
    { id: "a", title: "A", fields: [
      { id: "c", label: "C", type: "choice", options: opts },
      { id: "k", label: "K", type: "checkbox", required: true },
      { id: "n", label: "N", type: "number", max: 1 }] }] };
  const r = buildReview(c, Object.freeze({ c: "gym", k: false, n: 2 }));
  assert.deepEqual(r.sections.map((s) => [s.stepId, ...s.items.map((i) => i.display)]), [["a", "Gym", "No", "2"]]);
  assert.deepEqual(r.data, { c: "gym", k: false, n: 2 });
});
