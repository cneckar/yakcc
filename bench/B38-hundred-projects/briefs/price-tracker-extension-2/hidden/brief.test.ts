import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalizeProductUrl as canon, extractOffer, unitPrice, compactHistory, nextCheckTime, mergeWatchlists } from "../src/index.ts";

const H = 3_600_000;
const D = 86_400_000;

test("url: canonical form", () => {
  assert.equal(canon("http://WWW.Shop.com/Item/42/?utm_source=x&size=M&color=red#reviews"), "https://shop.com/Item/42?color=red&size=M");
  assert.equal(canon("https://u:p@shop.com:8080/a//?&b=2&UTM_x=1&a=%20z&b=1&Z&REF=q&refx=1"), "https://shop.com:8080/a?Z&a=%20z&b=2&b=1&refx=1");
});

test("url: errors", () => {
  assert.throws(() => canon("/relative/path"), TypeError);
  assert.throws(() => canon("ftp://shop.com/a"), TypeError);
});

const product = (offers: unknown) => ({ "@type": "Product", offers });

test("offer: graph", () => {
  assert.deepEqual(extractOffer({ "@graph": [{ "@type": "WebPage" }, product([
    { price: 5, priceCurrency: "EUR", availability: "https://schema.org/OutOfStock" },
    { price: 7.5, priceCurrency: "EUR", availability: "https://schema.org/InStock" },
  ])] }), { priceCents: 750, currency: "EUR", available: true });
});

test("offer: skipping, aggregate, currency, unavailable", () => {
  assert.deepEqual(extractOffer([
    product({ price: "1,299.00", priceCurrency: "USD" }),
    { "@type": ["Thing", "Product"], offers: { "@type": "AggregateOffer", lowPrice: " 8.5 ", price: 1, priceCurrency: "GBP" } },
  ]), { priceCents: 850, currency: "GBP", available: true });
  assert.deepEqual(extractOffer(product([
    { price: 9, priceCurrency: "USD", availability: "SoldOut" },
    { price: 1, priceCurrency: "EUR" },
    { price: 8, priceCurrency: "usd", availability: "http://schema.org/Discontinued" },
  ])), { priceCents: 800, currency: "USD", available: false });
});

test("offer: nothing usable", () => {
  assert.equal(extractOffer(product([{ price: 0, priceCurrency: "USD" }, { price: "$5", priceCurrency: "USD" }, { price: 5, priceCurrency: "$" }])), null);
  assert.equal(extractOffer({ mainEntity: product({ price: 1, priceCurrency: "USD" }) }), null);
});

test("unit price", () => {
  assert.deepEqual(unitPrice("AA Batteries, pack of 12", 999), { unit: "count", quantity: 12, centsPer: 83.25 });
  assert.deepEqual(unitPrice("Rice 1.5 KG", 600), { unit: "g", quantity: 1500, centsPer: 40 });
  assert.deepEqual(unitPrice("Cola 0.33 L, 4-pack", 396), { unit: "ml", quantity: 1320, centsPer: 30 });
  assert.deepEqual(unitPrice("Soap 2\u00d7100g 5 pack", 300), { unit: "g", quantity: 200, centsPer: 150 });
  assert.deepEqual(unitPrice("Wipes 40ct", 200), { unit: "count", quantity: 40, centsPer: 5 });
});

test("unit price: none and errors", () => {
  assert.equal(unitPrice("Model X200g 3 packs 5 lamps", 100), null);
  assert.equal(unitPrice("Empty 0 g", 100), null);
  assert.throws(() => unitPrice("1 kg", 0), RangeError);
  assert.throws(() => unitPrice("1 kg", 1.5), RangeError);
});

const p = (at: number, priceCents: number) => ({ at, priceCents });

