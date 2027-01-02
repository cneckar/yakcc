import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalizeUrl, cleanText, parseDate, dedupeArticles, categorize, nextPollDelay } from "../src/index.ts";

const art = (id: string, url: string, title: string, publishedAt: number | null, sources = [id]) => ({ id, url, title, publishedAt, sources });
const H48 = 48 * 3600 * 1000;
const T = 1709627400000;

test("canonicalizeUrl normalizes", () => {
  assert.equal(canonicalizeUrl("HTTP://WWW.Example.com:80/News/?utm_source=x&b=2&a=1#top"), "https://example.com/News?a=1&b=2");
  assert.equal(canonicalizeUrl("  https://u:p@example.com  "), "https://example.com/");
  assert.equal(canonicalizeUrl("http://example.com:443/a//"), "https://example.com/a");
  assert.equal(canonicalizeUrl("https://example.com:8080/a?&FBCLID=1&UTM_x=2&gclid=3"), "https://example.com:8080/a");
  assert.equal(canonicalizeUrl("https://example.com/?b=%20x&a=2&a=1"), "https://example.com/?a=2&a=1&b=%20x");
});

test("canonicalizeUrl rejects", () => {
  assert.deepEqual(["ftp://example.com/a", "/relative/path"].map((u) => canonicalizeUrl(u)), [null, null]);
});

test("cleanText", () => {
  assert.equal(cleanText("<p>Fish &amp; <b>chips</b></p>"), "Fish & chips");
  assert.equal(cleanText("1 < 2 &amp;lt; &#x41;&#66; &copy;"), "1 < 2 &lt; AB &copy;");
  assert.equal(cleanText(" a<br/>b<!-- c -->&nbsp;\n d <e"), "a b d <e");
  assert.equal(cleanText("&#1114112; &#xD800; &AMP; &#XE9;"), "&#1114112; &#xD800; &AMP; é");
});

test("parseDate ISO", () => {
  const values = ["2024-03-05T10:30:00+02:00", " 2024-03-05 08:30 ", "2024-03-05T08:30:00.1239Z", "2024-02-29"];
  assert.deepEqual(values.map((v) => parseDate(v)), [T, T, T + 123, Date.UTC(2024, 1, 29)]);
});

test("parseDate RSS", () => {
  const values = ["Tue, 5 Mar 2024 08:30:00 GMT", "fri,05 MAR 2024 03:30 EST", "5 Mar 2024 14:00:00 +0530"];
  assert.deepEqual(values.map((v) => parseDate(v)), [T, T, T]);
});

test("parseDate invalid", () => {
  const bad = ["2024-02-30", "2023-02-29", "2024-13-01", "2024-03-05T24:00Z", "2024-03-05T10:00+24:00", "5 Mar 2024 08:30:00", "March 5, 2024"];
  for (const v of bad) assert.equal(parseDate(v), null, v);
});

test("dedupe by URL keeps earliest and does not mutate", () => {
  const input = [art("a", "http://www.x.com/1/", "One", 2000, ["s2"]), art("b", "https://x.com/1", "Other", 1000, ["s1"])];
  const copy = structuredClone(input);
  assert.deepEqual(dedupeArticles(input), [art("b", "https://x.com/1", "Other", 1000, ["s1", "s2"])]);
  assert.deepEqual(input, copy);
});

test("dedupe by title window", () => {
  const ids = (t: number | null) =>
    dedupeArticles([art("a", "https://x.com/1", "Big News!", 0), art("b", "https://x.com/2", "big -- news", t)]).map((a) => a.id);
  assert.deepEqual([ids(H48), ids(H48 + 1), ids(null)], [["a"], ["a", "b"], ["a", "b"]]);
});

test("dedupe empty keys and bad URLs do not match", () => {
  assert.equal(dedupeArticles([art("a", "bad", "!!", 0), art("b", "bad", "??", 0)]).length, 2);
});

test("dedupe transitive, order, ties, null time, sources", () => {
  const out = dedupeArticles([
    art("a", "https://x.com/1", "Alpha", null),
    art("z", "https://x.com/9", "Zed", 5),
    art("b", "https://x.com/2", "Beta", 10),
    art("c", "https://x.com/1", "Beta", 10),
  ]);
  assert.deepEqual(out, [art("b", "https://x.com/2", "Beta", 10, ["a", "b", "c"]), art("z", "https://x.com/9", "Zed", 5)]);
  assert.deepEqual(dedupeArticles([art("q", "bad", "t", null, ["s2", "s1", "s2"])])[0].sources, ["s1", "s2"]);
});

const rules = [{ category: "tech", keywords: ["AI", "open source"] }, { category: "business", keywords: ["market"] }];

test("categorize scoring", () => {
  assert.deepEqual(categorize({ title: "Market rallies", summary: "Open-source AI leads" }, rules), ["business", "tech"]);
  assert.deepEqual(categorize({ title: "Said the marketer", summary: "" }, rules), ["uncategorized"]);
  assert.deepEqual(categorize({ title: "open", summary: "source" }, rules), ["uncategorized"]);
  assert.deepEqual(categorize({ title: "AI", summary: "market market market" }, rules), ["tech", "business"]);
});

test("categorize overlaps, duplicate keywords, limits", () => {
  const r = [{ category: "x", keywords: ["go", "GO!", "--"] }, { category: "y", keywords: ["ha ha"] }];
  assert.deepEqual(categorize({ title: "", summary: "go ha ha ha" }, r), ["y", "x"]);
  const many = ["a", "b", "c", "d"].map((c) => ({ category: c, keywords: ["k"] }));
  const a = { title: "k", summary: "" };
  assert.deepEqual(categorize(a, many), ["a", "b", "c"]);
  assert.deepEqual(categorize(a, many, { maxCategories: 1 }), ["a"]);
  assert.throws(() => categorize(a, many, { maxCategories: 0 }), RangeError);
  assert.throws(() => categorize(a, many, { maxCategories: 1.5 }), RangeError);
});

const b = { minSec: 60, maxSec: 3600 };
const p = (outcome: "new" | "unchanged" | "error", previousIntervalSec: number, consecutiveErrors = 0, retryAfterSec?: number) =>
  ({ outcome, previousIntervalSec, consecutiveErrors, ...(retryAfterSec === undefined ? {} : { retryAfterSec }) });

test("nextPollDelay", () => {
  const inputs = [
    p("new", 601), p("unchanged", 601), p("error", 600, 3), p("new", 80),
    p("error", 600, 10), p("new", 600, 0, 7200), p("new", 600, 0, 10),
  ];
  assert.deepEqual(inputs.map((i) => nextPollDelay(i, b)), [300, 901, 480, 60, 3600, 7200, 300]);
});

test("nextPollDelay errors", () => {
  assert.throws(() => nextPollDelay(p("new", 600), { minSec: 0, maxSec: 10 }), RangeError);
  assert.throws(() => nextPollDelay(p("new", 600), { minSec: 20, maxSec: 10 }), RangeError);
  assert.throws(() => nextPollDelay(p("error", 600, 0), b), RangeError);
});
