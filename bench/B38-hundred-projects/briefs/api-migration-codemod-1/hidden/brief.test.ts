import { test } from "node:test";
import assert from "node:assert/strict";
import { maskNonCode, offsetToPosition, applyEdits, splitArguments, findCalls, callsToOptions, migrateImports } from "../src/index.ts";

const rule = { from: "old", to: "new", names: { get: "fetch" } };

test("maskNonCode: comments, literals, escapes", () => {
  assert.equal(maskNonCode(`a('x,y'); // hi`), `a('   ');      `);
  assert.equal(maskNonCode(`/* a\nb */ c`), `    \n     c`);
  assert.equal(maskNonCode(`'a\\'b' + x`), `'    ' + x`);
  assert.equal(maskNonCode(`"//" + \`\${y}\``), `"  " + \`    \``);
});

test("maskNonCode: unterminated", () => {
  assert.equal(maskNonCode(`'ab\ncd`), `'  \ncd`);
  assert.equal(maskNonCode("`ab\ncd"), "`  \n  ");
});

test("offsetToPosition", () => {
  assert.deepEqual(offsetToPosition("ab\ncd", 4), { line: 2, column: 2 });
  assert.deepEqual(offsetToPosition("ab\ncd", 2), { line: 1, column: 3 });
  assert.deepEqual(offsetToPosition("ab\ncd", 5), { line: 2, column: 3 });
  assert.throws(() => offsetToPosition("ab", 3), RangeError);
});

test("applyEdits", () => {
  assert.equal(applyEdits("hello world", [{ start: 6, end: 11, text: "there" }, { start: 0, end: 5, text: "hi" }]), "hi there");
  assert.equal(applyEdits("ab", [{ start: 1, end: 1, text: "1" }, { start: 1, end: 1, text: "2" }]), "a12b");
  assert.equal(applyEdits("abcd", [{ start: 1, end: 3, text: "X" }, { start: 3, end: 3, text: ">" }, { start: 1, end: 1, text: "<" }]), "a<X>d");
});

test("applyEdits: errors", () => {
  assert.throws(() => applyEdits("abcd", [{ start: 0, end: 2, text: "" }, { start: 1, end: 3, text: "" }]), RangeError);
  assert.throws(() => applyEdits("abcd", [{ start: 0, end: 3, text: "" }, { start: 2, end: 2, text: "x" }]), RangeError);
  assert.throws(() => applyEdits("ab", [{ start: 0, end: 3, text: "" }]), RangeError);
});

test("splitArguments", () => {
  assert.deepEqual(splitArguments("a, f(b, c), [d, e]"), ["a", "f(b, c)", "[d, e]"]);
  assert.deepEqual(splitArguments(" 'x,y', {k: 1, j: 2}, "), ["'x,y'", "{k: 1, j: 2}"]);
  assert.deepEqual(splitArguments("  "), []);
  assert.deepEqual(splitArguments("a /* ,) */, b"), ["a /* ,) */", "b"]);
  assert.throws(() => splitArguments("a,,b"), SyntaxError);
  assert.throws(() => splitArguments("(a]"), SyntaxError);
});

test("findCalls", () => {
  assert.deepEqual(findCalls("f(f(a))", "f"), [
    { start: 0, openParen: 1, end: 7, args: ["f(a)"] },
    { start: 2, openParen: 3, end: 6, args: ["a"] },
  ]);
  assert.deepEqual(findCalls("my.api.get(); x?.api.get(); xapi.get(); 'api.get()'; // api.get()", "api.get"), []);
  assert.deepEqual(findCalls("function get(a) {}", "get"), []);
  assert.deepEqual(findCalls("get(a", "get"), []);
  assert.deepEqual(findCalls("[...get /* c */ (')')]", "get"), [{ start: 4, openParen: 16, end: 21, args: ["')'"] }]);
});

test("callsToOptions: basics", () => {
  const r = { callee: "get", newCallee: "request", params: ["url", "timeout"] };
  assert.deepEqual(callsToOptions("get(url, 5)", r), { code: "request({ url, timeout: 5 })", changed: 1, skipped: [] });
  assert.deepEqual(callsToOptions("get (); get(undefined)", r), { code: "request (); request()", changed: 2, skipped: [] });
  assert.deepEqual(callsToOptions("f(1, 2, 3); f(x, undefined)", { callee: "f", params: ["a", "b"] }), { code: "f(1, 2, 3); f({ a: x })", changed: 1, skipped: [0] });
  assert.deepEqual(callsToOptions("f()", { callee: "f", params: ["a"] }), { code: "f()", changed: 0, skipped: [] });
});

test("callsToOptions: skips", () => {
  const r = { callee: "f", newCallee: "g", params: ["a", "b"] };
  const src = "f(...x); f(1 /* one */); f({ a: 1 })";
  assert.deepEqual(callsToOptions(src, r), { code: src, changed: 0, skipped: [0, 9, 25] });
  assert.equal(callsToOptions("f('//', 2)", r).code, "g({ a: '//', b: 2 })");
});

test("callsToOptions: nested", () => {
  const r = { callee: "f", params: ["a", "b"] };
  assert.deepEqual(callsToOptions("f(f(1), 2)", r), { code: "f({ a: f({ a: 1 }), b: 2 })", changed: 2, skipped: [] });
  assert.deepEqual(callsToOptions("f(1, 2, f(3))", r), { code: "f(1, 2, f({ a: 3 }))", changed: 1, skipped: [0] });
});

test("migrateImports: rewriting", () => {
  assert.deepEqual(migrateImports(`import { get, put as p } from "old";`, rule), { code: `import { fetch as get, put as p } from "new";`, count: 1 });
  assert.deepEqual(migrateImports("import type {\n  A,\n  B as C,\n} from 'old'", { from: "old", to: "new", names: { B: "C" } }), { code: "import type { A, C } from 'new'", count: 1 });
  assert.equal(migrateImports("  import { type get as g, toString, x, x } from 'old';\nget();", rule).code, "  import { type fetch as g, toString, x } from 'new';\nget();");
});

test("migrateImports: untouched", () => {
  const src = [
    "import get from 'old';",
    "import * as o from 'old';",
    "import 'old';",
    "export { get } from 'old';",
    "import { get } from 'old/sub';",
    "// import { get } from 'old';",
    "/*",
    "import { get } from 'old';",
    "*/",
    "import { get /* keep */ } from 'old';",
  ].join("\n");
  assert.deepEqual(migrateImports(src, rule), { code: src, count: 0 });
});
