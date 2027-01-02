import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesPattern as m, isDarkModeEnabled, toggleSite, resolveTheme, buildFilter, isScheduleActive, composeUserCss } from "../src/index.ts";

const base = { invert: true, brightness: 100, contrast: 100, grayscale: 0, sepia: 0 };
const neutral = { ...base, invert: false };

test("host matching", () => {
  assert.equal(m("Example.com", "https://EXAMPLE.com:8080/?q#f"), true);
  assert.equal(m("example.com", "https://www.example.com/"), false);
  assert.equal(m("*.example.com", "http://a.b.example.com/"), true);
  assert.equal(m("*.example.com", "https://example.com/"), false);
});

test("path matching", () => {
  assert.equal(m("a.com/docs/", "https://a.com/docs"), true);
  assert.equal(m("a.com/docs", "https://a.com/docs/a?x=1"), true);
  assert.equal(m("a.com/docs", "https://a.com/docsx"), false);
  assert.equal(m("a.com/docs", "https://a.com/Docs"), false);
});

test("invalid patterns and non-web URLs", () => {
  const bad = ["", "https://a.com", "a.com:80", "a.*.com", "a.com/x*", "a.com/x?y", "a b.com", "*.", "a..com"];
  assert.deepEqual(bad.filter((p) => {
    try { m(p, "about:blank"); return true; } catch { return false; }
  }), []);
  assert.deepEqual(["nonsense", "ftp://a.com/", "https://a.com./"].map((u) => m("a.com", u)), [false, false, false]);
});

test("enablement", () => {
  const c = { enabled: true, mode: "all-except" as const, sites: ["a.com"] };
  assert.equal(isDarkModeEnabled(c, "https://a.com/x"), false);
  assert.equal(isDarkModeEnabled(c, "https://b.com/"), true);
  assert.equal(isDarkModeEnabled(c, "file:///tmp/x"), false);
  assert.equal(isDarkModeEnabled({ ...c, mode: "only" }, "https://a.com/x"), true);
  assert.equal(isDarkModeEnabled({ ...c, mode: "only" }, "https://b.com/"), false);
  assert.equal(isDarkModeEnabled({ ...c, enabled: false }, "https://b.com/"), false);
});

test("toggle", () => {
  const c = { enabled: false, mode: "only" as const, sites: ["a.com", "b.com", "a.com/page"] };
  assert.deepEqual(toggleSite(c, "https://a.com/page"), { ...c, sites: ["b.com"] });
  assert.deepEqual(toggleSite(c, "https://C.com/p"), { ...c, sites: ["a.com", "b.com", "a.com/page", "c.com"] });
  assert.deepEqual(toggleSite(c, "about:blank"), c);
  assert.deepEqual(c.sites, ["a.com", "b.com", "a.com/page"]);
});

test("theme resolution", () => {
  const r = (ps: [string, number][], url: string) =>
    resolveTheme(base, ps.map(([pattern, sepia]) => ({ pattern, theme: { sepia } })), url).sepia;
  assert.equal(r([["a.b.com", 1], ["*.b.com", 2]], "https://a.b.com/"), 1);
  assert.equal(r([["*.b.c.com", 1], ["*.c.com", 2]], "https://a.b.c.com/"), 1);
  assert.equal(r([["a.com/x/y", 1], ["a.com/x", 2]], "https://a.com/x/y"), 1);
  assert.equal(r([["a.com", 1], ["a.com/", 2]], "https://a.com/"), 2);
  assert.deepEqual(
    resolveTheme(base, [{ pattern: "a.com/x", theme: { sepia: 30 } }, { pattern: "a.com", theme: { sepia: 10, contrast: 90 } }], "https://a.com/x/y"),
    { ...base, contrast: 90, sepia: 30 });
  assert.deepEqual(resolveTheme(base, [{ pattern: "a.com", theme: { sepia: 5 } }], "about:blank"), base);
});

test("filter", () => {
  assert.equal(buildFilter({ invert: true, brightness: 90, contrast: 110, grayscale: 20, sepia: 10 }),
    "invert(100%) hue-rotate(180deg) brightness(90%) contrast(110%) grayscale(20%) sepia(10%)");
  assert.equal(buildFilter({ ...neutral, brightness: 250, contrast: 99.5, grayscale: -5 }), "brightness(200%)");
  assert.equal(buildFilter({ ...neutral, contrast: -1, sepia: 150 }), "contrast(0%) sepia(100%)");
  assert.equal(buildFilter(neutral), "none");
  assert.throws(() => buildFilter({ ...neutral, sepia: NaN }), RangeError);
});

test("schedule", () => {
  const night = { start: "20:00", end: "07:00" };
  assert.equal(isScheduleActive(night, 60), true);
  assert.equal(isScheduleActive(night, 420), false);
  assert.equal(isScheduleActive({ start: "09:00", end: "09:00" }, 540), false);
  assert.throws(() => isScheduleActive({ start: "9:00", end: "17:00" }, 0), Error);
  assert.throws(() => isScheduleActive({ start: "09:00", end: "24:00" }, 0), Error);
  assert.throws(() => isScheduleActive(night, 1440), RangeError);
  assert.throws(() => isScheduleActive(night, 1.5), RangeError);
});

test("user css", () => {
  const s = (id: string, patterns: string[], css: string, priority?: number, enabled = true) =>
    ({ id, patterns, css, enabled, priority });
  const list = [
    s("hi", [], " p{} \n", 5), s("one", ["x.com", "x.com/"], "a{}"), s("off", [], "q{}", 0, false),
    s("blank", [], "  \n"), s("other", ["y.com"], "y{}"), s("two", [], "b{}", 0), s("low", [], "l{}", -1),
  ];
  assert.equal(composeUserCss(list, "https://x.com"), "/* low */\nl{}\n\n/* one */\na{}\n\n/* two */\nb{}\n\n/* hi */\np{}");
  assert.equal(composeUserCss(list, "about:blank"), "");
});
