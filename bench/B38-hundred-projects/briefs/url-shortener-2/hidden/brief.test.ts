import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAlias, isBlockedHost, mergeQuery, classifyUserAgent, referrerSource, countUniqueClicks, checkRateLimit } from "../src/index.ts";

test("checkAlias", () => {
  assert.equal(checkAlias("My-Link", []), "ok");
  assert.equal(checkAlias("ab", []), "length");
  assert.equal(checkAlias("a".repeat(31), []), "length");
  assert.equal(checkAlias(" abc", []), "chars");
  assert.equal(checkAlias("a-_b", []), "separator");
  assert.equal(checkAlias("abc_", []), "separator");
  assert.equal(checkAlias("Admin", ["admin"]), "reserved");
  assert.equal(checkAlias("my_link", ["MyLink"]), "taken");
});

test("isBlockedHost", () => {
  assert.equal(isBlockedHost("a.b.Evil.com.", ["evil.com"]), true);
  assert.equal(isBlockedHost("notevil.com", ["evil.com"]), false);
  assert.equal(isBlockedHost("example.org", ["*.example.org"]), false);
  assert.equal(isBlockedHost("a.b.example.org", ["*.Example.org."]), true);
});

test("mergeQuery", () => {
  assert.equal(mergeQuery("https://x.io/p?a=1#top", "?a=2&b=3"), "https://x.io/p?a=1&b=3#top");
  assert.equal(mergeQuery("https://x.io/p?", ""), "https://x.io/p");
  assert.equal(mergeQuery("https://x.io", "&t=1&&t=2&A"), "https://x.io?t=1&t=2&A");
  assert.equal(mergeQuery("https://x.io/?flag&A=%20", "flag=1&a=2"), "https://x.io/?flag&A=%20&a=2");
  assert.equal(mergeQuery("https://x.io/#a?b", "c=1"), "https://x.io/?c=1#a?b");
});

test("classifyUserAgent", () => {
  assert.equal(classifyUserAgent("   "), "bot");
  assert.equal(classifyUserAgent("Slack-LinkPreview (iPad)"), "bot");
  assert.equal(classifyUserAgent("Mozilla/5.0 (Linux; Android 13; SM-X700)"), "tablet");
  assert.equal(classifyUserAgent("Mozilla/5.0 (iPad) Mobile/15E148"), "tablet");
  assert.equal(classifyUserAgent("Mozilla/5.0 (Linux; Android 13) Mobile Safari"), "mobile");
  assert.equal(classifyUserAgent("Mozilla/5.0 (Windows NT 10.0)"), "desktop");
});

test("referrerSource", () => {
  assert.equal(referrerSource(""), "direct");
  assert.equal(referrerSource("android-app://com.example"), "direct");
  assert.equal(referrerSource("https:///path"), "direct");
  assert.equal(referrerSource("https://www.Google.co.uk/search?q=a"), "google");
  assert.equal(referrerSource("http://user@blog.example.com:8080/x"), "blog.example.com");
  assert.equal(referrerSource("HTTPS://t.co?x=1"), "twitter");
  assert.equal(referrerSource("https://l.facebook.com#a"), "facebook");
});

test("countUniqueClicks", () => {
  const clicks = [{ visitor: "a", at: 100 }, { visitor: "a", at: 0 }, { visitor: "a", at: 60 }];
  assert.equal(countUniqueClicks(clicks, 100), 2);
  assert.deepEqual(clicks.map((c) => c.at), [100, 0, 60]);
  assert.equal(countUniqueClicks([{ visitor: "a", at: 5 }, { visitor: "b", at: 5 }], 100), 2);
  assert.equal(countUniqueClicks([], 100), 0);
});

test("checkRateLimit", () => {
  assert.deepEqual(checkRateLimit([0, 500], 1000, 3, 2000), { allowed: true, remaining: 0, retryAfterMs: 0 });
  assert.deepEqual(checkRateLimit([900, 100], 1000, 2, 1000), { allowed: false, remaining: 0, retryAfterMs: 100 });
  assert.deepEqual(checkRateLimit([0], 1000, 1, 1000), { allowed: true, remaining: 0, retryAfterMs: 0 });
  assert.deepEqual(checkRateLimit([300, 100, 200], 500, 2, 1000), { allowed: false, remaining: 0, retryAfterMs: 700 });
});
