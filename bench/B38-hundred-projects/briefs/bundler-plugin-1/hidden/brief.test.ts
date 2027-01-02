import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseModuleId, createFilter, resolveAlias, formatFileName,
  applyEdits, offsetToPosition, replaceDefines, runTransforms,
} from "../src/index.ts";

const e = (start: number, end: number, content: string) => ({ start, end, content });
const matches = (include: string, ids: string[]) => ids.map((s) => createFilter({ include })(s));

test("parseModuleId", () => {
  assert.deepEqual(parseModuleId("/src/App.vue?vue&type=style&index=0#top"),
    { path: "/src/App.vue", query: { vue: "", type: "style", index: "0" }, hash: "top", virtual: false });
  assert.deepEqual(parseModuleId("\0virtual:env"), { path: "virtual:env", query: {}, hash: "", virtual: true });
  assert.deepEqual(parseModuleId("#internal/x?a=1&&a=b=%20#f?g"),
    { path: "#internal/x", query: { a: "b=%20" }, hash: "f?g", virtual: false });
});

test("createFilter include and exclude", () => {
  const f = createFilter({ include: "**/*.{ts,tsx}", exclude: "**/node_modules/**" });
  assert.deepEqual(
    ["/app/src/a.tsx?raw", "/app/node_modules/x/i.ts", "/a.ts", "a.ts#x", "\0/a.ts", "/a.TS"].map((s) => f(s)),
    [true, false, true, true, false, false]);
  const g = createFilter({ include: ["*.css"] });
  assert.deepEqual(["C:\\proj\\style.css", "/proj/style.scss", "/p/.css"].map((s) => g(s)), [true, false, true]);
  const all = createFilter({ include: [] });
  const ex = createFilter({ include: "*.ts", exclude: ["a.*"] });
  assert.deepEqual([all("x"), all("\0x"), createFilter({})("y"), ex("/d/a.ts")], [true, false, true, false]);
});

test("createFilter pattern syntax", () => {
  assert.deepEqual([matches("a/**", ["a", "a/b", "a/b/c"]), matches("a/**/x", ["a/x", "a/b/c/x", "ab/x"])],
    [[false, true, true], [true, true, false]]);
  assert.deepEqual(matches("s/a?.js", ["s/a1.js", "s/a.js", "s/a12.js", "s/d/a1.js"]), [true, false, false, false]);
  assert.deepEqual([
    matches("(a)+[1].js", ["(a)+[1].js", "(a)+1.js"]),
    matches("*.{test.*,d.ts}", ["x.test.js", "x.d.ts", "x.js"]),
  ], [[true, false], [true, true, false]]);
});

test("resolveAlias", () => {
  const at = [{ find: "@", replacement: "/src" }];
  const vue = [{ find: "vue$", replacement: "v.js" }];
  assert.equal(resolveAlias("@/utils/fmt?raw", at), "/src/utils/fmt?raw");
  assert.deepEqual(["vue/server", "vue?x"].map((s) => resolveAlias(s, vue)), [null, "v.js?x"]);
  assert.deepEqual([
    ...["@scope/a", "\0@/a", "@#h"].map((s) => resolveAlias(s, at)),
    resolveAlias("~/a", [{ find: "~", replacement: "/r/" }, { find: "~", replacement: "/no" }]),
    resolveAlias("a/b", [{ find: "a", replacement: "c" }, { find: "c", replacement: "d" }]),
  ], [null, null, "/src#h", "/r/a", "c/b"]);
});

test("formatFileName", () => {
  assert.equal(formatFileName("assets/[name]-[hash:6][extname]", { path: "src/img/logo.png", hash: "a1b2c3d4e5" }),
    "assets/logo-a1b2c3.png");
  assert.equal(formatFileName("[dir]//[name]_[name][extname].[hash:99].[hash]", { path: "\\a\\b\\.env", hash: "ab" }),
    "a/b/.env_.env.ab.ab");
  assert.deepEqual([
    formatFileName("[dir]/[name].[ext]", { path: "main.css", hash: "ff" }),
    formatFileName("[name].[ext]", { path: "[hash].tar.gz", hash: "z" }),
  ], ["main.css", "[hash].tar.gz"]);
  for (const bad of ["[nope]", "[hash:0]"]) assert.throws(() => formatFileName(bad, { path: "a.js", hash: "ab" }), Error);
});

