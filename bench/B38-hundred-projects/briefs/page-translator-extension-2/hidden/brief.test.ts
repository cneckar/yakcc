import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectBlocks, encodeRuns, decodeRuns, applyTranslations, restoreOriginals,
  sliceSelection, placePopup, resolveSiteRule,
} from "../src/index.ts";

const t = (id: string, text: string) => ({ type: "text" as const, id, text });
const el = (tag: string, children: any[] = [], attrs?: Record<string, string>) =>
  ({ type: "element" as const, tag, children, ...(attrs ? { attrs } : {}) });
const r = (id: string, text: string) => ({ id, text });

test("collectBlocks groups by block elements and br", () => {
  assert.deepEqual(
    collectBlocks(el("DIV", [
      t("a", "Hi "), el("b", [t("b", "you")]), t("e", ""), t("w", " "),
      el("P", [t("c", "Bye")]), t("d", "x"), el("br"), t("f", "y"),
    ])),
    [[r("a", "Hi "), r("b", "you"), r("w", " ")], [r("c", "Bye")], [r("d", "x")], [r("f", "y")]]);
  assert.deepEqual(collectBlocks(el("div", [el("p", [t("a", "42 !")]), el("p", [t("b", "é")])])), [[r("b", "é")]]);
});

test("collectBlocks skips excluded subtrees", () => {
  const skipped = [
    el("script", [t("1", "no")]), el("style", [t("2", "no")]), el("noscript", [t("3", "no")]),
    el("CODE", [t("4", "no")]), el("textarea", [t("5", "no")]),
    el("span", [t("6", "no")], { translate: "no" }),
    el("span", [t("7", "no")], { contenteditable: "" }),
    el("span", [t("8", "no")], { contenteditable: "true" }),
    el("span", [el("span", [t("9", "no")], { translate: "yes" })], { class: "x  notranslate" }),
  ];
  assert.deepEqual(collectBlocks(el("p", [t("a", "A"), ...skipped, t("b", "B")])), [[r("a", "A"), r("b", "B")]]);
  assert.deepEqual(collectBlocks(el("div", [t("a", "A"), el("pre", [t("x", "no")]), t("b", "B")])), [[r("a", "A")], [r("b", "B")]]);
  assert.deepEqual(collectBlocks(el("div", [t("a", "A")], { translate: "no" })), []);
  assert.deepEqual(
    collectBlocks(el("p", [el("span", [t("a", "A")], { contenteditable: "false", class: "notranslated" })])),
    [[r("a", "A")]]);
});

test("encodeRuns", () => {
  assert.equal(encodeRuns(["a<b & c>d", "&lt;"]), "<0>a&lt;b &amp; c&gt;d</0><1>&amp;lt;</1>");
  assert.equal(encodeRuns([]), "");
});

test("decodeRuns accepts reordered markers and decodes entities", () => {
  assert.deepEqual(decodeRuns(" <1>monde</1>\n<0>Bonjour </0> ", 2), ["Bonjour ", "monde"]);
  assert.deepEqual(decodeRuns("<0>&amp;lt; &lt;&gt; &nbsp; &</0><1></1>", 2), ["&lt; <> &nbsp; &", ""]);
});

test("decodeRuns rejects bad input", () => {
  const bad: [string, number][] = [
    ["<0>a</0>", 2], ["<0>a</0><0>b</0>", 1], ["<0>a</0><1>b</1>", 1], ["<0>a</1>", 1],
    ["<0>a", 1], ["<0>a</0> et", 1], ["x<0>a</0>", 1], ["<00>a</00>", 1], ["< 0>a</0>", 1],
    ["<0><1>a</1></0>", 2], ["<0>a>b</0>", 1],
  ];
  assert.deepEqual(bad.map(([s, n]) => decodeRuns(s, n)), bad.map(() => null));
  assert.throws(() => decodeRuns("", -1), RangeError);
  assert.throws(() => decodeRuns("", 1.5), RangeError);
});

test("applyTranslations keeps surrounding whitespace", () => {
  const nodes = [r("a", " \n Hello "), r("b", "world")];
  assert.deepEqual(applyTranslations(nodes, { a: "\tBonjour\n", z: "q" }), {
    nodes: [r("a", " \n Bonjour "), r("b", "world")],
    undo: [{ id: "a", original: " \n Hello ", applied: " \n Bonjour " }],
  });
  assert.deepEqual(nodes, [r("a", " \n Hello "), r("b", "world")]);
});

