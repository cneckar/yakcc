import { test } from "node:test";
import assert from "node:assert/strict";
import { traverse, positionAt, resolveConfig, lint, filterSuppressed, applyFixes, formatReport } from "../src/index.ts";

const n = (type: string, start: number, end: number, extra: object = {}) => ({ type, start, end, ...extra });
const d = (ruleName: string, line: number, extra: object = {}) =>
  ({ ruleName, severity: "error" as const, message: "m", line, column: 1, start: 0, end: 1, ...extra });
const fx = (start: number, end: number, text: string) => d("r", 1, { fix: { start, end, text } });

const tree = n("P", 0, 9, { b: n("B", 5, 9), a: [null, n("A", 0, 4, { id: n("I", 1, 2) })] });

test("traverse order, ancestors and skip", () => {
  const seen: [string, any[]][] = [];
  traverse(tree, (x, anc) => { seen.push([x.type, anc]); });
  assert.deepEqual(seen.map((s) => s[0]), ["P", "A", "I", "B"]);
  assert.deepEqual(seen[2][1].map((x) => x.type), ["P", "A"]);
  const skipped: string[] = [];
  traverse(tree, (x) => { skipped.push(x.type); if (x.type === "A") return "skip"; });
  assert.deepEqual(skipped, ["P", "A", "B"]);
});

test("traverse ignores parent and non-nodes, keeps ties in order", () => {
  const root = n("R", 0, 9, {
    parent: n("Bad", 0, 1), meta: { inner: n("Bad2", 0, 1) }, nested: [[n("Bad3", 0, 1)]],
    y: n("Y", 1, 2), x: [n("X1", 1, 2), n("X2", 1, 2)],
  });
  const seen: string[] = [];
  traverse(root, (x) => { seen.push(x.type); });
  assert.deepEqual(seen, ["R", "Y", "X1", "X2"]);
});

test("positionAt", () => {
  assert.deepEqual(
    [positionAt("ab\ncd", 4), positionAt("a\r\nb", 2), positionAt("a\r\nb", 3), positionAt("a\rb", 3)],
    [{ line: 2, column: 2 }, { line: 1, column: 3 }, { line: 2, column: 1 }, { line: 2, column: 2 }],
  );
  assert.throws(() => positionAt("ab", 3), RangeError);
  assert.throws(() => positionAt("ab", -1), RangeError);
  assert.throws(() => positionAt("ab", 0.5), RangeError);
});

test("resolveConfig merges layers without mutating", () => {
  const defs = { semi: { severity: "warn" as const, options: { a: 1, b: 2 } } };
  assert.deepEqual(resolveConfig(defs, { semi: 2 }), { semi: { severity: "error", options: { a: 1, b: 2 } } });
  assert.deepEqual(resolveConfig(defs, { semi: ["off", { b: 3 }] }, { semi: "warn" }), { semi: { severity: "warn", options: { a: 1, b: 3 } } });
  assert.deepEqual(defs, { semi: { severity: "warn", options: { a: 1, b: 2 } } });
});

test("resolveConfig errors", () => {
  const defs = { semi: { severity: "warn" as const, options: {} } };
  for (const layer of [{ nope: 1 }, { semi: 3 }, { semi: [] }, { semi: [1, null] }]) {
    const name = Object.keys(layer)[0];
    assert.throws(() => resolveConfig(defs, layer), (e: any) => e instanceof Error && e.message.includes(name));
  }
});

const noX = { name: "no-x", create: (c: any) => ({ Id: (node: any) => c.report({ node, message: "no x" }) }) };
const small = n("P", 0, 3, { body: [n("Id", 2, 3)] });

