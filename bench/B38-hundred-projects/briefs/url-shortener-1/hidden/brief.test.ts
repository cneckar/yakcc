import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeUrl, encodeCode, decodeCode, validateAlias, resolveLink,
  classifyUserAgent, summarizeClicks, checkRateLimit,
} from "../src/index.ts";

const norm = (s: string) => normalizeUrl(s, "sho.rt");
const code = (s: string) => {
  try { return norm(s); } catch (e) { return (e as Error).message; }
};

test("normalizeUrl accepts and serialises", () => {
  assert.deepEqual(
    ["  Example.COM  ", "HTTP://Example.com:80/A/b?x=1#Top", "example.com:8080/?next=http://a.b", "https://notsho.rt/"].map(norm),
    ["https://example.com/", "http://example.com/A/b?x=1#Top", "https://example.com:8080/?next=http://a.b", "https://notsho.rt/"],
  );
});

test("normalizeUrl error codes", () => {
  assert.throws(() => norm("   "), { message: "empty" });
  assert.deepEqual(["http://", "exa mple.com"].map(code), ["invalid", "invalid"]);
  assert.equal(code("ftp://example.com"), "unsupported_scheme");
  assert.deepEqual(["https://u@example.com", "https://u:p@example.com"].map(code), ["credentials", "credentials"]);
  assert.deepEqual(["localhost:3000", "http://intranet./x"].map(code), ["invalid_host", "invalid_host"]);
  assert.deepEqual(["sho.rt/a", "https://WWW.Sho.rt/abc"].map(code), ["self_reference", "self_reference"]);
});

test("normalizeUrl length limit", () => {
  const base = "https://example.com/";
  const ok = base + "a".repeat(2048 - base.length);
  assert.equal(norm(ok), ok);
  assert.equal(code(ok + "a"), "too_long");
});

test("encodeCode", () => {
  assert.deepEqual([0, 10, 36, 61, 62, 125].map((n) => encodeCode(n)), ["0", "A", "a", "z", "10", "21"]);
  assert.deepEqual([encodeCode(61, 4), encodeCode(3844, 2)], ["000z", "100"]);
  for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => encodeCode(bad), RangeError);
});

