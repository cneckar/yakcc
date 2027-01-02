import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrice, extractPrice, normalizeUrl, detectChange, recordObservation, nextRunAt, selectDueJobs } from "../src/index.ts";

const usd = (minor: number | null) => ({ minor, currency: "USD" });
const s = (lastRunAt: number | null, failures = 0, maxBackoffMs = 1000) => ({ lastRunAt, intervalMs: 100, failures, maxBackoffMs });
const j = (id: string, url: string, lastRunAt: number | null) => ({ id, url, ...s(lastRunAt) });

test("parsePrice: formats and markers", () => {
  assert.deepEqual(parsePrice("$1,299.99", "."), { minor: 129999, currency: "USD" });
  assert.deepEqual(parsePrice("\u00a01.299,5\u00a0€ ", ","), { minor: 129950, currency: "EUR" });
  assert.deepEqual(parsePrice("GBP 1234567", "."), { minor: 123456700, currency: "GBP" });
});

test("parsePrice: rejects malformed text", () => {
  for (const bad of ["", "-5", "12,34.00", "1.999", "5.", ".5", "$5 USD", "usd 5", "now 5", "1234,567"])
    assert.equal(parsePrice(bad, "."), null, bad);
});

test("extractPrice: priority and order", () => {
  assert.equal(extractPrice('<span itemprop="price" content="10.00"></span><META content="9.50" Property="product:price:amount">'), "9.50");
  assert.equal(extractPrice('<i data-price="1"></i><i itemprop="price" content="2"></i>'), "2");
  assert.equal(extractPrice('<i data-price=" "></i><i data-price="3"></i><i data-price="4"></i>'), "3");
});

test("extractPrice: comments, trimming, nothing found", () => {
  assert.equal(extractPrice("<!-- <b data-price='1'> --><div data-price=' 24,90 '>"), "24,90");
  assert.equal(extractPrice('<div itemprop="name" content="x">$5</div>'), null);
});

test("normalizeUrl", () => {
  assert.equal(normalizeUrl("HTTPS://Shop.Example.com:443/Item/42/?utm_source=x&size=L&color=red#top"), "https://shop.example.com/Item/42?color=red&size=L");
  assert.equal(normalizeUrl("http://u:p@example.com:8080//?gclid=1&fbclid=2&&"), "http://example.com:8080/");
  assert.equal(normalizeUrl("https://a.com/p?b=2&a=z&b=1&flag&UTM_x=1"), "https://a.com/p?UTM_x=1&a=z&b=2&b=1&flag");
  assert.throws(() => normalizeUrl("/relative"), TypeError);
  assert.throws(() => normalizeUrl("ftp://a.com/x"), TypeError);
});

test("detectChange: numeric", () => {
  assert.deepEqual(detectChange(usd(3000), usd(2000)), { kind: "decrease", delta: -1000, percent: -33.33 });
  assert.deepEqual(detectChange(usd(20000), usd(19999)), { kind: "decrease", delta: -1, percent: -0.01 });
  assert.deepEqual(detectChange(usd(1000000), usd(999999)), { kind: "decrease", delta: -1, percent: 0 });
  assert.deepEqual(detectChange(usd(0), usd(5)), { kind: "increase", delta: 5, percent: null });
});

test("detectChange: non-numeric", () => {
  const none = (kind: string) => ({ kind, delta: null, percent: null });
  assert.deepEqual(detectChange(null, usd(null)), none("first"));
  assert.deepEqual(detectChange(usd(null), { minor: null, currency: "EUR" }), none("unchanged"));
  assert.deepEqual(detectChange(usd(5), { minor: null, currency: "EUR" }), none("unavailable"));
  assert.deepEqual(detectChange(usd(null), usd(5)), none("available"));
  assert.deepEqual(detectChange(usd(5), { minor: 5, currency: "EUR" }), none("currency"));
});

test("recordObservation", () => {
  const h = [{ ...usd(999), firstSeenAt: 100, lastSeenAt: 100 }];
  const copy = structuredClone(h);
  assert.deepEqual(recordObservation(h, { at: 200, ...usd(999) }), [{ ...usd(999), firstSeenAt: 100, lastSeenAt: 200 }]);
  assert.deepEqual(recordObservation(h, { at: 100, ...usd(null) }), [...copy, { ...usd(null), firstSeenAt: 100, lastSeenAt: 100 }]);
  assert.deepEqual(h, copy);
  assert.deepEqual(recordObservation([], { at: 1, ...usd(2) }), [{ ...usd(2), firstSeenAt: 1, lastSeenAt: 1 }]);
  assert.throws(() => recordObservation(h, { at: 99, ...usd(999) }), RangeError);
});

test("nextRunAt", () => {
  assert.equal(nextRunAt(s(1000, 3, 10000), 5000), 1800);
  assert.equal(nextRunAt(s(1000, 10), 5000), 2000);
  assert.equal(nextRunAt(s(1000, 2, 50), 5000), 1100);
  assert.equal(nextRunAt(s(null, 4), 5000), 5000);
  assert.throws(() => nextRunAt(s(null, -1), 0), RangeError);
  assert.throws(() => nextRunAt({ ...s(1), intervalMs: 0 }, 0), RangeError);
});

test("selectDueJobs", () => {
  const jobs = [j("a", "https://x.com/1", 500), j("b", "https://X.com/2", null), j("c", "https://y.com/1", 300), j("d", "https://y.com/2", 950)];
  assert.deepEqual(selectDueJobs(jobs, 1000, 10, 1), ["b", "c"]);
  assert.deepEqual(selectDueJobs(jobs, 1000, 10, 5), ["b", "c", "a"]);
  assert.deepEqual(selectDueJobs(jobs, 1050, 2, 5), ["b", "c"]);
  const ties = [j("z", "https://x.com/", 900), j("m", "https://www.x.com/", 900), j("k", "https://x.com:81/", 900)];
  assert.deepEqual(selectDueJobs(ties, 1000, 10, 1), ["k", "m", "z"]);
  assert.throws(() => selectDueJobs([], 0, 0, 1), RangeError);
  assert.throws(() => selectDueJobs([], 0, 1, 1.5), RangeError);
});
