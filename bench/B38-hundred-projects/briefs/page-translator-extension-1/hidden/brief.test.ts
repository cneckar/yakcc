import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectSegments, applyTranslations, extractSelection, protectTokens,
  restoreTokens, splitText, planBatches, needsTranslation,
} from "../src/index.ts";
import type { PageNode } from "../src/index.ts";

const t = (value: string): PageNode => ({ type: "text", value });
const el = (tag: string, children: PageNode[], attrs?: Record<string, string>): PageNode =>
  ({ type: "element", tag, children, ...(attrs ? { attrs } : {}) });

test("collectSegments: whitespace and letterless nodes", () => {
  assert.deepEqual(collectSegments(el("p", [t("  Hello "), t(" 42 "), t("  "), t("..."), t("\né\t")])), [
    { path: [0], text: "Hello", leading: "  ", trailing: " " },
    { path: [4], text: "é", leading: "\n", trailing: "\t" },
  ]);
});

test("collectSegments: skipped tags cannot be re-enabled", () => {
  const tree = el("div", ["SCRIPT", "style", "noscript", "Code", "pre", "textarea"].map((tag) =>
    el(tag, [el("span", [t("x")], { translate: "yes" })])));
  assert.deepEqual(collectSegments(tree), []);
});

test("collectSegments: translate attribute and notranslate class", () => {
  const tree = el("div", [
    el("div", [t("a"), el("b", [t("b")], { translate: "YES" })], { translate: "No" }),
    el("i", [t("c")], { class: "x  notranslate y" }),
    el("i", [t("d")], { class: "notranslate", translate: "yes" }),
    el("i", [t("e")], { class: "NoTranslate notranslated", translate: "maybe" }),
  ]);
  assert.deepEqual(collectSegments(tree).map((s) => [s.text, s.path]), [
    ["b", [0, 1, 0]], ["d", [2, 0]], ["e", [3, 0]],
  ]);
});

test("applyTranslations: keeps whitespace, last wins, no mutation", () => {
  const tree = el("p", [t("Yes"), el("code", [t(" No\n")])]);
  const before = structuredClone(tree);
  const out = applyTranslations(tree, [{ path: [1, 0], text: "x" }, { path: [1, 0], text: "  Non " }]);
  assert.deepEqual(out, el("p", [t("Yes"), el("code", [t(" Non\n")])]));
  assert.deepEqual(tree, before);
  assert.deepEqual(applyTranslations(t(" Hi\n"), [{ path: [], text: "  Salut " }]), t(" Salut\n"));
});

test("applyTranslations: rejects bad paths", () => {
  const tree = el("p", [t("a")]);
  assert.throws(() => applyTranslations(tree, [{ path: [], text: "x" }]), RangeError);
  assert.throws(() => applyTranslations(tree, [{ path: [3], text: "x" }]), RangeError);
  assert.throws(() => applyTranslations(tree, [{ path: [0, 0], text: "x" }]), RangeError);
});

test("extractSelection: across nodes and backwards", () => {
  const texts = ["Hello world", "   ", "goodbye"];
  const expected = [
    { node: 0, from: 6, to: 11, text: "world" },
    { node: 2, from: 0, to: 4, text: "good" },
  ];
  assert.deepEqual(extractSelection(texts, { node: 0, offset: 5 }, { node: 2, offset: 4 }), expected);
  assert.deepEqual(extractSelection(texts, { node: 2, offset: 4 }, { node: 0, offset: 5 }), expected);
  assert.deepEqual(extractSelection(["abc def"], { node: 0, offset: 7 }, { node: 0, offset: 3 }),
    [{ node: 0, from: 4, to: 7, text: "def" }]);
  assert.deepEqual(extractSelection(["abc"], { node: 0, offset: 1 }, { node: 0, offset: 1 }), []);
});

test("extractSelection: errors", () => {
  const ok = { node: 0, offset: 0 };
  assert.throws(() => extractSelection(["ab"], ok, { node: 1, offset: 0 }), RangeError);
  assert.throws(() => extractSelection(["ab"], { node: 0, offset: 3 }, ok), RangeError);
  assert.throws(() => extractSelection(["ab"], ok, { node: 0, offset: 0.5 }), RangeError);
});

