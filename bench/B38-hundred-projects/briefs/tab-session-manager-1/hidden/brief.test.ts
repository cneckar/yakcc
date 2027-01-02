import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeUrl, findDuplicates, groupByDomain, searchTabs, selectTabsToSuspend,
  serializeSession, parseSession, planRestore,
} from "../src/index.ts";

const tab = (id: number, o: object = {}) => ({
  id, windowId: 1, index: 0, url: "https://example.com/", title: "", pinned: false,
  active: false, audible: false, suspended: false, lastAccessed: 0, ...o,
});
const ids = (tabs: { id: number }[]) => tabs.map((t) => t.id);

test("normalizeUrl canonicalises web URLs", () => {
  assert.equal(normalizeUrl("HTTPS://WWW.Example.com:443/Docs/?utm_source=x&b=2&a=1#top"), "https://example.com/Docs?a=1&b=2");
  assert.equal(normalizeUrl("http://u:p@example.com:8080///?FBCLID=abc&&GClid=1&UTM_x=2"), "http://example.com:8080");
});
test("normalizeUrl keeps equal names in order, encoding intact", () => {
  assert.equal(normalizeUrl("https://a.com/?q=2&b=%20x&q=1&flag"), "https://a.com?b=%20x&flag&q=2&q=1");
});
test("normalizeUrl leaves non-web text alone", () => {
  assert.notEqual(normalizeUrl("http://a.com"), normalizeUrl("https://a.com"));
  assert.equal(normalizeUrl("  chrome://settings/  "), "chrome://settings/");
  assert.equal(normalizeUrl(" not a url "), "not a url");
});

test("findDuplicates keeper priority and order", () => {
  assert.deepEqual(findDuplicates([
    tab(1, { url: "https://a.com/x", lastAccessed: 5 }),
    tab(2, { url: "https://b.com", active: true }),
    tab(3, { url: "https://www.a.com/x/", lastAccessed: 9, windowId: 2 }),
    tab(4, { url: "https://b.com/", lastAccessed: 99 }),
  ]), [
    { url: "https://a.com/x", keepId: 3, closeIds: [1] },
    { url: "https://b.com", keepId: 2, closeIds: [4] },
  ]);
  assert.deepEqual(findDuplicates([tab(5), tab(2), tab(8)]), [{ url: "https://example.com", keepId: 2, closeIds: [5, 8] }]);
});
test("findDuplicates never closes pinned tabs", () => {
  assert.deepEqual(findDuplicates([tab(1, { pinned: true }), tab(2, { pinned: true })]), []);
  assert.deepEqual(findDuplicates([tab(1, { active: true }), tab(2, { pinned: true })]),
    [{ url: "https://example.com", keepId: 2, closeIds: [1] }]);
});

test("groupByDomain groups and orders", () => {
  assert.deepEqual(groupByDomain([
    tab(1, { url: "about:blank" }), tab(2, { url: "junk", index: 1 }), tab(9, { url: "file:///x", index: 2 }),
    tab(3, { url: "https://c.com" }), tab(4, { url: "https://www.a.com", windowId: 2, index: 0 }),
    tab(5, { url: "http://a.com/q", index: 7 }), tab(6, { url: "https://docs.a.com" }),
  ]), [
    { domain: "a.com", tabIds: [5, 4] },
    { domain: "c.com", tabIds: [3] },
    { domain: "docs.a.com", tabIds: [6] },
    { domain: "other", tabIds: [1, 2, 9] },
  ]);
  assert.deepEqual(groupByDomain([]), []);
});

const t = [
  tab(1, { title: "Concatenate", url: "https://x.com" }),
  tab(2, { title: "Cat pictures", url: "https://y.com" }),
  tab(3, { title: "Dogs", url: "https://cat.com" }),
];
test("searchTabs scores and excludes", () => {
  assert.deepEqual(ids(searchTabs(t, "CAT")), [2, 1, 3]);
  assert.deepEqual(ids(searchTabs(t, "cat -pictures", 1)), [1]);
  assert.deepEqual(ids(searchTabs(t, "cat dogs - ")), [3]);
  assert.deepEqual(ids(searchTabs(t, "-x.com")), [2, 3]);
});
test("searchTabs word starts, sums and ties", () => {
  const u = [
    tab(1, { title: "bobcat (cat)", lastAccessed: 1 }),
    tab(2, { title: "cat", lastAccessed: 2 }),
    tab(3, { title: "cat", lastAccessed: 2 }),
    tab(4, { title: "bobcat dog", lastAccessed: 9 }),
  ];
  assert.deepEqual(ids(searchTabs(u, "cat")), [2, 3, 1, 4]);
  assert.deepEqual(ids(searchTabs(u, "cat dog")), [4]);
  assert.deepEqual(ids(searchTabs(u, "   ")), [4, 2, 3, 1]);
});
test("searchTabs adds term scores", () => {
  const v = [tab(1, { title: "cat", url: "https://dog.com", lastAccessed: 9 }), tab(2, { title: "cat dog" })];
  assert.deepEqual(ids(searchTabs(v, "cat dog")), [2, 1]);
});
test("searchTabs limit", () => {
  assert.deepEqual(searchTabs(t, "", 0), []);
  assert.throws(() => searchTabs(t, "", -1), RangeError);
  assert.throws(() => searchTabs(t, "", 1.5), RangeError);
});

