import { test } from "node:test";
import assert from "node:assert/strict";
import {
  orderPlugins, applyEdits, originalOffset, computeHmrUpdate, collectEntryAssets, checkSizeBudgets,
} from "../src/index.ts";

test("plugin groups and apply", () => {
  assert.deepEqual(orderPlugins([{ name: "a", enforce: "post" }, { name: "b" }, { name: "c", enforce: "pre" }, { name: "d", apply: "serve" }], "build"), ["c", "b", "a"]);
  assert.deepEqual(orderPlugins([{ name: "a", apply: "build" }, { name: "a", apply: "serve" }], "serve"), ["a"]);
  assert.throws(() => orderPlugins([{ name: "a" }, { name: "a", enforce: "pre" }], "build"), Error);
});

test("plugin after", () => {
  assert.deepEqual(orderPlugins([{ name: "x", after: ["y"] }, { name: "y" }, { name: "z" }], "serve"), ["y", "x", "z"]);
  assert.deepEqual(orderPlugins([{ name: "p", enforce: "pre", after: ["n", "missing"] }, { name: "n" }], "build"), ["p", "n"]);
  assert.throws(() => orderPlugins([{ name: "a", after: ["b"] }, { name: "b", after: ["a"] }], "build"), Error);
  assert.throws(() => orderPlugins([{ name: "a", after: ["a"] }], "build"), Error);
});

test("applyEdits", () => {
  assert.equal(applyEdits("const a = 1;", [{ start: 10, end: 11, content: "2" }, { start: 0, end: 5, content: "let" }]), "let a = 2;");
  assert.equal(applyEdits("abc", [{ start: 1, end: 2, content: "X" }, { start: 1, end: 1, content: "<" }, { start: 2, end: 2, content: ">" }]), "a<X>c");
  assert.equal(applyEdits("ab", [{ start: 1, end: 1, content: "1" }, { start: 1, end: 1, content: "2" }]), "a12b");
  assert.equal(applyEdits("abcd", [{ start: 0, end: 2, content: "" }, { start: 2, end: 4, content: "Z" }]), "Z");
  assert.throws(() => applyEdits("abcd", [{ start: 0, end: 3, content: "" }, { start: 2, end: 4, content: "" }]), Error);
  assert.throws(() => applyEdits("abcd", [{ start: 0, end: 3, content: "" }, { start: 1, end: 1, content: "x" }]), Error);
  assert.throws(() => applyEdits("ab", [{ start: 0, end: 3, content: "" }]), RangeError);
  assert.throws(() => applyEdits("ab", [{ start: 2, end: 1, content: "" }]), RangeError);
});

test("originalOffset", () => {
  const source = "const a = 1;";
  const edits = [{ start: 0, end: 5, content: "let" }];
  assert.deepEqual(originalOffset(source, edits, 2), { offset: 0, edited: true });
  assert.deepEqual(originalOffset(source, edits, 4), { offset: 6, edited: false });
  assert.deepEqual(originalOffset(source, edits, 10), { offset: 12, edited: false });
  assert.deepEqual(originalOffset("abcd", [{ start: 1, end: 3, content: "" }], 1), { offset: 3, edited: false });
  assert.deepEqual(originalOffset("ab", [{ start: 2, end: 2, content: "!!" }], 3), { offset: 2, edited: true });
  assert.throws(() => originalOffset(source, edits, 11), RangeError);
  assert.throws(() => originalOffset(source, edits, -1), RangeError);
});

test("hmr boundaries", () => {
  assert.deepEqual(
    computeHmrUpdate({ "a.ts": { importers: ["b.ts"] }, "b.ts": { importers: [], acceptedDeps: ["a.ts"] } }, ["a.ts"]),
    { type: "update", boundaries: [{ boundary: "b.ts", via: "a.ts" }] });
  // diamond, self-accepting, duplicates, unknown ids and sorting
  const graph = {
    a: { importers: ["c", "b"] }, b: { importers: ["d"] }, c: { importers: ["d"] },
    d: { importers: ["top"], selfAccepts: true }, top: { importers: [] }, s: { importers: [], selfAccepts: true },
  };
  assert.deepEqual(computeHmrUpdate(graph, ["s", "a", "nope", "a"]),
    { type: "update", boundaries: [{ boundary: "d", via: "d" }, { boundary: "s", via: "s" }] });
  assert.deepEqual(computeHmrUpdate(graph, ["nope"]), { type: "update", boundaries: [] });
});

