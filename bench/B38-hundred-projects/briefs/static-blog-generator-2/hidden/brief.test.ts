import { test } from "node:test";
import assert from "node:assert/strict";
import { selectPublished, assignPermalinks, buildArchive, relatedPosts, buildToc, absolutizeUrls } from "../src/index.ts";

const slugs = (a: { slug: string }[]) => a.map((p) => p.slug);
const item = (level: number, text: string, anchor: string, children: unknown[] = []) => ({ level, text, anchor, children });
const mk = (slug: string, date: string, ...tags: string[]) => ({ slug, date, tags });
const posts = [mk("t", "2024-01-01", "js", "css"), mk("a", "2024-01-02", "JS"), mk("b", "2023-01-01", "js", "css"),
  mk("c", "2022-01-01", "css"), mk("d", "2024-01-03", "go"), mk("e", "2021-01-01", "js")];

test("selectPublished", () => {
  const p = [{ slug: "a", date: "2024-01-01" }, { slug: "b", date: "2024-03-01" }, { slug: "c", date: "2024-02-01", draft: true }];
  assert.deepEqual(selectPublished(p, "2024-02-15"), [p[0]]);
  assert.deepEqual(slugs(selectPublished(p, "2024-02-15", { includeDrafts: true })), ["c", "a"]);
  assert.deepEqual(slugs(selectPublished(p, "2024-02-15", { includeFuture: true })), ["b", "a"]);
  const q = [{ slug: "z", date: "2024-01-01" }, { slug: "m", date: "2024-01-01" }, { slug: "f", date: "2025-01-01" }];
  assert.deepEqual(slugs(selectPublished(q, "2024-01-01", { includeFuture: true })), ["f", "m", "z"]);
  assert.deepEqual(slugs(q), ["z", "m", "f"]);
  assert.deepEqual(slugs(selectPublished([{ slug: "l", date: "2000-02-29" }], "2024-02-29")), ["l"]);
  assert.throws(() => selectPublished([], "2023-02-29"), RangeError);
  assert.throws(() => selectPublished([{ slug: "d", date: "2024-1-05", draft: true }], "2024-02-01"), RangeError);
});

test("assignPermalinks", () => {
  assert.deepEqual(assignPermalinks([{ slug: "hello", date: "2024-03-05" }], ":year/:month/:day/:slug"), ["/2024/03/05/hello/"]);
  assert.deepEqual(assignPermalinks([{ slug: "news", date: "2024-05-01" }, { slug: "news", date: "2023-01-01" }], "//posts//:slug/"), ["/posts/news-2/", "/posts/news/"]);
  const d = "2024-01-01";
  assert.deepEqual(assignPermalinks([{ slug: "a", date: d }, { slug: "a", date: d }, { slug: "a-2", date: d }, { slug: "a", date: d }], ":slug"), ["/a/", "/a-2/", "/a-2-2/", "/a-3/"]);
  assert.throws(() => assignPermalinks([], ":year/:title/:slug"), Error);
  assert.throws(() => assignPermalinks([], ":year/:month"), Error);
  assert.throws(() => assignPermalinks([], ":slug_x"), Error);
});

test("buildArchive", () => {
  assert.deepEqual(buildArchive([]), []);
  assert.deepEqual(buildArchive([{ slug: "a", date: "2024-01-09" }, { slug: "b", date: "2024-01-20" }]),
    [{ year: 2024, count: 2, months: [{ month: 1, count: 2, slugs: ["b", "a"] }] }]);
  assert.deepEqual(buildArchive([{ slug: "x", date: "2023-12-31" }, { slug: "q", date: "2024-02-01" }, { slug: "p", date: "2024-02-01" }, { slug: "r", date: "2024-11-01" }]), [
    { year: 2024, count: 3, months: [{ month: 11, count: 1, slugs: ["r"] }, { month: 2, count: 2, slugs: ["p", "q"] }] },
    { year: 2023, count: 1, months: [{ month: 12, count: 1, slugs: ["x"] }] },
  ]);
});

