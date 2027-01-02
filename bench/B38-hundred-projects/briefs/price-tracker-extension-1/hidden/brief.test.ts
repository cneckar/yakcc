import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrice, selectPrice, productKey, addObservation, historyStats, checkAlerts, formatPrice } from "../src/index.ts";

const D = 86_400_000;
const h = (...pairs: [number, number][]) => pairs.map(([time, amount]) => ({ time, amount, currency: "USD" as const }));
const amounts = (...a: number[]) => h(...a.map((x, i) => [i + 1, x] as [number, number]));
const usd = (amount: number) => ({ amount, currency: "USD" as const });

test("parsePrice reads formats", () => {
  assert.deepEqual(parsePrice("$1,299.99"), usd(129999));
  assert.deepEqual(parsePrice("Price: 1.299,5 €"), { amount: 129950, currency: "EUR" });
  assert.deepEqual(parsePrice("1\u00a0299", "JPY"), { amount: 1299, currency: "JPY" });
  assert.deepEqual(parsePrice("GBP 1299.00 £", "USD"), { amount: 129900, currency: "GBP" });
  assert.deepEqual(parsePrice("Now - only: $5"), usd(500));
});

test("parsePrice rejects", () => {
  const bad = ["Was $20, now $15", "12.00", "$12 EUR", "EURO 5", "1,29,999 USD", "1.299.99 USD", "¥12.50", "-$5.00", "\u2212 5 €", "free USD"];
  assert.deepEqual(bad.map((t) => parsePrice(t)), bad.map(() => null));
});

test("selectPrice", () => {
  assert.deepEqual(selectPrice([{ source: "selector", text: "$9.00" }, { source: "meta", text: "$8.00" }]), { ...usd(800), source: "meta" });
  assert.deepEqual(
    selectPrice([{ source: "selector", text: "5" }, { source: "selector", text: "7" }, { source: "selector", text: "7.00" }], "GBP"),
    { amount: 700, currency: "GBP", source: "selector" },
  );
  assert.deepEqual(
    selectPrice([{ source: "jsonld", text: "$0" }, { source: "microdata", text: "$3" }, { source: "microdata", text: "$4" }]),
    { ...usd(300), source: "microdata" },
  );
  assert.equal(selectPrice([{ source: "meta", text: "free" }]), null);
});

test("productKey", () => {
  assert.equal(productKey("https://WWW.Shop.com/Item/42/?utm_source=x&b=2&a=1#reviews"), "shop.com/Item/42?a=1&b=2");
  assert.equal(productKey("http://shop.com:8080?ref=home"), "shop.com:8080/");
  assert.equal(productKey("https://u:p@shop.com:443/p?x=2&&GCLID=1&x=1&Z=%20"), "shop.com/p?Z=%20&x=2&x=1");
  assert.throws(() => productKey("/item/1"), TypeError);
  assert.throws(() => productKey("ftp://shop.com/a"), TypeError);
});

test("addObservation", () => {
  const base = h([1, 500], [2, 500]);
  assert.deepEqual(addObservation(base, h([3, 500])[0]), h([1, 500], [3, 500]));
  assert.deepEqual(base, h([1, 500], [2, 500]));
  assert.deepEqual(addObservation(h([1, 500], [5, 400]), h([3, 450])[0]), h([1, 500], [3, 450], [5, 400]));
  assert.deepEqual(addObservation(h([1, 500], [2, 400]), h([2, 300])[0]), h([1, 500], [2, 300]));
  assert.throws(() => addObservation([], h([1, -1])[0]), RangeError);
  assert.throws(() => addObservation([], h([1, 1.5])[0]), RangeError);
  assert.throws(() => addObservation(base, { time: 3, amount: 1, currency: "EUR" }), Error);
});

test("historyStats", () => {
  const s = h([0, 1000], [D, 800], [2 * D, 901]);
  assert.deepEqual(historyStats(s, 2 * D, 30), { current: 901, lowest: 800, highest: 1000, average: 900, changePercent: -9.9 });
  assert.deepEqual(historyStats(s, 2 * D, 1), { current: 901, lowest: 800, highest: 901, average: 851, changePercent: 12.6 });
  assert.equal(historyStats(s, 100 * D, 1), null);
  assert.equal(historyStats(h([1, 0], [2, 50]), 2, 1)?.changePercent, 0);
  assert.equal(historyStats(h([1, 2000], [2, 1999]), 2, 1)?.changePercent, -0.1);
  assert.throws(() => historyStats(s, 0, 0), RangeError);
});

test("checkAlerts", () => {
  assert.deepEqual(checkAlerts(amounts(1000, 900), { targetPrice: 900, dropPercent: 10, lowestEver: true }), ["target", "drop", "lowest"]);
  assert.deepEqual(checkAlerts(amounts(800, 1000, 900), { dropPercent: 15, lowestEver: true }), []);
  assert.deepEqual(checkAlerts(amounts(700), { targetPrice: 800, dropPercent: 1, lowestEver: true }), ["target"]);
  assert.deepEqual(checkAlerts(amounts(800, 700), { targetPrice: 800 }), []);
  assert.deepEqual(checkAlerts(amounts(700, 900, 700), { lowestEver: true }), []);
  assert.deepEqual(checkAlerts([], { targetPrice: 1 }), []);
});

test("formatPrice", () => {
  assert.equal(formatPrice({ amount: 129999, currency: "USD" }), "$1,299.99");
  assert.equal(formatPrice({ amount: -5, currency: "EUR" }), "-€0.05");
  assert.equal(formatPrice({ amount: 1500000, currency: "JPY" }), "¥1,500,000");
  assert.equal(formatPrice({ amount: 500, currency: "GBP" }), "£5.00");
  assert.throws(() => formatPrice({ amount: 1.5, currency: "USD" }), RangeError);
});
