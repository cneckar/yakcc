import { test } from "node:test";
import assert from "node:assert/strict";
import { splitName, compareNatural, matchGlob, convertCase, sanitizeName, orderRenames, planUndo } from "../src/index.ts";

const r = (from: string, to: string) => ({ from, to });

test("splitName", () => {
  assert.deepEqual(splitName("archive.tar.gz"), { stem: "archive.tar", ext: "gz" });
  assert.deepEqual([".gitignore", "notes.", "README"].map(splitName), [
    { stem: ".gitignore", ext: "" },
    { stem: "notes.", ext: "" },
    { stem: "README", ext: "" },
  ]);
});

test("compareNatural: runs", () => {
  assert.equal(compareNatural("img2.png", "img10.png"), -1);
  assert.equal(compareNatural("b1", "A1"), 1);
  assert.equal(compareNatural("x9007199254740993", "x9007199254740992"), 1);
  assert.deepEqual([compareNatural("1a", "a1"), compareNatural("a", "a1")], [-1, -1]);
});

test("compareNatural: ties", () => {
  assert.deepEqual(
    [compareNatural("a01", "a1"), compareNatural("a", "A"), compareNatural("same", "same")],
    [-1, 1, 0],
  );
});

test("matchGlob: wildcards and whole name", () => {
  assert.equal(matchGlob("IMG_??.[jp][pn]g", "IMG_07.jpg"), true);
  assert.deepEqual([matchGlob("a*", "a"), matchGlob("a*", "Abc"), matchGlob("abc", "abcd")], [true, false, false]);
});

test("matchGlob: sets and literals", () => {
  assert.deepEqual([matchGlob("file[!0-9]", "file7"), matchGlob("file[!0-9]", "filex")], [false, true]);
  assert.deepEqual([matchGlob("[]a-]x", "]x"), matchGlob("[]a-]x", "-x"), matchGlob("[z-a]", "m")], [true, true, false]);
  assert.deepEqual([matchGlob("a[*", "a[bc"), matchGlob("{a}\\+(1)", "{a}\\+(1)")], [true, true]);
});

test("matchGlob: leading dot", () => {
  assert.equal(matchGlob("*.txt", ".hidden.txt"), false);
  assert.deepEqual([matchGlob("?a", ".a"), matchGlob("[.]a", ".a"), matchGlob(".*", ".a")], [false, false, true]);
});

test("convertCase: words", () => {
  assert.equal(convertCase("myHTMLParser_v2", "kebab"), "my-html-parser-v2");
  assert.equal(convertCase("file2Name", "snake"), "file2_name");
  assert.deepEqual(
    [convertCase("  holiday--PHOTOS ", "title"), convertCase("Big red.dog", "camel"), convertCase("_-.", "camel")],
    ["Holiday Photos", "bigRedDog", ""],
  );
});

test("convertCase: lower, upper, unknown", () => {
  assert.deepEqual([convertCase("My_ -File", "upper"), convertCase("My -File", "lower")], ["MY_ -FILE", "my -file"]);
  assert.throws(() => convertCase("a", "shout" as never), Error);
});

test("sanitizeName: characters and trimming", () => {
  assert.deepEqual(["a<b>:c.txt", "tab\there"].map((n) => sanitizeName(n)), ["a_b__c.txt", "tab_here"]);
  assert.equal(sanitizeName("what?. ", { replacement: "" }), "what");
  assert.deepEqual([sanitizeName(" . . "), sanitizeName(" .a")], ["unnamed", " .a"]);
});

test("sanitizeName: reserved names", () => {
  assert.equal(sanitizeName("con.tar.gz"), "con_.tar.gz");
  assert.deepEqual([sanitizeName("LPT9"), sanitizeName("console")], ["LPT9_", "console"]);
});

test("sanitizeName: length and options", () => {
  assert.deepEqual(
    [sanitizeName("abcdefgh.jpg", { maxLength: 8 }), sanitizeName("a.jpeg", { maxLength: 5 })],
    ["abcd.jpg", "a.jpe"],
  );
  assert.equal(sanitizeName("x".repeat(300)).length, 255);
  assert.throws(() => sanitizeName("a", { maxLength: 0 }), RangeError);
  assert.throws(() => sanitizeName("a", { replacement: "/" }), Error);
});

test("orderRenames: chains and cycles", () => {
  assert.deepEqual(orderRenames([r("a", "b"), r("b", "c")], ["a", "b"]), [r("b", "c"), r("a", "b")]);
  const swap = [r("a", "b"), r("b", "a")];
  assert.deepEqual(orderRenames(swap, ["a", "b"]), [r("a", "a.tmp1"), r("b", "a"), r("a.tmp1", "b")]);
  assert.deepEqual(swap, [r("a", "b"), r("b", "a")]);
  assert.deepEqual(
    orderRenames([r("a", "b"), r("b", "a"), r("c", "a.tmp2")], ["a", "b", "c", "a.tmp1"]),
    [r("c", "a.tmp2"), r("a", "a.tmp3"), r("b", "a"), r("a.tmp3", "b")],
  );
  assert.deepEqual(orderRenames([r("k", "k")], []), []);
});

test("orderRenames: errors", () => {
  assert.throws(() => orderRenames([r("a", "b"), r("a", "c")], ["a"]), /duplicate-source/);
  assert.throws(() => orderRenames([r("a", "b")], []), /missing-source/);
  assert.throws(() => orderRenames([r("a", "c"), r("b", "c")], ["a", "b"]), /duplicate-target/);
  assert.throws(() => orderRenames([r("a", "b"), r("b", "b")], ["a", "b"]), /target-exists/);
});

test("planUndo", () => {
  assert.deepEqual(planUndo([r("a", "b"), r("b", "c")], ["c"]), { steps: [r("c", "b"), r("b", "a")], skipped: [] });
  assert.deepEqual(planUndo([r("x", "y"), r("p", "q")], ["y", "x"]), {
    steps: [],
    skipped: [{ ...r("p", "q"), reason: "missing" }, { ...r("x", "y"), reason: "occupied" }],
  });
});
