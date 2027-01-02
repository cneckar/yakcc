import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalizeUrl, cleanTitle, normalizeTags, renderTemplate, splitNote, mergeHighlights } from "../src/index.ts";

test("canonicalizeUrl", () => {
  assert.equal(canonicalizeUrl("HTTPS://User:pw@Example.COM:443/a/?utm_source=x&id=7&FBCLID=abc#top"), "https://example.com/a/?id=7");
  assert.equal(canonicalizeUrl("http://example.com?gclid=1&mc_cid=2&mc_eid=3&UTM_x"), "http://example.com/");
  assert.equal(canonicalizeUrl("https://example.com:8080/s?q=a%20b&&flag&ref=utm_x"), "https://example.com:8080/s?q=a%20b&flag&ref=utm_x");
  assert.throws(() => canonicalizeUrl("ftp://example.com/"), TypeError);
  assert.throws(() => canonicalizeUrl("/relative"), TypeError);
});

test("cleanTitle suffix and whitespace", () => {
  assert.equal(cleanTitle("  How to \n bake - Food Blog ", " food   blog", "https://food.example/x"), "How to bake");
  assert.equal(cleanTitle("A | Site | Site", "Site", "https://site.example/"), "A | Site");
  assert.equal(cleanTitle("News · Site – Site", "Site", ""), "News · Site");
  assert.equal(cleanTitle("News — Site", "Site", ""), "News");
  assert.equal(cleanTitle("News · Site", "Site", ""), "News");
  assert.equal(cleanTitle("Site - About", "Site", ""), "Site - About");
  assert.equal(cleanTitle("Site", "Site", ""), "Site");
});

test("cleanTitle fallback and truncation", () => {
  assert.equal(cleanTitle("   ", "Site", "https://www.example.org/page"), "example.org");
  assert.equal(cleanTitle("", "", "not a url"), "Untitled");
  assert.equal(cleanTitle("", "", "mailto:a@example.com"), "Untitled");
  assert.equal(cleanTitle("x".repeat(100), "", ""), "x".repeat(100));
  assert.equal(cleanTitle("x".repeat(98) + " yz", "", ""), "x".repeat(98) + "…");
  assert.equal(cleanTitle("😀".repeat(101), "", ""), "😀".repeat(99) + "…");
});

test("normalizeTags", () => {
  assert.deepEqual(normalizeTags("#Web Dev, reading,, web  dev\n##TS"), ["web-dev", "reading", "ts"]);
  assert.deepEqual(normalizeTags(" , # ,"), []);
  assert.deepEqual(normalizeTags("c#, # a"), ["c#", "a"]);
  assert.deepEqual(normalizeTags("a,a,b,c,d,e,f,g,h,i,j,k"), ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]);
});

test("renderTemplate", () => {
  assert.equal(renderTemplate("# {{title}}\n{{ url }}", { title: "Hi", url: "u" }), "# Hi\nu");
  assert.equal(renderTemplate("by {{author| unknown }}{{missing}}.", { author: "" }), "by  unknown .");
  assert.equal(renderTemplate("{{a}} {{bad name}} {x}", { a: "{{b}}", b: "no" }), "{{b}} {{bad name}} {x}");
  assert.equal(renderTemplate("[{{toString}}][{{A|}}]", { a: "1" }), "[][]");
  assert.equal(renderTemplate("{{a|z}}", { a: "v" }), "v");
});

test("splitNote", () => {
  assert.deepEqual(splitNote("aaa\n\nbbb\n \n\ncccccc", 8), ["aaa\n\nbbb", "cccccc"]);
  assert.deepEqual(splitNote("hello big world\n\nok", 9), ["hello big", "world\n\nok"]);
  assert.deepEqual(splitNote("a\r\nb\r\n\r\n  c  ", 20), ["a\nb\n\nc"]);
  assert.deepEqual(splitNote("a\n\nbcdefg", 4), ["a", "bcde", "fg"]);
  assert.deepEqual(splitNote("😀😀😀", 2), ["😀😀", "😀"]);
  assert.deepEqual(splitNote(" \n\n \n", 5), []);
  assert.throws(() => splitNote("a", 0), RangeError);
  assert.throws(() => splitNote("a", 1.5), RangeError);
});

test("mergeHighlights", () => {
  assert.deepEqual(
    mergeHighlights("The quick brown fox", [{ start: 10, end: 15, note: "colour" }, { start: 4, end: 9, note: " speed " }]),
    [{ start: 4, end: 15, text: "quick brown", notes: ["speed", "colour"] }]);
  assert.deepEqual(
    mergeHighlights("abcdef", [{ start: 4, end: 99 }, { start: -5, end: 2 }, { start: 3, end: 3, note: "x" }]),
    [{ start: 0, end: 2, text: "ab", notes: [] }, { start: 4, end: 6, text: "ef", notes: [] }]);
  const input = [{ start: 2, end: 4, note: "b" }, { start: 0, end: 6, note: "a" }, { start: 5, end: 6, note: "b " }, { start: 6, end: 7, note: "  " }];
  const copy = structuredClone(input);
  assert.deepEqual(mergeHighlights("abcdefgh", input), [{ start: 0, end: 7, text: "abcdefg", notes: ["a", "b"] }]);
  assert.deepEqual(input, copy);
  assert.deepEqual(
    mergeHighlights("abcd", [{ start: 0, end: 2, note: "long" }, { start: 0, end: 1, note: "short" }]),
    [{ start: 0, end: 2, text: "ab", notes: ["short", "long"] }]);
});
