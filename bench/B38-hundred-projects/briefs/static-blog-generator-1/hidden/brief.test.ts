import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseFrontMatter, slugify, uniqueSlugs, renderMarkdown, makeExcerpt,
  publishedPosts, buildTagIndex, paginate, renderRssFeed,
} from "../src/index.ts";

const post = (slug: string, title: string, date: string, tags: string[] = [], draft?: boolean) =>
  ({ slug, title, date, tags, ...(draft === undefined ? {} : { draft }) });

test("front matter values and body", () => {
  assert.deepEqual(
    parseFrontMatter("---\r\ntitle: Hello: World\r\n\r\ntags: [a, 'b c', , \"d\"]\r\ndraft: true\r\nq: \"false\"\r\ne:\r\nx: 1\r\nx: 2\r\n---\r\n\r\nText\r\n"),
    { data: { title: "Hello: World", tags: ["a", "b c", "d"], draft: true, q: "false", e: "", x: "2" }, body: "\nText\n" },
  );
  assert.deepEqual(parseFrontMatter("---\nt: []\n---"), { data: { t: [] }, body: "" });
});

test("front matter absent or malformed", () => {
  assert.deepEqual(parseFrontMatter("text\n---\na: b\n---"), { data: {}, body: "text\n---\na: b\n---" });
  assert.throws(() => parseFrontMatter("---\na: b\n"), Error);
  assert.throws(() => parseFrontMatter("---\nnocolon\n---\n"), Error);
  assert.throws(() => parseFrontMatter("---\n : v\n---\n"), Error);
});

test("slugs", () => {
  assert.equal(slugify("Crème Brûlée: A How-To!"), "creme-brulee-a-how-to");
  assert.equal(slugify("  Don't Panic’s 2  "), "dont-panics-2");
  assert.equal(slugify("!!!"), "untitled");
  assert.deepEqual(uniqueSlugs(["A", "A", "A 2", "a!"]), ["a", "a-2", "a-2-2", "a-3"]);
});

test("markdown blocks", () => {
  assert.equal(renderMarkdown("one\r\n  two  \n## Head \n- a\n- b \ntail\n\n\n####### no\n#no"),
    "<p>one two</p>\n<h2>Head</h2>\n<ul><li>a</li><li>b</li></ul>\n<p>tail</p>\n<p>####### no #no</p>");
  assert.equal(renderMarkdown("```js\n# *a* <b>\n\n```  \nafter"),
    '<pre><code class="language-js"># *a* &lt;b&gt;\n\n</code></pre>\n<p>after</p>');
  assert.equal(renderMarkdown("```\nopen"), "<pre><code>open\n</code></pre>");
  assert.equal(renderMarkdown("\n  \n"), "");
});

test("markdown inline", () => {
  assert.equal(renderMarkdown("See [the **docs**](/d?a=1&b=2) it's \"x\" > y"),
    '<p>See <a href="/d?a=1&amp;b=2">the <strong>docs</strong></a> it\'s &quot;x&quot; &gt; y</p>');
  assert.equal(renderMarkdown("`*a* [b](c) <` and *em*"),
    "<p><code>*a* [b](c) &lt;</code> and <em>em</em></p>");
  assert.equal(renderMarkdown("**bold `a*b` [l](/u)**"),
    '<p><strong>bold <code>a*b</code> <a href="/u">l</a></strong></p>');
  assert.equal(renderMarkdown("[x](/x*y*z)"), '<p><a href="/x*y*z">x</a></p>');
  assert.equal(renderMarkdown("a * b ` c [d] (e)"), "<p>a * b ` c [d] (e)</p>");
});

test("excerpt", () => {
  assert.equal(makeExcerpt("<p>The <em>quick</em> brown fox</p>", 12), "The quick…");
  assert.equal(makeExcerpt("<ul><li>a &amp; b</li><li>c</li></ul>", 50), "a & b c");
  assert.equal(makeExcerpt("<p>&amp;lt;</p>\n<p>x</p>", 50), "&lt; x");
  assert.equal(makeExcerpt("abc def", 7), "abc def");
  assert.equal(makeExcerpt("abc def ghi", 8), "abc def…");
  assert.equal(makeExcerpt("abcdefgh", 4), "abc…");
  assert.throws(() => makeExcerpt("a", 0), RangeError);
});

test("published posts", () => {
  const a = post("a", "Zed", "2024-01-02");
  const b = post("b", "apple", "2024-01-02");
  const c = post("c", "New", "2024-03-01", [], true);
  const d = post("d", "Future", "2024-03-02");
  const e = post("0", "Zed", "2024-01-02");
  const input = [a, b, c, d, e];
  assert.deepEqual(publishedPosts(input, { now: "2024-03-01" }), [e, a, b]);
  assert.deepEqual(publishedPosts(input, { now: "2024-03-01", includeDrafts: true }), [c, e, a, b]);
  assert.deepEqual(input, [a, b, c, d, e]);
});

test("tag index", () => {
  const p = post("p", "P", "2024-01-01", ["Node JS"]);
  const q = post("q", "Q", "2024-01-01", ["web", " node-js ", "Node JS", "  "], true);
  const r = post("r", "R", "2024-01-01", [" b "]);
  assert.deepEqual(buildTagIndex([r, p, q]), [
    { tag: "Node JS", slug: "node-js", posts: [p, q] },
    { tag: "b", slug: "b", posts: [r] },
    { tag: "web", slug: "web", posts: [q] },
  ]);
});

test("pagination", () => {
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 2, "//blog//all"), [
    { number: 1, totalPages: 3, items: [1, 2], url: "/blog/all/", prevUrl: null, nextUrl: "/blog/all/page/2/" },
    { number: 2, totalPages: 3, items: [3, 4], url: "/blog/all/page/2/", prevUrl: "/blog/all/", nextUrl: "/blog/all/page/3/" },
    { number: 3, totalPages: 3, items: [5], url: "/blog/all/page/3/", prevUrl: "/blog/all/page/2/", nextUrl: null },
  ]);
  assert.deepEqual(paginate([], 5, ""), [
    { number: 1, totalPages: 1, items: [], url: "/", prevUrl: null, nextUrl: null },
  ]);
  assert.throws(() => paginate([1], 0, "/"), RangeError);
  assert.throws(() => paginate([1], 2.5, "/"), RangeError);
});

const site = { title: "A & B", url: "https://x.test//", description: "'d'" };
const item = (n: number, date = "2024-03-05") => ({ slug: `s${n}`, title: `T${n}`, date, excerpt: '<"ok">' });
const head = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n<channel>\n<title>A &amp; B</title>\n<link>https://x.test/</link>\n<description>&apos;d&apos;</description>\n';

test("rss feed", () => {
  assert.equal(renderRssFeed(site, [item(1), item(2)], 1),
    head + "<item>\n<title>T1</title>\n<link>https://x.test/posts/s1/</link>\n<guid>https://x.test/posts/s1/</guid>\n<pubDate>Tue, 05 Mar 2024 00:00:00 GMT</pubDate>\n<description>&lt;&quot;ok&quot;&gt;</description>\n</item>\n</channel>\n</rss>");
  const many = Array.from({ length: 12 }, (_, i) => item(i));
  assert.deepEqual(renderRssFeed(site, many).match(/<title>T\d+/g), many.slice(0, 10).map((p) => `<title>${p.title}`));
  assert.equal(renderRssFeed(site, [item(1)], 0), head + "</channel>\n</rss>");
  assert.throws(() => renderRssFeed(site, [], -1), RangeError);
  assert.throws(() => renderRssFeed(site, [item(1, "2023-02-29")]), RangeError);
});