test("applyTranslations leaves unchanged cases", () => {
  const nodes = [r("a", " "), r("b", "OK"), r("c", "Hi"), r("d", "")];
  assert.deepEqual(applyTranslations(nodes, { a: "x", b: " OK ", c: "  ", d: "y" }), { nodes, undo: [] });
});

test("restoreOriginals", () => {
  const undo = [
    { id: "a", original: "Hello", applied: "Bonjour" },
    { id: "b", original: "Bye", applied: "Salut" },
    { id: "z", original: "1", applied: "2" },
  ];
  assert.deepEqual(restoreOriginals([r("a", "Bonjour"), r("b", "Salut !"), r("c", "x")], undo),
    [r("a", "Hello"), r("b", "Salut !"), r("c", "x")]);
});

const runs = [r("a", "one two"), r("b", " three"), r("c", "four")];
const p = (id: string, offset: number) => ({ id, offset });

test("sliceSelection widens to words and handles direction", () => {
  assert.deepEqual(sliceSelection(runs, p("b", 3), p("a", 5)),
    [{ id: "a", start: 4, end: 7, text: "two" }, { id: "b", start: 0, end: 6, text: " three" }]);
  assert.deepEqual(sliceSelection(runs, p("a", 7), p("c", 2)),
    [{ id: "b", start: 0, end: 6, text: " three" }, { id: "c", start: 0, end: 4, text: "four" }]);
  assert.deepEqual(sliceSelection([r("a", "un café2, ok")], p("a", 4), p("a", 5)),
    [{ id: "a", start: 3, end: 8, text: "café2" }]);
  assert.deepEqual(sliceSelection(runs, p("a", 3), p("a", 4)), [{ id: "a", start: 3, end: 4, text: " " }]);
  assert.deepEqual(sliceSelection([r("a", "ab"), r("b", "cd")], p("a", 1), p("a", 2)),
    [{ id: "a", start: 0, end: 2, text: "ab" }]);
});

test("sliceSelection empty and errors", () => {
  assert.deepEqual([sliceSelection(runs, p("a", 2), p("a", 2)), sliceSelection(runs, p("a", 7), p("b", 0))], [[], []]);
  assert.throws(() => sliceSelection(runs, p("q", 0), p("a", 1)), Error);
  assert.throws(() => sliceSelection(runs, p("a", 0), p("a", 8)), RangeError);
  assert.throws(() => sliceSelection(runs, p("a", 0.5), p("a", 1)), RangeError);
});

const rect = (x: number, y: number) => ({ x, y, width: 40, height: 20 });
const size = (width: number, height: number) => ({ width, height });

test("placePopup fits below or above", () => {
  assert.deepEqual(placePopup(rect(100, 512), size(101, 60), size(800, 600), 8), { x: 69.5, y: 540, placement: "below" });
  assert.deepEqual(placePopup(rect(790, 108), size(100, 100), size(800, 200), 8), { x: 700, y: 0, placement: "above" });
});

test("placePopup when neither side fits", () => {
  assert.deepEqual(placePopup(rect(0, 40), size(50, 80), size(300, 120), 5), { x: 0, y: 40, placement: "below" });
  assert.deepEqual(placePopup(rect(0, 70), size(50, 80), size(300, 120), 5), { x: 0, y: 0, placement: "above" });
  assert.deepEqual(placePopup(rect(0, 50), size(400, 200), size(300, 120), 5), { x: 0, y: 0, placement: "below" });
});

const rule = (pattern: string, action: "always" | "never") => ({ pattern, action });

test("resolveSiteRule matching", () => {
  const sub = [rule("*.example.com", "always")];
  assert.equal(resolveSiteRule("a.b.example.com", sub), "always");
  assert.deepEqual([resolveSiteRule("example.com", sub), resolveSiteRule("badexample.com", sub)], ["ask", "ask"]);
  assert.equal(resolveSiteRule("News.Example.COM.", [rule("news.example.com", "never")]), "never");
  assert.equal(resolveSiteRule("example.com", [rule("Example.com.", "always")]), "always");
});

test("resolveSiteRule precedence", () => {
  const rules = [
    rule("a.news.example.com", "never"), rule("*.news.example.com", "always"),
    rule("*.example.com", "never"), rule("*", "always"),
  ];
  const hosts = ["a.news.example.com", "b.news.example.com", "shop.example.com", "other.org"];
  assert.deepEqual(hosts.map((h) => resolveSiteRule(h, rules)), ["never", "always", "never", "always"]);
  assert.equal(resolveSiteRule("x.org", [rule("x.org", "always"), rule("x.org", "never")]), "never");
});