test("relatedPosts", () => {
  assert.deepEqual(relatedPosts(posts, "t", 10), ["b", "c", "a", "e"]);
  assert.deepEqual(relatedPosts(posts, "a", 2), ["t", "b"]);
  assert.deepEqual(relatedPosts(posts, "t", 0), []);
  const q = [mk("t", "2024-01-01", " X ", "x", "", "y"), mk("n", "2024-01-01", "x", "X", ""), mk("m", "2024-01-01", "x"), mk("o", "2024-01-01", "")];
  assert.deepEqual(relatedPosts(q, "t", 9), ["m", "n"]);
  assert.throws(() => relatedPosts(posts, "nope", 1), Error);
  assert.throws(() => relatedPosts(posts, "t", -1), RangeError);
  assert.throws(() => relatedPosts(posts, "t", 1.5), RangeError);
});

test("buildToc", () => {
  assert.deepEqual(buildToc("# Title\n## Set *up*\n### The `cli`\n## Set up ##"),
    [item(2, "Set up", "set-up", [item(3, "The cli", "the-cli")]), item(2, "Set up", "set-up-1")]);
  assert.deepEqual(buildToc("### [Docs](/d) & more!\n```\n## no\n```\n## Next"),
    [item(3, "Docs & more!", "docs-more"), item(2, "Next", "next")]);
  assert.deepEqual(buildToc("# A\r\n## A\r\n ## indented\r\n##nospace\r\n## ``\r\n~~~\r\n```\r\n## hidden"),
    [item(2, "A", "a-1")]);
  assert.deepEqual(buildToc("## ?!\n## ---\n## Été  - C# _x_"),
    [item(2, "?!", "section"), item(2, "---", "section-1"), item(2, "Été  - C# _x_", "été-c-_x_")]);
  assert.deepEqual(buildToc("# a\n#### d\n## b", { minLevel: 1, maxLevel: 4 }),
    [item(1, "a", "a", [item(4, "d", "d"), item(2, "b", "b")])]);
  assert.throws(() => buildToc("", { minLevel: 4 }), RangeError);
  assert.throws(() => buildToc("", { maxLevel: 7 }), RangeError);
});

test("absolutizeUrls", () => {
  assert.equal(absolutizeUrls('<a href="/about">A</a> <img src="cat.png">', "https://x.org/blog/", "/2024/hello/"),
    '<a href="https://x.org/blog/about">A</a> <img src="https://x.org/blog/2024/hello/cat.png">');
  assert.equal(absolutizeUrls('<a href="#top">T</a> <a href="../other/?q=1">O</a> <a href="mailto:a@b.c">M</a>', "https://x.org", "/2024/hello/"),
    '<a href="https://x.org/2024/hello/#top">T</a> <a href="https://x.org/2024/other/?q=1">O</a> <a href="mailto:a@b.c">M</a>');
  const same = '<a href="">a</a><img src="//cdn/x.png" data-src="y.png"><a href="HTTPS://y.z">b</a><a href=\'q\'>c</a>';
  assert.equal(absolutizeUrls(same, "http://x.org", "/p/"), same);
  const r = (v: string) => absolutizeUrls(`<a href="${v}">`, "http://x.org", "/a/b/page");
  const w = (v: string) => `<a href="http://x.org${v}">`;
  assert.equal(r("?p=2"), w("/a/b/page?p=2"));
  assert.equal(r("./c.png"), w("/a/b/c.png"));
  assert.equal(r(".."), w("/a/"));
  assert.equal(r("../../../../z#s/.."), w("/z#s/.."));
  assert.throws(() => absolutizeUrls("", "x.org", "/"), Error);
  assert.throws(() => absolutizeUrls("", "https://x.org", "p/"), Error);
});