test("applyEdits", () => {
  assert.equal(applyEdits("const a = 1;", [e(10, 11, "2"), e(6, 7, "b")]), "const b = 2;");
  assert.equal(applyEdits("abc", [e(1, 1, "X"), e(1, 1, "Y")]), "aXYbc");
  const edits = [e(3, 3, ")"), e(1, 3, "-"), e(1, 1, "("), e(3, 4, "D")];
  const copy = structuredClone(edits);
  assert.equal(applyEdits("abcd", edits), "a(-)D");
  assert.deepEqual(edits, copy);
  assert.throws(() => applyEdits("abcd", [e(0, 2, ""), e(1, 3, "")]), Error);
  assert.throws(() => applyEdits("abcd", [e(0, 2, ""), e(1, 1, "x")]), Error);
  for (const bad of [e(2, 1, ""), e(0, 5, ""), e(-1, 0, ""), e(0.5, 1, "")]) {
    assert.throws(() => applyEdits("abcd", [bad]), Error);
  }
});

test("offsetToPosition", () => {
  assert.deepEqual(
    [...[4, 2, 0, 5].map((o) => offsetToPosition("ab\ncd", o)), offsetToPosition("a\r\rb", 3)],
    [{ line: 2, column: 1 }, { line: 1, column: 2 }, { line: 1, column: 0 }, { line: 2, column: 2 }, { line: 1, column: 3 }]);
  for (const bad of [-1, 3, 0.5]) assert.throws(() => offsetToPosition("ab", bad), Error);
});

test("replaceDefines matching", () => {
  assert.deepEqual(replaceDefines('if (__DEV__) log("__DEV__");', { __DEV__: "false" }),
    { code: 'if (false) log("__DEV__");', count: 1 });
  assert.deepEqual(
    replaceDefines("a(process.env.MODE, process.env.X)", { "process.env": "{}", "process.env.MODE": '"prod"' }),
    { code: 'a("prod", {}.X)', count: 2 });
  assert.deepEqual(replaceDefines("A AB BA $A A_ o.A [...A] A.b", { A: "A A" }),
    { code: "A A AB BA $A A_ o.A [...A A] A A.b", count: 3 });
  assert.deepEqual(replaceDefines("A = 1; A\n=2; A == 1; A === A", { A: "9" }),
    { code: "A = 1; A\n=2; 9 == 1; 9 === 9", count: 3 });
  assert.deepEqual(replaceDefines("p.e.M = 1; p . e", { "p.e": "x", "p.e.M": "y" }),
    { code: "p.e.M = 1; p . e", count: 0 });
});

test("replaceDefines strings and comments", () => {
  const src = "'A\\' A' `A ${A}` // A\n/* A\n A */ A \"\\\\\" A";
  assert.deepEqual(replaceDefines(src, { A: "1" }),
    { code: "'A\\' A' `A ${A}` // A\n/* A\n A */ 1 \"\\\\\" 1", count: 2 });
  for (const open of ["'", '"', "`", "/*"]) {
    assert.deepEqual(replaceDefines(`${open} A\nA`, { A: "1" }), { code: `${open} A\nA`, count: 0 });
  }
});

test("runTransforms ordering and results", () => {
  assert.deepEqual(runTransforms([
    { name: "b", transform: (c) => c + "b" },
    { name: "a", enforce: "pre", transform: (c) => c + "a" },
  ], "", "x.js"), { code: "ab", applied: ["a", "b"] });
  assert.deepEqual(runTransforms([{ name: "n", transform: () => null }], "k", "x.js"), { code: "k", applied: [] });
  assert.deepEqual(runTransforms([
    { name: "post", enforce: "post", transform: (c, id) => ({ code: c + id }) },
    { name: "empty", transform: () => "" },
    { name: "none" },
    { name: "off", filter: () => false, transform: () => "bad" },
    { name: "undef", filter: () => true, transform: () => undefined },
    { name: "same", transform: (c) => c },
  ], "zz", "id"), { code: "id", applied: ["empty", "same", "post"] });
});

test("runTransforms errors", () => {
  let calls = 0;
  const t = () => { calls++; return null; };
  assert.throws(() => runTransforms([{ name: "d", transform: t }, { name: "d" }], "", "i"), Error);
  assert.equal(calls, 0);
  const boom = new Error("boom");
  assert.throws(() => runTransforms([{ name: "p", transform: () => { throw boom; } }], "", "i"),
    (err: Error) => err.message === "[plugin p] boom" && err.cause === boom);
  assert.throws(() => runTransforms([{ name: "q", transform: () => { throw 42; } }], "", "i"),
    (err: Error) => err.message === "[plugin q] 42" && err.cause === 42);
});
