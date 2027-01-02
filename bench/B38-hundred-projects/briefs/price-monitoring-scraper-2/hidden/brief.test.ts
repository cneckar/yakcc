import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalizeUrl, isPathAllowed, scheduleNext, planBatch, recordPrice, summarizeWindow } from "../src/index.ts";

const config = { minIntervalMs: 1000, maxIntervalMs: 10000, retryBaseMs: 500, maxFailures: 4 };
const job = (id: string, url: string, dueAt = 0, priority = 0) => ({ id, url, dueAt, priority });
const allowed = (robots: string, agent: string, paths: string[]) => paths.map((p) => isPathAllowed(robots, agent, p));

test("canonicalizeUrl normalises and filters", () => {
  assert.equal(canonicalizeUrl("HTTPS://Shop.Example.com:443/p/42/?utm_source=x&size=L&color=red#reviews", []), "https://shop.example.com/p/42?color=red&size=L");
  assert.equal(canonicalizeUrl("http://u:pw@example.com:8080//?Ref=abc&q=a%20b", ["ref"]), "http://example.com:8080/?q=a+b");
  assert.equal(canonicalizeUrl("https://e.test/a/b/../c//?UTM_Id=1&SID=2", ["sid"]), "https://e.test/a/c");
});

test("canonicalizeUrl sorts stably by code unit", () => {
  assert.equal(canonicalizeUrl("https://e.test/?b=2&a=z&B=1&a=y&c", []), "https://e.test/?B=1&a=z&a=y&b=2&c=");
});

test("canonicalizeUrl rejects bad input", () => {
  assert.throws(() => canonicalizeUrl("/relative/path", []), TypeError);
  assert.throws(() => canonicalizeUrl("ftp://e.test/file", []), TypeError);
});

test("isPathAllowed precedence and patterns", () => {
  const r = "User-agent: *\nDisallow: /cart\nAllow: /cart/help\nDisallow: /*.pdf$";
  assert.deepEqual(allowed(r, "pricebot", ["/cart/items", "/cart/help", "/x/cart", "/Cart"]), [false, true, true, true]);
  assert.deepEqual(allowed(r, "pricebot", ["/docs/a.pdf?x=1", "/docs/a.pdf"]), [true, false]);
  assert.equal(isPathAllowed("User-agent: *\nDisallow: /a\nAllow: /a", "x", "/a"), true);
  const literal = "User-agent: *\nDisallow: /a$b\nDisallow: /q?x";
  assert.deepEqual(allowed(literal, "x", ["/a$bc", "/q?x=1", "/qx"]), [false, false, true]);
});

test("isPathAllowed group selection", () => {
  const r = [
    "Disallow: /early",
    "User-agent: *  # everyone",
    "Disallow: /all",
    "",
    "user-AGENT: PriceBot",
    "Crawl-delay: 5",
    "",
    "User-agent: other",
    "DISALLOW: /one # note",
    "User-agent: pricebot",
    "Disallow: /two",
  ].join("\r\n");
  assert.deepEqual(allowed(r, "pricebot", ["/one", "/two", "/all"]), [false, false, true]);
  assert.deepEqual(allowed(r, "someone", ["/all", "/early", "/one"]), [false, true, true]);
});

test("isPathAllowed empty rule closes a group", () => {
  const r = "User-agent: a\nDisallow:\nUser-agent: b\nDisallow: /";
  assert.deepEqual([isPathAllowed(r, "a", "/x"), isPathAllowed(r, "b", "/x")], [true, false]);
});

test("scheduleNext success results", () => {
  assert.deepEqual(scheduleNext({ intervalMs: 5001, failures: 2 }, "changed", 100, config), { intervalMs: 2500, failures: 0, nextRunAt: 2600 });
  assert.deepEqual(scheduleNext({ intervalMs: 3001, failures: 0 }, "unchanged", 100, config), { intervalMs: 4501, failures: 0, nextRunAt: 4601 });
  assert.deepEqual(scheduleNext({ intervalMs: 1500, failures: 0 }, "changed", 0, config), { intervalMs: 1000, failures: 0, nextRunAt: 1000 });
  assert.deepEqual(scheduleNext({ intervalMs: 9000, failures: 0 }, "unchanged", 0, config), { intervalMs: 10000, failures: 0, nextRunAt: 10000 });
});

