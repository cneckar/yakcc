import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseSize, normalizeFileName, matchGlob, groupAssets, attributePackages, selectBaseline, planComment,
} from "../src/index.ts";

test("parseSize units and rounding", () => {
  assert.equal(parseSize(" 300 "), 300);
  assert.equal(parseSize("2 kib"), 2048);
  assert.equal(parseSize("1.5MB"), 1500000);
  assert.equal(parseSize("1 MiB"), 1048576);
  assert.equal(parseSize("2.5 b"), 3);
});

test("parseSize rejects bad input", () => {
  for (const bad of ["", ".5kB", "5.", "-1", "1e3", "1,000", "3 GB"]) assert.throws(() => parseSize(bad), Error, bad);
});

test("normalizeFileName", () => {
  assert.equal(normalizeFileName("a-1234abcd/main.3f2a9c1b.chunk.js"), "a-1234abcd/main.chunk.js");
  assert.equal(normalizeFileName("3f2a9c1b.js"), "3f2a9c1b.js");
  assert.equal(normalizeFileName("app-1a2b3c4.js"), "app-1a2b3c4.js");
  assert.equal(normalizeFileName("app_1a2b3c4d.js"), "app_1a2b3c4d.js");
  assert.equal(normalizeFileName("x.12345678"), "x.12345678");
  assert.equal(normalizeFileName("app-1a2b3c4d"), "app");
  assert.equal(normalizeFileName("a-b.0f0f0f0f-9e9e9e9e.min.js.map"), "a-b.min.js.map");
});

test("matchGlob", () => {
  assert.equal(matchGlob("dist/**", "dist"), true);
  assert.equal(matchGlob("a/**/b", "a/x/y/b"), true);
  assert.equal(matchGlob("**/*.js", "a.js"), true);
  assert.equal(matchGlob("a**.js", "a/b.js"), false);
  assert.equal(matchGlob("a?.js", "a.js"), false);
  assert.equal(matchGlob("*.js", ".hidden.js"), true);
  assert.equal(matchGlob("a.js", "abjs"), false);
  assert.equal(matchGlob("A.js", "a.js"), false);
});

test("groupAssets membership, exclude and limits", () => {
  const assets = [{ path: "v.js", size: 600 }, { path: "B.js", size: 400 }, { path: "a.css", size: 1 }];
  const result = groupAssets(assets, [
    { name: "all", include: ["*.js", "v*"], limit: "1kB" },
    { name: "own", include: ["*.js"], exclude: ["v.?s"] },
  ]);
  assert.deepEqual(result, {
    groups: [
      { name: "all", files: ["B.js", "v.js"], size: 1000, limit: 1000, over: false },
      { name: "own", files: ["B.js"], size: 400, limit: null, over: false },
    ],
    ungrouped: ["a.css"],
  });
});

test("groupAssets errors", () => {
  assert.throws(() => groupAssets([], [{ name: "a", include: [] }, { name: "a", include: [] }]), Error);
  assert.throws(() => groupAssets([], [{ name: "a", include: [], limit: "big" }]), Error);
});

test("attributePackages", () => {
  assert.deepEqual(
    attributePackages([
      { path: "x/node_modules/b/i.js", size: 4 },
      { path: "node_modules/a/node_modules/@s/p/i.js", size: 4 },
      { path: "my_node_modules/z.js", size: 9 },
    ]),
    [{ name: "(app)", size: 9 }, { name: "@s/p", size: 4 }, { name: "b", size: 4 }],
  );
  assert.deepEqual(attributePackages([]), []);
});

const ok = (commit: string, createdAt: number) => ({ commit, createdAt, status: "success" as const });

test("selectBaseline", () => {
  assert.deepEqual(selectBaseline(["a", "b"], [ok("b", 99), ok("a", 1), ok("z", 100)]), { commit: "a", createdAt: 1, depth: 0 });
  assert.deepEqual(selectBaseline(["a"], [ok("a", 5), ok("a", 3)]), { commit: "a", createdAt: 5, depth: 0 });
  assert.deepEqual(selectBaseline(["a", "b"], [ok("b", 2)], { maxDepth: 1 }), { commit: "b", createdAt: 2, depth: 1 });
});

test("selectBaseline default maxDepth", () => {
  const history = Array.from({ length: 60 }, (_, i) => `c${i}`);
  assert.equal(selectBaseline(history, [ok("c50", 1)])?.depth, 50);
  assert.equal(selectBaseline(history, [ok("c51", 1)]), null);
});

const M = "<!-- bundle-size:k_1 -->";
const opts = { key: "k_1", botLogin: "bot", hasChanges: false };

test("planComment without our comment", () => {
  const others = [
    { id: 1, author: "dev", body: `${M}\nx` },
    { id: 2, author: "bot", body: `intro\n${M}` },
    { id: 3, author: "bot", body: `${M} extra\nx` },
  ];
  assert.deepEqual(planComment(others, "r", opts), { action: "create", id: null, body: `${M}\nr`, deleteIds: [] });
  assert.deepEqual(planComment(others, "r", { ...opts, onlyWhenChanged: true }), { action: "skip", id: null, body: null, deleteIds: [] });
  assert.equal(planComment([], "r", { ...opts, onlyWhenChanged: true, hasChanges: true }).action, "create");
});

test("planComment with our comments", () => {
  const mine = [100, 20, 3].map((id) => ({ id, author: "bot", body: `${M}\r\nold` }));
  assert.deepEqual(planComment(mine, "a\r\nb", { ...opts, onlyWhenChanged: true }), {
    action: "update", id: 3, body: `${M}\na\nb`, deleteIds: [20, 100],
  });
  assert.deepEqual(planComment(mine, "old", opts), { action: "skip", id: 3, body: null, deleteIds: [20, 100] });
});

test("planComment invalid key", () => {
  assert.throws(() => planComment([], "r", { ...opts, key: "" }), Error);
  assert.throws(() => planComment([], "r", { ...opts, key: "a b" }), Error);
});
