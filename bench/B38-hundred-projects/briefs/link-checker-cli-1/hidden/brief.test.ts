import { test } from "node:test";
import assert from "node:assert/strict";
import { extractLinks, collectAnchors, resolveLink, matchesIgnore, findBrokenLinks, judgeResponse, formatReport } from "../src/index.ts";

const eq = assert.deepEqual;
const internal = (path: string, fragment: string | null = null) => ({ kind: "internal", path, fragment });

test("extractLinks: forms, titles, order, CRLF", () => {
  eq(extractLinks('See [a](a.md) and ![i](img/p.png "P").\r\n<https://x.dev> <br> []()'),
    [{ href: "a.md", line: 1 }, { href: "img/p.png", line: 1 }, { href: "https://x.dev", line: 2 }, { href: "", line: 2 }]);
  eq(extractLinks('  [r]: ../b.md "T"\n[text][r]'), [{ href: "../b.md", line: 1 }]);
});

test("extractLinks: code is ignored", () => {
  eq(extractLinks("`[no](no.md)` [y](y.md)\n````js\n```\n[no](no.md)\n~~~~\n````\n` [z](z.md)"),
    [{ href: "y.md", line: 1 }, { href: "z.md", line: 7 }]);
  eq(extractLinks("~~~\n[no](no.md)"), []);
});

test("collectAnchors: slugs", () => {
  eq(collectAnchors("# Getting Started\n## API & `run()`\n#No\n####### no\n### See [the docs](d.md) ###\n## Über my_var-2"),
    ["getting-started", "api--run", "see-the-docs", "über-my_var-2"]);
});

test("collectAnchors: duplicates, html anchors, code", () => {
  eq(collectAnchors("# A\n# A-1\n# A\n# A"), ["a", "a-1", "a-2", "a-3"]);
  eq(collectAnchors('<a id="Top"></a>\n`<a id="no">`\n```\n# no\n```\n<a name="top"></a>\n# Top'), ["Top", "top", "top"]);
});

test("resolveLink: external, skipped, invalid", () => {
  eq(resolveLink("a.md", " HTTPS://x.dev/p?q=1#f "), { kind: "external", url: "HTTPS://x.dev/p?q=1" });
  eq(resolveLink("a.md", "//cdn.dev/x#y"), { kind: "external", url: "https://cdn.dev/x" });
  eq(resolveLink("a.md", "mailto:a@b.co"), { kind: "skipped" });
  eq(resolveLink("a.md", "  "), { kind: "invalid" });
  eq(resolveLink("a.md", "%zz.md"), { kind: "invalid" });
  eq(resolveLink("a.md", "../x.md"), { kind: "invalid" });
});

test("resolveLink: internal", () => {
  eq(resolveLink("guide/intro.md", "../api/My%20File.md?v=2#Use"), internal("api/My File.md", "Use"));
  eq(resolveLink("guide/intro.md", "#setup"), internal("guide/intro.md", "setup"));
  eq(resolveLink("guide/intro.md", "./b.md#"), internal("guide/b.md"));
  eq(resolveLink("guide/intro.md", "/c//d/"), internal("c/d"));
  eq(resolveLink("guide/intro.md", ".."), internal(""));
});

test("matchesIgnore", () => {
  assert.equal(matchesIgnore("http://localhost:3000/a", ["http://localhost*"]), true);
  assert.equal(matchesIgnore("docs/a.md", ["a.md", "*.png"]), false);
  assert.equal(matchesIgnore("a?.md", ["a?*.md"]), true);
  assert.equal(matchesIgnore("abmd", ["ab.md", "AB*"]), false);
});

test("findBrokenLinks: reasons and order", () => {
  eq(findBrokenLinks({
    "b.md": "# Yes\n[s](#Yes) [m](mailto:x@y.z) [h](https://no.invalid)",
    "a.md": "[b](b.md#nope) [ok](b.md#yes)\n[c](c.md)\n[c](c.md)",
    "Z.md": "[e]()",
    "n.txt": "[c](c.md)",
  }), [
    { file: "Z.md", line: 1, href: "", reason: "invalid" },
    { file: "a.md", line: 1, href: "b.md#nope", reason: "missing-anchor" },
    { file: "a.md", line: 2, href: "c.md", reason: "missing-file" },
    { file: "a.md", line: 3, href: "c.md", reason: "missing-file" },
    { file: "b.md", line: 2, href: "#Yes", reason: "missing-anchor" },
  ]);
});

test("findBrokenLinks: directories, non-markdown targets, ignore", () => {
  eq(findBrokenLinks({
    "README.md": "[g](guide/#g) [r](api#r) [root](/) [i](p.png#zz) [x](tmp/x.md) [u](../u)",
    "guide/index.md": "# G", "guide/README.md": "", "api/README.md": "# R", "p.png": "",
  }, ["tmp/*"]), [{ file: "README.md", line: 1, href: "../u", reason: "invalid" }]);
});

test("judgeResponse", () => {
  for (const s of [200, 399, 401, 403]) eq(judgeResponse(s, 1, 0), { verdict: "ok" });
  eq(judgeResponse(404, 1, 3), { verdict: "broken" });
  eq(judgeResponse(null, 1, 3), { verdict: "retry", delayMs: 1000 });
  eq(judgeResponse(503, 3, 3), { verdict: "retry", delayMs: 4000 });
  eq(judgeResponse(500, 4, 3), { verdict: "broken" });
  eq(judgeResponse(429, 1, 3, 7), { verdict: "retry", delayMs: 7000 });
  eq(judgeResponse(502, 2, 3, 7), { verdict: "retry", delayMs: 2000 });
  eq(judgeResponse(503, 1, 3, 120), { verdict: "retry", delayMs: 30000 });
  eq(judgeResponse(null, 9, 10), { verdict: "retry", delayMs: 30000 });
});

test("formatReport", () => {
  assert.equal(formatReport([]), "No broken links found.");
  assert.equal(formatReport([{ file: "a.md", line: 1, href: "q#x", reason: "missing-anchor" }]),
    "a.md\n  1: q#x (missing anchor)\n\n1 broken link in 1 file");
  assert.equal(formatReport([
    { file: "b.md", line: 10, href: "y", reason: "missing-file" },
    { file: "b.md", line: 2, href: "z", reason: "missing-file" },
    { file: "b.md", line: 2, href: "x", reason: "missing-file" },
    { file: "a.md", line: 7, href: "", reason: "invalid" },
  ]), 'a.md\n  7: "" (invalid link)\n\nb.md\n  2: z (missing file)\n  2: x (missing file)\n  10: y (missing file)\n\n4 broken links in 2 files');
});
