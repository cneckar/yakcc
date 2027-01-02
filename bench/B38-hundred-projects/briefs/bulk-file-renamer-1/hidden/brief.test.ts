import { test } from "node:test";
import assert from "node:assert/strict";
import { splitName, matchGlob, convertCase, expandTemplate, findConflicts, orderRenames, undoSteps, formatPreview } from "../src/index.ts";

const r = (from: string, to: string) => ({ from, to });

test("splitName", () => {
  assert.deepEqual(splitName("archive.tar.gz"), { stem: "archive.tar", ext: ".gz" });
  assert.deepEqual(splitName(".env"), { stem: ".env", ext: "" });
  assert.deepEqual([splitName("README"), splitName("notes.")], [{ stem: "README", ext: "" }, { stem: "notes", ext: "." }]);
});

test("matchGlob wildcards and literals", () => {
  assert.deepEqual([matchGlob("*.jpg", "cat.jpg"), matchGlob("*.jpg", "cat.JPG"), matchGlob("cat*", "cat")], [true, false, true]);
  assert.deepEqual([matchGlob("img_?.png", "img_1.png"), matchGlob("img_?.png", "img_12.png"), matchGlob("img_?.png", "img_.png")], [true, false, false]);
  assert.deepEqual([matchGlob("a.[1](+)", "a.[1](+)"), matchGlob("a.c", "abc"), matchGlob("cat", "bobcat")], [true, false, false]);
});

test("matchGlob leading dot", () => {
  assert.deepEqual([matchGlob("*", ".env"), matchGlob("?env", ".env"), matchGlob(".*", ".env")], [false, false, true]);
});

test("convertCase", () => {
  assert.equal(convertCase("myHoliday_photo  01", "kebab"), "my-holiday-photo-01");
  assert.equal(convertCase("--XMLFile v2Final--", "snake"), "xmlfile_v2_final");
  assert.equal(convertCase("the QUICK-fox", "title"), "The Quick Fox");
  assert.equal(convertCase("a.B (c)", "kebab"), "a.b-(c)");
  assert.deepEqual([convertCase(" My_File ", "upper"), convertCase("My--File", "lower")], [" MY_FILE ", "my--file"]);
});

test("expandTemplate tokens", () => {
  assert.equal(expandTemplate("{name}-{n:3}.{ext}", { filename: "a.b.txt", index: 7 }), "a.b-007.txt");
  const modified = new Date("2024-03-05T23:30:00Z");
  assert.equal(expandTemplate("{date}_{{{n:2}}}", { filename: "x", index: 123, modified }), "2024-03-05_{123}");
  assert.equal(expandTemplate("{day}.{month}.{year} {n}{ext}", { filename: ".env", index: 0, modified }), "05.03.2024 0");
  assert.equal(expandTemplate("{name}", { filename: "{n}.txt", index: 1 }), "{n}");
});

test("expandTemplate errors", () => {
  const ctx = { filename: "a.txt", index: 1 };
  for (const bad of ["{size}", "{}", "{n:0}", "{n:10}", "{Name}", "{name", "name}", "{date}", "{year}"]) {
    assert.throws(() => expandTemplate(bad, ctx), Error, bad);
  }
});

test("findConflicts allows swaps, chains and case-only renames", () => {
  assert.deepEqual(findConflicts([r("a", "b"), r("b", "a")], ["a", "b"]), []);
  assert.deepEqual(findConflicts([r("a.txt", "A.txt"), r("k", "k")], ["a.txt", "k"], { caseInsensitive: true }), []);
});

test("findConflicts reasons", () => {
  assert.deepEqual(
    findConflicts([r("a", ""), r("b", "."), r("c", ".."), r("d", "x/y"), r("zz", "q\0")], ["a", "b", "c", "d"]),
    [0, 1, 2, 3, 4].map((index) => ({ index, reason: "invalid-name" })),
  );
  assert.deepEqual(findConflicts([r("a", "b"), r("z", "y")], ["a", "b"]), [
    { index: 0, reason: "target-exists" }, { index: 1, reason: "missing-source" },
  ]);
  assert.deepEqual(findConflicts([r("a", "x"), r("a", "x")], ["a"]), [
    { index: 0, reason: "duplicate-source" }, { index: 1, reason: "duplicate-source" },
  ]);
  assert.deepEqual(findConflicts([r("a", "b"), r("b", "b")], ["a", "b"]), [
    { index: 0, reason: "duplicate-target" }, { index: 1, reason: "duplicate-target" },
  ]);
  assert.deepEqual(findConflicts([r("a", "b"), r("b", "c/d")], ["a", "b"]), [{ index: 1, reason: "invalid-name" }]);
});

test("findConflicts case sensitivity", () => {
  const renames = [r("a", "c"), r("b", "C")];
  assert.deepEqual(findConflicts(renames, ["a", "b"]), []);
  assert.deepEqual(findConflicts(renames, ["a", "b"], { caseInsensitive: true }), [
    { index: 0, reason: "duplicate-target" }, { index: 1, reason: "duplicate-target" },
  ]);
  assert.deepEqual(findConflicts([r("a", "B")], ["a", "b"], { caseInsensitive: true }), [{ index: 0, reason: "target-exists" }]);
});

test("orderRenames chains", () => {
  assert.deepEqual(orderRenames([r("a", "b"), r("k", "k"), r("b", "c")], ["a", "b", "k"]), [r("b", "c"), r("a", "b")]);
  assert.deepEqual(orderRenames([r("a", "b"), r("b", "c"), r("x", "y")], ["a", "b", "x"]), [r("b", "c"), r("a", "b"), r("x", "y")]);
});

test("orderRenames cycles", () => {
  const input = [r("a", "b"), r("b", "a")];
  assert.deepEqual(orderRenames(input, ["a", "b"]), [r("a", "a.tmp1"), r("b", "a"), r("a.tmp1", "b")]);
  assert.deepEqual(input, [r("a", "b"), r("b", "a")]);
  assert.deepEqual(
    orderRenames([r("a", "b"), r("b", "c"), r("c", "a"), r("d", "a.tmp2")], ["a", "b", "c", "d", "a.tmp1"]),
    [r("d", "a.tmp2"), r("a", "a.tmp3"), r("c", "a"), r("b", "c"), r("a.tmp3", "b")],
  );
});

test("undoSteps", () => {
  const steps = [r("a", "b"), r("c", "d")];
  assert.deepEqual(undoSteps(steps), [r("d", "c"), r("b", "a")]);
  assert.deepEqual(undoSteps(steps, 1), [r("b", "a")]);
  assert.deepEqual(undoSteps(steps, 0), []);
  assert.deepEqual(steps, [r("a", "b"), r("c", "d")]);
  for (const n of [-1, 3, 1.5]) assert.throws(() => undoSteps(steps, n), RangeError);
});

test("formatPreview", () => {
  assert.equal(
    formatPreview([r("a.txt", "b.txt"), r("long-name.txt", "long-name.txt"), r("cc.md", "b.txt")], [{ index: 2, reason: "duplicate-target" }]),
    "a.txt -> b.txt\ncc.md -> b.txt  [duplicate-target]\n1 to rename, 1 unchanged, 1 conflicting",
  );
  assert.equal(formatPreview([r("x", "x")], []), "0 to rename, 1 unchanged, 0 conflicting");
  assert.equal(
    formatPreview([r("a", "b"), r("gone", "gone")], [{ index: 1, reason: "missing-source" }]),
    "a    -> b\ngone -> gone  [missing-source]\n1 to rename, 0 unchanged, 1 conflicting",
  );
});