test("selectTabsToSuspend eligibility and order", () => {
  assert.deepEqual(selectTabsToSuspend([
    tab(1, { lastAccessed: 400 }), tab(2, { lastAccessed: 100 }), tab(3, { lastAccessed: 401 }),
    tab(4, { active: true }), tab(5, { pinned: true }), tab(6, { audible: true }),
    tab(7, { suspended: true }), tab(8, { url: "about:blank" }), tab(0, { lastAccessed: 400 }),
  ], { now: 1000, idleMs: 600 }), [2, 0, 1]);
});
test("selectTabsToSuspend whitelist and errors", () => {
  assert.deepEqual(selectTabsToSuspend(
    [tab(1, { url: "https://mail.site.com" }), tab(2, { url: "https://notsite.com" }), tab(3, { url: "https://site.com" })],
    { now: 1000, idleMs: 0, whitelist: ["  Site.com ", ""] }), [2]);
  assert.throws(() => selectTabsToSuspend([], { now: 0, idleMs: -1 }), RangeError);
  assert.throws(() => selectTabsToSuspend([], { now: 0, idleMs: NaN }), RangeError);
});

test("serializeSession", () => {
  const out = serializeSession(" Work ", [
    tab(1, { windowId: 7, title: "C", index: 1 }), tab(2, { windowId: 3, title: "A", pinned: true }),
    tab(3, { windowId: 7, title: "B", index: 0 }),
  ], 50);
  const u = "https://example.com/";
  assert.deepEqual(JSON.parse(out), { version: 1, name: "Work", savedAt: 50, windows: [
    { tabs: [{ url: u, title: "A", pinned: true }] },
    { tabs: [{ url: u, title: "B", pinned: false }, { url: u, title: "C", pinned: false }] },
  ] });
  assert.deepEqual(JSON.parse(serializeSession("Empty", [], 0)), { version: 1, name: "Empty", savedAt: 0, windows: [] });
  assert.throws(() => serializeSession("  ", [], 0), Error);
});

test("parseSession applies defaults and drops extras", () => {
  assert.deepEqual(
    parseSession('{"version":1,"name":" R ","savedAt":5,"extra":true,"windows":[{"tabs":[{"url":"https://a.com","x":1}]},{"tabs":[]}]}'),
    { version: 1, name: "R", savedAt: 5, windows: [{ tabs: [{ url: "https://a.com", title: "https://a.com", pinned: false }] }, { tabs: [] }] });
});
test("parseSession rejects invalid input", () => {
  const base = { version: 1, name: "R", savedAt: 5, windows: [] };
  const withTab = (x: unknown) => ({ ...base, windows: [{ tabs: [x] }] });
  assert.throws(() => parseSession("{nope"), Error);
  assert.throws(() => parseSession("null"), Error);
  for (const bad of [
    { ...base, version: "1" }, { ...base, version: 2 }, { ...base, name: " " }, { ...base, savedAt: "5" },
    { ...base, windows: {} }, { ...base, windows: [{}] }, withTab(null), withTab({ url: "" }),
    withTab({ url: "u", title: 3 }), withTab({ url: "u", pinned: "yes" }),
  ]) assert.throws(() => parseSession(JSON.stringify(bad)), Error, JSON.stringify(bad));
});

const s = { version: 1 as const, name: "S", savedAt: 0, windows: [{ tabs: [
  { url: "https://a.com", title: "A", pinned: false }, { url: "https://b.com", title: "B", pinned: true },
] }] };
const a = { url: "https://a.com", title: "A", pinned: false };
const b = { url: "https://b.com", title: "B", pinned: true };
test("planRestore orders, activates and does not mutate", () => {
  const before = structuredClone(s);
  assert.deepEqual(planRestore(s, ["https://b.com"]), { skipped: 0, windows: [{ tabs: [
    { ...b, active: true, suspended: false }, { ...a, active: false, suspended: true },
  ] }] });
  assert.deepEqual(s, before);
});
test("planRestore skipOpen and empty windows", () => {
  assert.deepEqual(planRestore(s, ["https://www.b.com/"], { skipOpen: true }),
    { skipped: 1, windows: [{ tabs: [{ ...a, active: true, suspended: false }] }] });
  assert.deepEqual(planRestore(s, ["https://a.com", "https://b.com"], { skipOpen: true }), { skipped: 2, windows: [] });
});
test("planRestore repeats and non-web tabs", () => {
  const n = { url: "about:blank", title: "n", pinned: false };
  assert.deepEqual(planRestore({ ...s, windows: [{ tabs: [a, n, a] }, { tabs: [] }] }, [], { skipOpen: true }),
    { skipped: 0, windows: [{ tabs: [
      { ...a, active: true, suspended: false }, { ...n, active: false, suspended: false }, { ...a, active: false, suspended: true },
    ] }] });
});