test("hmr full reload and cycles", () => {
  assert.deepEqual(computeHmrUpdate({ a: { importers: ["main"] }, main: { importers: [] } }, ["a"]), { type: "full-reload" });
  assert.deepEqual(computeHmrUpdate({ a: { importers: ["b"] }, b: { importers: ["a"] } }, ["a"]), { type: "full-reload" });
  assert.deepEqual(computeHmrUpdate({ s: { importers: [], selfAccepts: true }, r: { importers: [] } }, ["s", "r"]), { type: "full-reload" });
  assert.deepEqual(computeHmrUpdate({ a: { importers: ["b"], acceptedDeps: ["b"] }, b: { importers: ["a"] } }, ["a"]),
    { type: "update", boundaries: [{ boundary: "a", via: "b" }] });
});

test("collectEntryAssets", () => {
  assert.deepEqual(
    collectEntryAssets({ main: { file: "main.js", css: ["main.css"], imports: ["v"] }, v: { file: "v.js", css: ["v.css"], assets: ["logo.svg"] } }, "main"),
    { js: "main.js", preload: ["v.js"], css: ["v.css", "main.css"], assets: ["logo.svg"] });
  assert.deepEqual(collectEntryAssets({ a: { file: "a.js", dynamicImports: ["b"] }, b: { file: "b.js" } }, "a"),
    { js: "a.js", preload: [], css: [], assets: [] });
  assert.deepEqual(collectEntryAssets({
    e: { file: "e.js", imports: ["x", "y"] },
    x: { file: "x.js", imports: ["z"], css: ["s.css", "x.css"] },
    y: { file: "y.js", imports: ["z", "e"], css: ["y.css", "s.css"] },
    z: { file: "z.js", css: ["s.css"] },
  }, "e"), { js: "e.js", preload: ["z.js", "x.js", "y.js"], css: ["s.css", "x.css", "y.css"], assets: [] });
  assert.throws(() => collectEntryAssets({}, "a"), Error);
  assert.throws(() => collectEntryAssets({ a: { file: "a.js", imports: ["gone"] } }, "a"), Error);
});

test("checkSizeBudgets", () => {
  const files = [{ name: "a.js", size: 1500 }, { name: "lib/b.js", size: 700 }];
  assert.deepEqual(checkSizeBudgets(files, [{ pattern: "*.js", maxSize: "1KB" }]),
    [{ pattern: "*.js", total: 1500, limit: 1024, exceededBy: 476, ok: false }]);
  assert.deepEqual(checkSizeBudgets(files, [{ pattern: "**.js", maxSize: 2200 }]),
    [{ pattern: "**.js", total: 2200, limit: 2200, exceededBy: 0, ok: true }]);
  assert.deepEqual(checkSizeBudgets(files, [{ pattern: "**/*.js", maxSize: "1.5 kb" }, { pattern: "a?js", maxSize: "1MB" }]), [
    { pattern: "**/*.js", total: 700, limit: 1536, exceededBy: 0, ok: true },
    { pattern: "a?js", total: 0, limit: 1048576, exceededBy: 0, ok: true },
  ]);
  assert.equal(checkSizeBudgets([], [{ pattern: "*", maxSize: "0.0015MB" }])[0]!.limit, 1572);
  assert.throws(() => checkSizeBudgets([], [{ pattern: "*", maxSize: "10" }]), Error);
  assert.throws(() => checkSizeBudgets([], [{ pattern: "*", maxSize: 1.5 }]), Error);
});
