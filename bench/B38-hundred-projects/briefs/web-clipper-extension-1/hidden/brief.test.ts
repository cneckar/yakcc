import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanUrl, pickTitle, extractMainContent, toMarkdown, normalizeTags, makeExcerpt, splitNote } from "../src/index.ts";
import type { ElementNode, PageNode } from "../src/index.ts";

const el = (tag: string, ...c: (PageNode | string)[]): ElementNode => ({
  type: "element",
  tag,
  children: c.map((x): PageNode => (typeof x === "string" ? { type: "text", text: x } : x)),
});
const at = (attrs: Record<string, string>, e: ElementNode): ElementNode => ({ ...e, attrs });

test("cleanUrl", () => {
  assert.equal(cleanUrl("HTTPS://Example.com:443/a?utm_source=x&id=7&fbclid=abc#top"), "https://example.com/a?id=7");
  assert.equal(cleanUrl("http://example.com?gclid=1#/inbox"), "http://example.com/#/inbox");
  assert.equal(cleanUrl("https://e.com/?q=a%20b&&UTM_Medium=1&MC_EID=2&mc_cid=3&z=1#!x"), "https://e.com/?q=a%20b&z=1#!x");
  assert.throws(() => cleanUrl("ftp://example.com/"), Error);
  assert.throws(() => cleanUrl("/relative"), Error);
});

test("pickTitle", () => {
  const url = "https://www.example.org:8080/p";
  assert.equal(pickTitle({ url, documentTitle: "Tips - Part 2 | My Blog" }), "Tips - Part 2");
  assert.equal(pickTitle({ url, ogTitle: "  ", heading: "" }), "example.org");
  assert.equal(pickTitle({ url, ogTitle: " A \n - B ", documentTitle: "C" }), "A - B");
  assert.equal(pickTitle({ url, documentTitle: "Self-made — Site", heading: "H" }), "Self-made");
  assert.equal(pickTitle({ url, documentTitle: " ", heading: "Head | Line" }), "Head | Line");
});

test("extractMainContent prunes without mutating", () => {
  const input = el("body", el("script", "x()"), ...["style", "noscript", "nav", "header", "footer", "aside", "form", "iframe", "button"].map((t) => el(t, "no")), at({ hidden: "" }, el("p", "a")), at({ "aria-hidden": "true" }, el("p", "b")), "Hi");
  const copy = structuredClone(input);
  assert.deepEqual(extractMainContent(input), el("body", "Hi"));
  assert.deepEqual(input, copy);
});

test("extractMainContent chooses", () => {
  const long = el("article", "a much longer article");
  assert.deepEqual(extractMainContent(el("body", el("article", "short"), el("main", long))), long);
  const main = el("main", "x");
  assert.deepEqual(extractMainContent(el("body", el("div", el("p", "lots of text here")), main)), main);
  const good = el("section", el("p", "real words"));
  const linky = el("div", el("p", el("a", "a very long list of links"), "ab"));
  assert.deepEqual(extractMainContent(el("body", linky, good)), good);
  const first = el("div", el("p", "same"));
  assert.deepEqual(extractMainContent(el("body", first, el("div", el("p", "also")))), first);
  const loose = el("body", el("div", "loose"));
  assert.deepEqual(extractMainContent(loose), loose);
});

test("toMarkdown inline", () => {
  const link = at({ href: "/d" }, el("a", "the docs"));
  assert.equal(
    toMarkdown(el("div", el("h2", "Intro"), el("p", "Read ", link, el("b", " now ")))),
    "## Intro\n\nRead [the docs](/d) **now**",
  );
  assert.equal(toMarkdown(el("p", "  a \n\t", el("em", "b"), " ", el("code", "c"), el("br"), " d ")), "a *b* `c`\nd");
  assert.equal(
    toMarkdown(el("p", el("a", "plain"), at({ href: "/x" }, el("a", " ")), at({ src: "i.png" }, el("img")), el("img"), el("strong"))),
    "plain ![](i.png)",
  );
  assert.equal(toMarkdown({ type: "text", text: " hi  there " }), "hi there");
});

test("toMarkdown blocks", () => {
  assert.equal(toMarkdown(el("ul", el("li", "One", el("ol", el("li", "Sub"))), el("li", "Two"))), "- One\n  1. Sub\n- Two");
  assert.equal(
    toMarkdown(el("ol", el("li", "a"), el("li", " ", el("ul", el("li", "lost"))), el("li", "b", el("br"), "c"))),
    "1. a\n2. b c",
  );
  assert.equal(toMarkdown(el("pre", "\n  x = 1\n\n  y\n")), "```\n  x = 1\n\n  y\n```");
  assert.equal(toMarkdown(el("blockquote", el("p", "a"), el("p", "b"))), "> a\n>\n> b");
  assert.equal(toMarkdown(el("div", "lead", el("p", "body"), el("h1", " "), el("pre", " \n "), "tail")), "lead\n\nbody\n\ntail");
  assert.equal(toMarkdown(el("h3", "a", el("br"), "b")), "### a b");
});

test("normalizeTags", () => {
  assert.deepEqual(normalizeTags("#Web Dev, news,, NEWS"), ["web-dev", "news"]);
  assert.deepEqual(normalizeTags("## A  b\n#,c"), ["a-b", "c"]);
  assert.deepEqual(normalizeTags("a,a,b,c,d,e,f,g,h,i,j,k"), ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]);
});

test("makeExcerpt", () => {
  assert.equal(makeExcerpt("The quick brown fox", 12), "The quick…");
  assert.equal(makeExcerpt("Supercalifragilistic", 6), "Super…");
  assert.equal(makeExcerpt("  ab \n cd ", 5), "ab cd");
  assert.equal(makeExcerpt("The quick brown", 10), "The quick…");
  assert.throws(() => makeExcerpt("a", 0), RangeError);
});

test("splitNote", () => {
  assert.deepEqual(splitNote("aaa\n\nbbb\n\nccc", 8), ["aaa\n\nbbb", "ccc"]);
  assert.deepEqual(splitNote("hello big world\n\nok", 10), ["hello big", "world\n\nok"]);
  assert.deepEqual(splitNote("a\n\n\n  \n\n b", 20), ["a\n\n b"]);
  assert.deepEqual(splitNote("x\n\nabcdefghij", 4), ["x", "abcd", "efgh", "ij"]);
  assert.throws(() => splitNote("a", 1.5), RangeError);
});
