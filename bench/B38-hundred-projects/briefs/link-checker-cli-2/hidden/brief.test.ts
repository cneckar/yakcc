import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isIgnored,
  isAllowedByRobots,
  traceRedirects,
  retryDelay,
  planCrawl,
  compareReports,
  suggestPath,
} from "../src/index.ts";

test("ignore patterns", () => {
  assert.equal(isIgnored("https://a.com/docs/x", ["https://a.com/*"]), false);
  assert.equal(isIgnored("https://a.com/docs/x", ["  https://a.com/**  "]), true);
  assert.equal(isIgnored("https://a.com/keep", ["https://a.com/*", "!https://a.com/keep"]), false);
  assert.equal(isIgnored("https://a.com/keep", ["!https://a.com/keep", "https://a.com/*"]), true);
  assert.equal(isIgnored("https://aXcom/p", ["https://a.com/p", "", "# https://aXcom/p"]), false);
  assert.equal(isIgnored("https://a.com/p?q", ["https://a.com/p?q"]), true);
  assert.equal(isIgnored("https://a.com/P", ["https://a.com/p"]), false);
});

test("robots", () => {
  const txt =
    "Disallow: /\nUser-agent: *\n# c\nDisallow: /private # why\nSitemap: x\nAllow: /private/ok\r\nDisallow: /*.pdf$\nDisallow: /tie\nAllow: /tie";
  const check = (paths: string[]) => paths.map((p) => isAllowedByRobots(txt, "bot", p));
  assert.deepEqual(check(["/private/ok/1", "/private-x", "/open"]), [true, false, true]);
  assert.deepEqual(check(["/a/b.pdf", "/a/b.pdf?x"]), [false, true]);
  assert.equal(isAllowedByRobots(txt, "bot", "/tie"), true);
  const multi =
    "User-agent: Bot\nUSER-AGENT: other\nDisallow: /a\n\nUser-agent: *\nDisallow: /b\nUser-agent: bot\nDisallow: /c";
  assert.deepEqual(["/a", "/b", "/c"].map((p) => isAllowedByRobots(multi, "bot", p)), [false, true, false]);
  assert.equal(isAllowedByRobots("User-agent: bot\nDisallow:\nUser-agent: *\nDisallow: /", "bot", "/x"), true);
});

test("redirects", () => {
  const u = (p: string) => "https://a.com/" + p;
  const r = {
    [u("x")]: { status: 301, location: "/y#frag" },
    [u("y")]: { status: 308, location: "z" },
    [u("z")]: { status: 204 },
    [u("back")]: { status: 307, location: "x2" },
    [u("x2")]: { status: 303, location: "back" },
    [u("noloc")]: { status: 302 },
    [u("gone")]: { status: 302, location: "missing" },
  };
  assert.deepEqual(traceRedirects(u("x"), r, 2), {
    outcome: "ok", finalUrl: u("z"), status: 204, chain: [u("x"), u("y"), u("z")],
  });
  assert.deepEqual(traceRedirects(u("x"), r, 1), {
    outcome: "too-many", finalUrl: u("y"), status: 308, chain: [u("x"), u("y")],
  });
  assert.deepEqual(traceRedirects(u("back"), r, 1), {
    outcome: "loop", finalUrl: u("back"), status: 303, chain: [u("back"), u("x2")],
  });
  assert.deepEqual(traceRedirects(u("noloc"), r, 5), {
    outcome: "broken", finalUrl: u("noloc"), status: 302, chain: [u("noloc")],
  });
  assert.deepEqual(traceRedirects(u("gone"), r, 5), {
    outcome: "broken", finalUrl: u("missing"), status: null, chain: [u("gone"), u("missing")],
  });
});

test("retry", () => {
  const go = (attempt: number, status: number | null, retryAfter?: string, now = 0) =>
    retryDelay({ attempt, status, retryAfter, now });
  assert.equal(go(2, 503), 1000);
  assert.equal(go(1, null), 500);
  assert.equal(go(3, 503), null);
  assert.equal(go(1, 404), null);
  assert.equal(go(1, 429, " 7 "), 7000);
  assert.equal(go(1, 429, "31"), null);
  const now = Date.UTC(1994, 10, 6, 8, 49, 30);
  const date = "Sun, 06 Nov 1994 08:49:37 GMT";
  assert.deepEqual([go(1, 503, date, now), go(1, 503, date, now + 60000)], [7000, 0]);
  assert.equal(go(1, 503, "-5"), 500);
  assert.equal(retryDelay({ attempt: 5, status: 500, now: 0 }, { maxAttempts: 10, maxMs: 3000 }), 3000);
});

test("crawl", () => {
  const p = (path: string, depth: number) => ({ url: "https://a.com/" + path, depth, internal: true });
  const links = {
    "https://a.com/": ["d/b#x", "mailto:me@a.com", "http://[", "https://z.org/", "d/b"],
    "https://a.com/d/b": ["c", "/"],
    "https://a.com/d/c": ["e"],
    "https://z.org/": ["https://a.com/never"],
  };
  const ext = { url: "https://z.org/", depth: 1, internal: false };
  assert.deepEqual(planCrawl("https://a.com/#top", links, { maxDepth: 2, maxPages: 10 }), {
    visit: [p("", 0), p("d/b", 1), ext, p("d/c", 2)],
    skipped: [],
  });
  assert.deepEqual(
    planCrawl("https://a.com/", { "https://a.com/": ["b", "c", "c#1", "d"] }, { maxDepth: 3, maxPages: 2 }),
    { visit: [p("", 0), p("b", 1)], skipped: ["https://a.com/c", "https://a.com/d"] },
  );
});

test("compare", () => {
  const l = (source: string, target: string, status: number | null = 404) => ({ source, target, status });
  assert.deepEqual(
    compareReports(
      [l("b", "2"), l("b", "1"), l("a", "x"), l("B", "y")],
      [l("a", "x", 500), l("a", "x", 410), l("c", "1", null), l("a", "z")],
    ),
    {
      added: [l("a", "z"), l("c", "1", null)],
      fixed: [l("B", "y"), l("b", "1"), l("b", "2")],
      remaining: [l("a", "x", 500)],
    },
  );
});

test("suggest", () => {
  assert.equal(suggestPath("docs/instal.md", ["docs/usage.md", "docs/install.md"]), "docs/install.md");
  assert.equal(suggestPath("a.md", ["A.md", "a.md"]), "a.md");
  assert.equal(suggestPath("a.md", ["a.mD", "A.md", "b.md"]), "A.md");
  assert.equal(suggestPath("docs/api.md", ["docs/apo.md", "reference/v2/api.md"]), "reference/v2/api.md");
  assert.equal(suggestPath("d/api.md", ["zzzzz/api.md", "e/api.md"]), "e/api.md");
  assert.equal(suggestPath("abcd", ["abXY"]), "abXY");
  assert.deepEqual([suggestPath("abcd", ["aXYZ"]), suggestPath("abcd", [])], [null, null]);
  assert.equal(suggestPath("abcd", ["aXYZ"], 3), "aXYZ");
  assert.equal(suggestPath("abcd", ["abce", "abcc", "ab"]), "abcc");
});