test("protectTokens", () => {
  assert.deepEqual(protectTokens("Mail bob@example.com or see (https://example.com/a?b=1)."), {
    text: "Mail ⟦0⟧ or see (⟦1⟧).",
    tokens: ["bob@example.com", "https://example.com/a?b=1"],
  });
  assert.deepEqual(protectTokens("{a} {a} { b } ⟦5⟧"), {
    text: "⟦0⟧ ⟦1⟧ { b } ⟦2⟧",
    tokens: ["{a}", "{a}", "⟦5⟧"],
  });
  assert.deepEqual(protectTokens("http://x.io/{id}/a@b.com"), {
    text: "⟦0⟧",
    tokens: ["http://x.io/{id}/a@b.com"],
  });
  assert.deepEqual(protectTokens("see https://... or a@localhost"), {
    text: "see https://... or a@localhost",
    tokens: [],
  });
});

test("restoreTokens", () => {
  assert.deepEqual(restoreTokens("Voir ⟦ 1 ⟧ et ⟦0⟧", ["{a}", "{b}"]), { text: "Voir {b} et {a}", missing: [] });
  assert.deepEqual(restoreTokens("⟦0⟧ ⟦0⟧ ⟦ 7 ⟧", ["x", "y", "z"]), { text: "x x ⟦ 7 ⟧", missing: [1, 2] });
  assert.deepEqual(restoreTokens("⟦0⟧", ["⟦1⟧", "no"]), { text: "⟦1⟧", missing: [1] });
});

test("splitText: break rules", () => {
  assert.deepEqual(splitText("One. Two three four", 12), ["One. ", "Two three ", "four"]);
  assert.deepEqual(splitText("Hi!   there you", 5), ["Hi!  ", " ", "there", " you"]);
  assert.deepEqual(splitText("你好。再见朋友", 5), ["你好。", "再见朋友"]);
  assert.deepEqual(splitText("abcdefgh", 3), ["abc", "def", "gh"]);
  assert.deepEqual(splitText("ab😀cd", 3), ["ab", "😀c", "d"]);
  assert.deepEqual(splitText("", 5), []);
});

test("splitText: errors", () => {
  assert.throws(() => splitText("abc", 1), RangeError);
  assert.throws(() => splitText("abc", 2.5), RangeError);
});

test("planBatches", () => {
  assert.deepEqual(planBatches(["cat", "dog", "cat", "bird"], { dog: "chien" }, { maxItems: 10, maxChars: 100 }),
    { resolved: [null, "chien", null, null], batches: [["cat", "bird"]] });
  assert.deepEqual(planBatches(["aaaa", "bb", "cccccccc", "d"], {}, { maxItems: 5, maxChars: 6 }).batches,
    [["aaaa", "bb"], ["cccccccc"], ["d"]]);
  assert.deepEqual(planBatches(["a", "b", "c"], {}, { maxItems: 2, maxChars: 100 }).batches, [["a", "b"], ["c"]]);
  assert.deepEqual(planBatches(["constructor", "e"], { e: "" }, { maxItems: 2, maxChars: 100 }),
    { resolved: [null, ""], batches: [["constructor"]] });
});

test("planBatches: errors", () => {
  assert.throws(() => planBatches([], {}, { maxItems: 0, maxChars: 5 }), RangeError);
  assert.throws(() => planBatches([], {}, { maxItems: 1, maxChars: 1.5 }), RangeError);
});

test("needsTranslation", () => {
  const cases: [string | null | undefined, string, boolean][] = [
    ["en-GB", " EN_us ", false], ["fr", "en", true],
    [null, "en", true], [undefined, "en", true], ["  ", "en", true], ["UND", "en", true], ["auto", "en", true],
    ["zh-TW", "zh-CN", true], ["zh_HK", "zh-Hant", false], ["zh-Hans-TW", "zh", false],
  ];
  assert.deepEqual(cases.map(([s, d]) => needsTranslation(s, d)), cases.map((c) => c[2]));
  assert.throws(() => needsTranslation("en", "  "), RangeError);
});
