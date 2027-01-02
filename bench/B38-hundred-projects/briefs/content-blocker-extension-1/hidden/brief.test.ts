import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseFilterList, matchesPattern, matchesRequest, decideRequest,
  getCosmeticSelectors, normalizeSite, toggleSite, isSiteAllowed,
} from "../src/index.ts";

const rule = (line: string) => parseFilterList(line).network[0];
const req = (url: string, pageHost = "news.com", type: any = "script") => ({ url, pageHost, type });
const match = (pattern: string, ...urls: string[]) => urls.map((u) => matchesPattern(pattern, u));

test("parse network rules and options", () => {
  const raw = "@@A$b$script,script,~image,third-party,~third-party,domain=A.com|~b.a.com,domain=c.com";
  assert.deepEqual(parseFilterList(`  ${raw}  `).network, [{
    raw, pattern: "A$b", exception: true, types: ["script"], excludedTypes: ["image"], thirdParty: false,
    include: ["a.com", "c.com"], exclude: ["b.a.com"],
  }]);
});

test("parse cosmetic, comments and invalid lines", () => {
  const r = parseFilterList("[Adblock]\r\n! c\r\n\r\n  X.com , ~Y.x.com## .ad  \r\n$script\r\na$popup\r\na$script,\r\na$domain=~\r\nx.com##\r\na.com,##.b\r\n~##.c\r\n#@#.d\r\n@@\r\na$Script");
  assert.deepEqual(r.network, []);
  assert.deepEqual(r.cosmetic, [
    { selector: ".ad", exception: false, include: ["x.com"], exclude: ["y.x.com"] },
    { selector: ".d", exception: true, include: [], exclude: [] },
  ]);
  assert.deepEqual(r.invalid, [5, 6, 7, 8, 9, 10, 11, 13, 14]);
});

test("patterns: hostname anchor", () => {
  assert.deepEqual(match("||example.com^", "https://sub.example.com/a", "https://example.com"), [true, true]);
  assert.deepEqual(match("||example.com^", "https://badexample.com/", "https://example.com.evil.net/"), [false, false]);
  assert.deepEqual(match("||example.com", "https://a.net/?u=example.com"), [false]);
});

test("patterns: start and end anchors, wildcard", () => {
  assert.deepEqual(match("|https://a.com", "https://a.com/x", "http://z.net/https://a.com"), [true, false]);
  assert.deepEqual(match(".js|", "https://a.com/x.js", "https://a.com/x.json"), [true, false]);
  assert.deepEqual(match("/AD*.png", "https://a.com/ad.PNG", "https://a.com/ad/1/2.png"), [true, true]);
});

test("patterns: separator and literals", () => {
  assert.deepEqual(match("ad^", "https://a.com/ad?x", "https://a.com/ad"), [true, true]);
  assert.deepEqual(
    match("/ad^", ...["s", "1", "_", "-", ".", "%"].map((c) => `https://a.com/ad${c}`)),
    [false, false, false, false, false, false],
  );
  assert.deepEqual(match("a.c?x=(1)|2+[3]", "https://a.com/a.c?x=(1)|2+[3]"), [true]);
});

test("request types and domains", () => {
  const r = rule("/x$script,image,~image,domain=news.com|~m.news.com");
  assert.equal(matchesRequest(r, req("https://a.com/x", "WWW.News.com")), true);
  assert.equal(matchesRequest(r, req("https://a.com/x", "news.com", "image")), false);
  assert.equal(matchesRequest(r, req("https://a.com/x", "news.com", "font")), false);
  assert.equal(matchesRequest(r, req("https://a.com/x", "a.m.news.com")), false);
});

test("third party", () => {
  const third = rule("/x$third-party"), first = rule("/x$~third-party");
  assert.equal(matchesRequest(first, req("https://cdn.news.com/x", "www.news.com")), true);
  assert.equal(matchesRequest(third, req("https://ads.net/x")), true);
  assert.equal(matchesRequest(third, req("http://10.0.1.2/x", "11.0.1.2")), true);
  assert.equal(matchesRequest(first, req("http://localhost:3000/x", "localhost")), true);
});

test("decide", () => {
  const rules = parseFilterList("@@||ads.net/ok^\n||ads.net^\n/a.js\n@@/ok/\n@@||good.net^").network;
  assert.deepEqual(decideRequest(rules, req("https://ads.net/a.js"), []), { action: "block", rule: "||ads.net^" });
  assert.deepEqual(decideRequest(rules, req("https://ads.net/ok/a.js"), []), { action: "allow", rule: "@@||ads.net/ok^" });
  assert.deepEqual(decideRequest(rules, req("https://good.net/b"), []), { action: "allow", rule: null });
  assert.deepEqual(decideRequest(rules, req("https://ads.net/a.js", "m.news.com"), ["news.com"]), { action: "allow", rule: null });
});

test("cosmetic selectors", () => {
  const rules = parseFilterList("x.com#@#.ad\n##.b\n##.ad\nx.com##.promo\n##.b\n~x.com##.n").cosmetic;
  assert.deepEqual(getCosmeticSelectors(rules, "www.X.com"), [".b", ".promo"]);
  assert.deepEqual(getCosmeticSelectors(rules, "other.org"), [".b", ".ad", ".n"]);
});

test("normalizeSite", () => {
  assert.equal(normalizeSite(" HTTPS://www.Example.com.:8080/path?q=1 "), "example.com");
  assert.equal(normalizeSite("www.www.a.com#x"), "www.a.com");
  assert.equal(normalizeSite("localhost"), "localhost");
  for (const bad of ["", "not a site", "a..com", "user@a.com", "a_b.com"]) assert.throws(() => normalizeSite(bad), Error);
});

test("toggle and allowed", () => {
  const sites = ["c.com", "a.com", "c.com"];
  assert.deepEqual(toggleSite(sites, "www.B.com"), ["a.com", "b.com", "c.com"]);
  assert.deepEqual(toggleSite(sites, "c.com"), ["a.com"]);
  assert.deepEqual(sites, ["c.com", "a.com", "c.com"]);
  assert.deepEqual(toggleSite(["a.com"], "x.a.com"), ["a.com", "x.a.com"]);
  assert.throws(() => toggleSite([], "??"), Error);
  assert.equal(isSiteAllowed(["example.com"], "News.Example.com."), true);
  assert.equal(isSiteAllowed(["example.com"], "badexample.com"), false);
  assert.equal(isSiteAllowed(["a.example.com"], "example.com"), false);
});
