import { test } from "node:test";
import assert from "node:assert/strict";
import { selectArtifacts, orderSteps, expandTemplate, redactSecrets, planBatches, evaluateHealth } from "../src/index.ts";

test("artifacts: last match wins, basename rule, dedupe and sort", () => {
  assert.deepEqual(selectArtifacts(["z.js", "d/a.js.map", "d/a.js", "z.js", "n.txt"], ["*.js", "*.map", "!*.map"]), ["d/a.js", "z.js"]);
  assert.deepEqual(selectArtifacts(["a.js", "b.js"], ["!a.js", "*.js", "!b.js"]), ["a.js"]);
});

test("artifacts: double star", () => {
  assert.deepEqual(selectArtifacts(["a", "a/b", "a/c/d", "x/a/b"], ["a/**"]), ["a/b", "a/c/d"]);
  assert.deepEqual(selectArtifacts(["a/z", "a/m/n/z", "az"], ["a/**/z"]), ["a/m/n/z", "a/z"]);
});

test("artifacts: wildcards and literals", () => {
  assert.deepEqual(selectArtifacts(["d/.env", "d/e/f", "d/ab"], ["d/*"]), ["d/.env", "d/ab"]);
  assert.deepEqual(selectArtifacts(["a1.js", "a12.js", "a1xjs", "A1.js"], ["a?.js"]), ["a1.js"]);
  assert.deepEqual(selectArtifacts(["f+(1)[x].txt", "ff1x.txt"], ["f+(1)[x].txt"]), ["f+(1)[x].txt"]);
});

test("artifacts: invalid patterns", () => {
  for (const p of ["", "!", "**.js", "x/a**"]) assert.throws(() => selectArtifacts([], [p]), Error);
});

test("steps: stages keep input order", () => {
  assert.deepEqual(orderSteps([{ name: "d", needs: ["c"] }, { name: "c", needs: ["a", "a"] }, { name: "b" }, { name: "a" }]), [["b", "a"], ["c"], ["d"]]);
  assert.deepEqual(orderSteps([]), []);
});

test("steps: errors and precedence", () => {
  assert.throws(() => orderSteps([{ name: "a", needs: ["q"] }, { name: "b" }, { name: "b" }, { name: "a" }]), { message: "duplicate step: b" });
  assert.throws(() => orderSteps([{ name: "a", needs: ["a", "q", "r"] }]), { message: "unknown step: q" });
  assert.throws(() => orderSteps([{ name: "z", needs: ["y"] }, { name: "y", needs: ["z"] }, { name: "b", needs: ["z"] }, { name: "ok" }]), { message: "dependency cycle: b, y, z" });
  assert.throws(() => orderSteps([{ name: "s", needs: ["s"] }]), { message: "dependency cycle: s" });
});

test("template: substitution", () => {
  assert.equal(expandTemplate("[${A}][${E}][${E:-d}][${N:-}]", { A: "${B}$$", E: "" }), "[${B}$$][][d][]");
  assert.equal(expandTemplate("$${A} ${N:-$$x} $ {A} $", {}), "${A} $$x $ {A} $");
  assert.equal(expandTemplate("${_a1:-no}", { _a1: "yes" }), "yes");
});

test("template: errors", () => {
  assert.throws(() => expandTemplate("${NOPE}", {}), { message: "missing variable: NOPE" });
  assert.throws(() => expandTemplate("${toString}", {}), { message: "missing variable: toString" });
  for (const t of ["${A", "${}", "${1A}", "${A-b}"]) assert.throws(() => expandTemplate(t, { A: "1" }), { message: "invalid placeholder" });
  assert.throws(() => expandTemplate("${X} ${", {}), { message: "missing variable: X" });
});

test("redact", () => {
  assert.equal(redactSecrets("aaaaa-b", ["aaaa"]), "***-b");
  assert.equal(redactSecrets("pass1234word.pass", ["pass", "1234"]), "***word.***");
  assert.equal(redactSecrets("abc Secret", ["", "abc", "secret"]), "abc Secret");
});

test("batches", () => {
  const files = [{ path: "s", size: 0 }, { path: "big", size: 20 }, { path: "m", size: 6 }, { path: "n", size: 4 }];
  const copy = structuredClone(files);
  assert.deepEqual(planBatches(files, { maxBytes: 10, maxFiles: 2 }), [
    { paths: ["big"], bytes: 20 },
    { paths: ["m", "n"], bytes: 10 },
    { paths: ["s"], bytes: 0 },
  ]);
  assert.deepEqual(files, copy);
  assert.deepEqual(planBatches([], { maxBytes: 1, maxFiles: 1 }), []);
  assert.throws(() => planBatches([], { maxBytes: 0, maxFiles: 1 }), RangeError);
  assert.throws(() => planBatches([], { maxBytes: 1, maxFiles: 1.5 }), RangeError);
  assert.throws(() => planBatches([{ path: "a", size: -1 }], { maxBytes: 1, maxFiles: 1 }), RangeError);
});

test("health", () => {
  const o = { healthyThreshold: 2, unhealthyThreshold: 3, maxLatencyMs: 100 };
  const p = { ok: true, latencyMs: 100 };
  const f = { ok: true, latencyMs: 101 };
  assert.deepEqual(evaluateHealth([p, f, f, p, f], o), { status: "pending", probesUsed: 5 });
  assert.deepEqual(evaluateHealth([f, f, f, p, p], o), { status: "unhealthy", probesUsed: 3 });
  assert.deepEqual(evaluateHealth([], o), { status: "pending", probesUsed: 0 });
  assert.throws(() => evaluateHealth([], { ...o, healthyThreshold: 0 }), RangeError);
  assert.throws(() => evaluateHealth([], { ...o, unhealthyThreshold: 1.5 }), RangeError);
});
