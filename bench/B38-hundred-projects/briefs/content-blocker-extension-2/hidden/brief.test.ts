import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSite, isSiteAllowed, setSiteAllowed, parseCosmeticRule, selectorsForHost,
  buildStylesheet, parseListMetadata, isListDue, formatBadge,
} from "../src/index.ts";

const rules = (...lines: string[]) => lines.map((l) => parseCosmeticRule(l)!);

test("normalizeSite cleans addresses", () => {
  assert.deepEqual(
    ["  HTTPS://me@WWW.Example.com:8080/a?b#c ", "example.com.?q=1", "www.com", "www.www.example.com", "localhost:3000"]
      .map((v) => normalizeSite(v)),
    ["example.com", "example.com", "www.com", "www.example.com", "localhost"],
  );
});

test("normalizeSite rejects bad input", () => {
  assert.equal(normalizeSite("ftp://example.com"), null);
  assert.deepEqual(["", "a..com", "-a.com", "a_b.com", "a.com:x"].map((s) => normalizeSite(s)), [null, null, null, null, null]);
});

test("isSiteAllowed covers subdomains only", () => {
  assert.equal(isSiteAllowed(["example.com"], "https://shop.example.com/cart"), true);
  assert.equal(isSiteAllowed(["shop.example.com"], "example.com"), false);
  assert.equal(isSiteAllowed(["example.com"], "badexample.com"), false);
  assert.equal(isSiteAllowed(["example.com"], "ftp://example.com"), false);
});

test("setSiteAllowed adds", () => {
  const list = ["z.org", "a.example.com"];
  assert.deepEqual(setSiteAllowed(list, "www.example.com", true), ["example.com", "z.org"]);
  assert.deepEqual(list, ["z.org", "a.example.com"]);
  assert.deepEqual(setSiteAllowed(["z.org", "example.com", "z.org"], "a.example.com", true), ["example.com", "z.org"]);
});

test("setSiteAllowed removes and validates", () => {
  assert.deepEqual(
    setSiteAllowed(["z.org", "example.com", "b.a.example.com", "c.example.com", "badexample.com"], "a.example.com", false),
    ["badexample.com", "c.example.com", "z.org"],
  );
  assert.throws(() => setSiteAllowed([], "not a site", true), Error);
});

test("parseCosmeticRule parses hide and exception rules", () => {
  assert.deepEqual(parseCosmeticRule(" Example.com, ~Shop.example.com,example.com## .ad > p "), {
    selector: ".ad > p", include: ["example.com"], exclude: ["shop.example.com"], exception: false,
  });
  assert.deepEqual(parseCosmeticRule("###banner"), { selector: "#banner", include: [], exclude: [], exception: false });
  assert.deepEqual(parseCosmeticRule("a.com#@##x"), { selector: "#x", include: ["a.com"], exclude: [], exception: true });
  assert.equal(parseCosmeticRule("##a##b")?.selector, "a##b");
});

test("parseCosmeticRule rejects other lines", () => {
  assert.deepEqual(["", "! note ##.ad", "||ads.com^", "a.com##  "].map((s) => parseCosmeticRule(s)), [null, null, null, null]);
  assert.deepEqual(["a.com,##.x", "~##.x", "a.com/p##.x"].map((s) => parseCosmeticRule(s)), [null, null, null]);
});

test("selectorsForHost applies domains and exceptions", () => {
  const r = rules("##.ad", "example.com##.promo", "shop.example.com#@#.ad");
  assert.deepEqual(selectorsForHost(r, "example.com"), [".ad", ".promo"]);
  assert.deepEqual(selectorsForHost(r, "shop.example.com"), [".promo"]);
  assert.deepEqual(selectorsForHost(r, "badexample.com"), [".ad"]);
});

test("selectorsForHost exclusions, order and duplicates", () => {
  const r = rules("#@#.x", "~a.com##.y", "##.z", "##.x", "##.y", "##.z", "~a.com#@#.z");
  assert.deepEqual(selectorsForHost(r, "www.a.com"), [".z", ".y"]);
  assert.deepEqual(selectorsForHost(r, "b.com"), [".y"]);
  assert.deepEqual(selectorsForHost(rules("www.a.com##.w", "a.com,~www.a.com##.v"), "www.a.com"), [".w"]);
});

test("buildStylesheet", () => {
  assert.equal(
    buildStylesheet([".a", ".b", ".c"], 2),
    ".a,\n.b { display: none !important; }\n.c { display: none !important; }",
  );
  assert.equal(buildStylesheet([], 5), "");
  assert.throws(() => buildStylesheet([], 0), RangeError);
  assert.throws(() => buildStylesheet([".a"], 1.5), RangeError);
});

test("parseListMetadata reads the header", () => {
  assert.deepEqual(
    parseListMetadata("[Adblock Plus 2.0]\r\n\r\n! TITLE:  My: List \r\n! Title: Other\r\n! Expires: 4 days (update frequency)\r\n##.ad\r\n! Version: 9"),
    { title: "My: List", version: null, expiresHours: 96 },
  );
  assert.deepEqual(parseListMetadata("! Title:\n! Version: 12\n! Expires: soon\n! Expires: 12H"), {
    title: null, version: "12", expiresHours: 12,
  });
});

test("parseListMetadata expiry limits and default", () => {
  const hours = (v: string) => parseListMetadata(`! Expires: ${v}`).expiresHours;
  assert.deepEqual(["30d", "1 hour", "2 day"].map(hours), [336, 1, 48]);
  assert.deepEqual(["0 days", "5", "2 weeks", "1.5 days", "3days,"].map(hours), [120, 120, 120, 120, 120]);
});

test("isListDue", () => {
  assert.deepEqual(
    [isListDue(null, 24, 0), isListDue(0, 1, 3600000), isListDue(0, 1, 3599999), isListDue(10, 1, 9)],
    [true, true, false, true],
  );
});

test("formatBadge", () => {
  assert.deepEqual([0, 1, 999, 1000, 1999, 9999].map((n) => formatBadge(n)), ["", "1", "999", "1k", "1.9k", "9.9k"]);
  assert.deepEqual([10000, 25700, 999999].map((n) => formatBadge(n)), ["10k", "25k", "999k"]);
  assert.deepEqual([1000000, 2590000, 10900000].map((n) => formatBadge(n)), ["1m", "2.5m", "10m"]);
  assert.throws(() => formatBadge(-1), RangeError);
  assert.throws(() => formatBadge(2.5), RangeError);
});