test("history: daily tier and duplicates", () => {
  const now = 100 * D;
  assert.deepEqual(
    compactHistory([p(80 * D, 500), p(80 * D + 1, 300), p(80 * D + 2, 400), p(80 * D + 3, 900), p(99 * D, 600)], now),
    [p(80 * D, 500), p(80 * D + 1, 300), p(80 * D + 3, 900), p(99 * D, 600)],
  );
  const input = [p(99 * D + 5, 200), p(99 * D, 100), p(99 * D + 5, 250)];
  assert.deepEqual(compactHistory(input, now), [p(99 * D, 100), p(99 * D + 5, 250)]);
  assert.deepEqual(input, [p(99 * D + 5, 200), p(99 * D, 100), p(99 * D + 5, 250)]);
});

test("history: weekly tier and ties", () => {
  assert.deepEqual(
    compactHistory([p(1 * D, 50), p(70 * D, 800), p(71 * D, 700), p(72 * D, 700), p(73 * D, 900), p(199 * D, 600)], 200 * D),
    [p(1 * D, 50), p(71 * D, 700), p(199 * D, 600)],
  );
});

test("history: tier boundaries", () => {
  // exactly 7 days old is thinned; anything younger is not
  const t = 193 * D;
  assert.deepEqual(
    compactHistory([p(1, 10), p(t + 1, 500), p(t + 5, 500), p(t + 10, 500), p(t + 11, 500), p(t + 12, 500)], 200 * D + 10),
    [p(1, 10), p(t + 1, 500), p(t + 11, 500), p(t + 12, 500)],
  );
  // exactly 90 days old belongs to the weekly tier
  assert.deepEqual(
    compactHistory([p(1, 10), p(109 * D, 500), p(110 * D, 900), p(199 * D, 600)], 200 * D),
    [p(1, 10), p(109 * D, 500), p(199 * D, 600)],
  );
});

const item = (lastCheckedAt: number | null, lastChangedAt: number | null, consecutiveFailures = 0) => ({ lastCheckedAt, lastChangedAt, consecutiveFailures });

test("next check", () => {
  const c = 1000 * H;
  assert.equal(nextCheckTime(item(null, null), 5), 5);
  assert.equal(nextCheckTime(item(c, c - H), c), c + H);
  assert.equal(nextCheckTime(item(c, c - 24 * H), c), c + 6 * H);
  assert.equal(nextCheckTime(item(c, c - 7 * D), c), c + 24 * H);
  assert.equal(nextCheckTime(item(c, null), c), c + 24 * H);
  assert.equal(nextCheckTime(item(c, c, 1), c), c + H / 4);
  assert.equal(nextCheckTime(item(c, null, 3), c), c + H);
  assert.equal(nextCheckTime(item(c, null, 20), c), c + 24 * H);
  assert.equal(nextCheckTime(item(c, null), c + 50 * H), c + 50 * H);
  assert.throws(() => nextCheckTime(item(c, null, -1), c), RangeError);
});

const e = (id: string, addedAt: number, updatedAt: number, deleted = false, title = "t", targetCents: number | null = null) =>
  ({ id, title, targetCents, addedAt, updatedAt, deleted });

test("merge: winners and order", () => {
  assert.deepEqual(mergeWatchlists([e("a", 10, 20)], [e("a", 15, 30, false, "t", 500)], 100), [e("a", 10, 30, false, "t", 500)]);
  assert.deepEqual(mergeWatchlists([e("b", 5, 9)], [e("b", 5, 9, true), e("c", 1, 2)], 100), [e("c", 1, 2), e("b", 5, 9, true)]);
  assert.deepEqual(
    mergeWatchlists([e("b", 1, 5, false, "local"), e("B", 1, 5)], [e("b", 1, 5, false, "remote")], 100),
    [e("B", 1, 5), e("b", 1, 5, false, "local")],
  );
  assert.deepEqual(mergeWatchlists([e("a", 3, 5, false, "first"), e("a", 2, 5, false, "second")], [], 100), [e("a", 2, 5, false, "first")]);
});

test("merge: tombstone expiry", () => {
  const now = 100 * D;
  assert.deepEqual(mergeWatchlists([e("a", 1, 70 * D, true)], [], now), [e("a", 1, 70 * D, true)]);
  assert.deepEqual(mergeWatchlists([e("a", 1, 70 * D - 1, true)], [e("a", 1, 5)], now), []);
});