test("lint reports and respects off", () => {
  assert.deepEqual(lint(small, "a\nx", [noX], { "no-x": { severity: "error", options: {} } }),
    [{ ruleName: "no-x", severity: "error", message: "no x", line: 2, column: 1, start: 2, end: 3 }]);
  let created = 0;
  const spy = { name: "spy", create: () => { created++; return {}; } };
  assert.deepEqual(lint(small, "a\nx", [noX, spy], { "no-x": { severity: "off", options: {} } }), []);
  assert.equal(created, 0);
});

test("lint options, fix and sorting", () => {
  let created = 0;
  const mk = (name: string) => ({
    name,
    create: (c: any) => {
      created++;
      const report = (node: any) => {
        c.report({ node, message: c.options.m + "1", fix: { start: 0, end: 0, text: "z" } });
        c.report({ node, message: c.options.m + "2" });
      };
      return { Id: report };
    },
  });
  const root = n("P", 0, 3, { body: [n("Id", 0, 1), n("Id", 2, 3)] });
  const out = lint(root, "abc", [mk("b"), mk("a")], {
    a: { severity: "warn", options: { m: "A" } }, b: { severity: "error", options: { m: "B" } },
  });
  assert.deepEqual(out.map((x) => `${x.start}${x.message}`), ["0A1", "0A2", "0B1", "0B2", "2A1", "2A2", "2B1", "2B2"]);
  assert.deepEqual(out[0].fix, { start: 0, end: 0, text: "z" });
  assert.equal("fix" in out[1], false);
  assert.equal(created, 2);
});

const A = d("a", 2), B = d("b", 3);
const run = (...c: [number, string][]) => filterSuppressed([A, B], c.map(([line, text]) => ({ line, text })));

test("line directives", () => {
  assert.deepEqual(
    [run([1, " lint-disable-next-line a -- legacy"]), run([3, "lint-disable-line"]), run([2, "lint-disable-line c,a  b"])],
    [[B], [A], [B]],
  );
  assert.deepEqual(run([2, "lint-disable-line c -- a"]), [A, B]);
  assert.deepEqual(run([2, "lint-disable-lines"], [1, "please lint-disable"]), [A, B]);
});

test("block directives", () => {
  assert.deepEqual(run([3, "lint-enable"], [1, "lint-disable"]), [B]);
  assert.deepEqual(run([1, "lint-disable"], [2, "lint-enable a"]), []);
  assert.deepEqual(run([1, "lint-disable a, b"], [3, "lint-enable b"]), [B]);
  assert.deepEqual(run([3, "lint-disable"]), [A]);
});

test("applyFixes", () => {
  assert.deepEqual(applyFixes("var a", [fx(0, 3, "let")]), { output: "let a", applied: 1, remaining: [] });
  const late = fx(2, 3, "Y"), early = fx(0, 2, "X"), none = d("n", 1);
  assert.deepEqual(applyFixes("abcd", [late, none, early]), { output: "Xcd", applied: 1, remaining: [late, none] });
  assert.equal(applyFixes("abcdef", [fx(4, 5, "E"), fx(0, 1, "A")]).output, "AbcdEf");
  assert.equal(applyFixes("ab", [fx(1, 1, "1"), fx(1, 1, "2")]).output, "a1b");
  assert.equal(applyFixes("abc", [fx(0, 2, "L"), fx(0, 1, "S")]).output, "Sbc");
  assert.throws(() => applyFixes("ab", [fx(0, 3, "")]), RangeError);
  assert.throws(() => applyFixes("ab", [fx(2, 1, "")]), RangeError);
});

test("formatReport", () => {
  const e = d("r", 1, { column: 5, message: "Bad" });
  const w = d("s", 10, { severity: "warn", message: "Longer" });
  assert.equal(formatReport("a.ts", []), "");
  assert.equal(formatReport("a.ts", [e]), "a.ts\n  1:5  error  Bad  r\n\n1 problem (1 error, 0 warnings)");
  assert.equal(formatReport("a.ts", [w, e]), "a.ts\n  1:5   error  Bad     r\n  10:1  warn   Longer  s\n\n2 problems (1 error, 1 warning)");
});