test("decodeCode", () => {
  assert.deepEqual(["21", "00A", "a", "A"].map((c) => decodeCode(c)), [125, 10, 36, 10]);
  assert.equal(decodeCode(encodeCode(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  for (const bad of ["", "a-b", " 1", "zzzzzzzzzz"]) assert.throws(() => decodeCode(bad), RangeError);
});

test("validateAlias", () => {
  const r = (a: string, existing: string[] = []) => {
    const v = validateAlias(a, existing);
    return v.ok ? "ok:" + v.alias : v.reason;
  };
  assert.deepEqual(validateAlias(" My-Link ", []), { ok: true, alias: "My-Link" });
  assert.deepEqual(validateAlias("Promo", ["promo"]), { ok: false, reason: "taken" });
  assert.deepEqual(
    ["  ab  ", "abc", "a".repeat(32), "a".repeat(33), "a b", "café", "_a.b", "_abc", "abc-"].map((a) => r(a)),
    ["too_short", "ok:abc", "ok:" + "a".repeat(32), "too_long", "bad_characters", "bad_characters", "bad_characters", "bad_edge", "bad_edge"],
  );
  assert.deepEqual(["api", "Admin", "login", "logout", "STATS", "health", "static"].map((a) => r(a, [a])),
    Array(7).fill("reserved"));
});

const link = { url: "https://example.com/", expiresAt: null, maxClicks: null, clicks: 0, disabled: false, permanent: false };

test("resolveLink", () => {
  const to = (status: number) => ({ status, location: link.url });
  assert.deepEqual(resolveLink(link, 1000), to(302));
  assert.deepEqual(resolveLink({ ...link, permanent: true }, 1000), to(301));
  assert.deepEqual(
    [
      resolveLink({ ...link, permanent: true, expiresAt: 2000 }, 1999),
      resolveLink({ ...link, permanent: true, maxClicks: 3, clicks: 2 }, 1000),
    ],
    [to(302), to(302)],
  );
  assert.deepEqual(
    [resolveLink(undefined, 1000), resolveLink({ ...link, disabled: true, expiresAt: 1 }, 1000)],
    [{ status: 404 }, { status: 404 }],
  );
  assert.deepEqual(
    [resolveLink({ ...link, expiresAt: 1000 }, 1000), resolveLink({ ...link, maxClicks: 3, clicks: 3 }, 1000)],
    [{ status: 410 }, { status: 410 }],
  );
});

test("classifyUserAgent", () => {
  const all = (list: (string | undefined)[]) => list.map((ua) => classifyUserAgent(ua));
  assert.deepEqual(all([undefined, "", "   ", "SomethingElse/1.0"]), Array(4).fill("unknown"));
  assert.deepEqual(all(["Googlebot/2.1 (iPad)", "MyCrawler", "Baiduspider", "curl/8.0", "Wget/1.2"]), Array(5).fill("bot"));
  assert.deepEqual(all(["(iPad; CPU OS) Mobile/15E", "Tablet; Windows", "(Linux; Android 13; SM-X700)"]), Array(3).fill("tablet"));
  assert.deepEqual(all(["(iPhone; like Mac OS X)", "(Linux; Android 13) Mobile Safari", "Opera Mobi"]), Array(3).fill("mobile"));
  assert.deepEqual(all(["(Windows NT 10.0)", "(Macintosh; Intel)", "(X11; Linux x86_64)", "(X11; CrOS x86_64)"]), Array(4).fill("desktop"));
});

const click = (timestamp: number, visitorId: string, referrer: string | null) => ({ timestamp, visitorId, referrer });

test("summarizeClicks totals and days", () => {
  assert.deepEqual(summarizeClicks([]), { total: 0, uniqueVisitors: 0, byDay: [], topReferrers: [] });
  assert.deepEqual(
    summarizeClicks([
      click(Date.UTC(2026, 2, 1, 0, 0), "a", "https://www.Google.com/search"),
      click(Date.UTC(2026, 1, 27, 23, 59, 59, 999), "a", null),
    ]),
    {
      total: 2,
      uniqueVisitors: 1,
      byDay: [{ date: "2026-02-27", count: 1 }, { date: "2026-02-28", count: 0 }, { date: "2026-03-01", count: 1 }],
      topReferrers: [{ referrer: "direct", count: 1 }, { referrer: "google.com", count: 1 }],
    },
  );
});

test("summarizeClicks referrers", () => {
  const refs = [
    null, "", "google.com", "ftp://files.example.com/", "android-app://com.example",
    "http://b.com/1", "https://www.b.com/2", "https://B.com:444/3",
    "https://z.com", "https://z.com", "https://a.com", "https://a.com",
    "https://www.www.c.com", "https://m.d.com",
  ];
  const clicks = refs.map((r, i) => click(1000 + i, "v" + (i % 3), r));
  const ranked = [
    { referrer: "direct", count: 5 }, { referrer: "b.com", count: 3 },
    { referrer: "a.com", count: 2 }, { referrer: "z.com", count: 2 },
    { referrer: "m.d.com", count: 1 }, { referrer: "www.c.com", count: 1 },
  ];
  assert.deepEqual(summarizeClicks(clicks).topReferrers, ranked.slice(0, 5));
  assert.deepEqual(summarizeClicks(clicks, 2).topReferrers, ranked.slice(0, 2));
  assert.deepEqual(summarizeClicks(clicks, 0).topReferrers, []);
  assert.equal(summarizeClicks(clicks).uniqueVisitors, 3);
});

test("checkRateLimit", () => {
  assert.deepEqual(checkRateLimit([], 5000, 2, 1000), { allowed: true, remaining: 1, retryAfterMs: 0, history: [5000] });
  const input = [4800, 4500, 3000];
  assert.deepEqual(checkRateLimit(input, 5000, 2, 1000), { allowed: false, remaining: 0, retryAfterMs: 500, history: [4500, 4800] });
  assert.deepEqual(input, [4800, 4500, 3000]);
  assert.deepEqual(checkRateLimit([4000, 4001], 5000, 2, 1000), { allowed: true, remaining: 0, retryAfterMs: 0, history: [4001, 5000] });
  assert.deepEqual(checkRateLimit([4900, 4100, 4500], 5000, 2, 1000), { allowed: false, remaining: 0, retryAfterMs: 500, history: [4100, 4500, 4900] });
});