test("scheduleNext errors", () => {
  assert.deepEqual(scheduleNext({ intervalMs: 4000, failures: 1 }, "error", 100, config), { intervalMs: 4000, failures: 2, nextRunAt: 1100 });
  assert.deepEqual(scheduleNext({ intervalMs: 4000, failures: 3 }, "error", 100, config), { intervalMs: 4000, failures: 4, nextRunAt: null });
  assert.equal(scheduleNext({ intervalMs: 400, failures: 0 }, "error", 100, config).nextRunAt, 600);
  assert.equal(scheduleNext({ intervalMs: 4000, failures: 5 }, "error", 0, { ...config, maxFailures: 20 }).nextRunAt, 10000);
  assert.throws(() => scheduleNext({ intervalMs: 1, failures: 0 }, "changed", 0, { ...config, minIntervalMs: 20000 }), RangeError);
});

test("planBatch ranks, limits and spaces hosts", () => {
  const jobs = [job("a", "https://x.test/1", 0, 1), job("b", "https://x.test/2", 0, 2), job("c", "https://y.test/1", 5, 0)];
  const last = { "x.test": 0 };
  const before = structuredClone({ jobs, last });
  assert.deepEqual(planBatch(jobs, {}, 10, { perHostDelayMs: 100, limit: 5 }), [{ id: "b", startAt: 10 }, { id: "c", startAt: 10 }, { id: "a", startAt: 110 }]);
  assert.deepEqual(planBatch(jobs, last, 10, { perHostDelayMs: 100, limit: 1 }), [{ id: "b", startAt: 100 }]);
  assert.deepEqual({ jobs, last }, before);
});

test("planBatch due filter, ties and ports", () => {
  const jobs = [job("late", "https://z.test/", 11, 9), job("b", "https://x.test/", 3), job("a", "https://x.test:8443/", 3), job("c", "https://w.test/", 1), job("B", "https://v.test/", 3)];
  assert.deepEqual(planBatch(jobs, { "w.test": -500 }, 10, { perHostDelayMs: 100, limit: 10 }).map((p) => [p.id, p.startAt]), [["c", 10], ["B", 10], ["a", 10], ["b", 10]]);
});

test("recordPrice", () => {
  const one = [{ price: 999, firstSeen: 5, lastSeen: 5 }];
  assert.deepEqual(recordPrice([], { price: 999, at: 5 }), { history: one, change: { kind: "first" } });
  assert.deepEqual(recordPrice(one, { price: 899, at: 9 }), { history: [...one, { price: 899, firstSeen: 9, lastSeen: 9 }], change: { kind: "drop", from: 999, to: 899 } });
  assert.deepEqual(recordPrice(one, { price: 1099, at: 9 }).change, { kind: "rise", from: 999, to: 1099 });
  assert.deepEqual(recordPrice(one, { price: 999, at: 9 }), { history: [{ price: 999, firstSeen: 5, lastSeen: 9 }], change: null });
  assert.deepEqual(recordPrice(one, { price: 1, at: 5 }), { history: one, change: null });
  const out = recordPrice(one, { price: null, at: 9 });
  assert.deepEqual(out.change, { kind: "sold-out", from: 999 });
  assert.equal(recordPrice(out.history, { price: null, at: 12 }).change, null);
  assert.deepEqual(recordPrice(out.history, { price: 500, at: 12 }).change, { kind: "restocked", to: 500 });
  assert.deepEqual(one, [{ price: 999, firstSeen: 5, lastSeen: 5 }]);
});

test("summarizeWindow", () => {
  const h = [{ price: 1000, firstSeen: 0, lastSeen: 50 }, { price: 700, firstSeen: 100, lastSeen: 200 }];
  assert.deepEqual(summarizeWindow(h, 0, 200), { min: 700, max: 1000, average: 850 });
  assert.deepEqual(summarizeWindow(h, 100, 500), { min: 700, max: 700, average: 700 });
  const gap = [{ price: 101, firstSeen: 0, lastSeen: 0 }, { price: null, firstSeen: 10, lastSeen: 10 }, { price: 102, firstSeen: 30, lastSeen: 40 }];
  assert.deepEqual(summarizeWindow(gap, 0, 40), { min: 101, max: 102, average: 102 });
  assert.equal(summarizeWindow(gap, 10, 30), null);
  assert.throws(() => summarizeWindow(h, 5, 5), RangeError);
});
