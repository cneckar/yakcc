import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseColor, transformColor, contrastRatio, rewriteDeclarations,
  matchesPattern, resolveSettings, buildStylesheet, isScheduleActive,
} from "../src/index.ts";

const d = { enabled: true, brightness: 100, contrast: 100 };

test("parseColor", () => {
  assert.deepEqual(parseColor(" #0F8 "), { r: 0, g: 255, b: 136, a: 1 });
  assert.deepEqual(parseColor("#ff000000"), { r: 255, g: 0, b: 0, a: 0 });
  assert.deepEqual(parseColor("RGBA(10, 20, 30, .5)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseColor("Green"), { r: 0, g: 128, b: 0, a: 1 });
  assert.equal(parseColor("rgb(256, 0, 0)"), null);
  assert.equal(parseColor("rgb(1, 2, 3, 0.5)"), null);
});

test("transformColor", () => {
  assert.equal(transformColor("white", "background"), "#141414");
  assert.equal(transformColor("black", "background"), "#000000");
  assert.equal(transformColor("black", "text"), "#e0e0e0");
  assert.equal(transformColor("#000080", "text"), "#7f7fff");
  assert.equal(transformColor("white", "text"), "#ffffff");
  assert.equal(transformColor("white", "border"), "#000000");
  assert.equal(transformColor("rgba(255, 204, 204, 0.5)", "background"), "rgba(51, 0, 0, 0.5)");
  assert.equal(transformColor("nope", "text"), null);
});

test("contrastRatio", () => {
  assert.equal(contrastRatio("black", "white"), 21);
  assert.equal(contrastRatio("#777", "#fff"), 4.48);
  assert.throws(() => contrastRatio("black", "nope"), Error);
});

test("rewriteDeclarations", () => {
  assert.equal(rewriteDeclarations("Color: black; margin: 0;"), "color: #e0e0e0; margin: 0");
  assert.equal(
    rewriteDeclarations("background:#FFF!IMPORTANT; border: 1px solid red"),
    "background: #141414 !important; border: 1px solid red");
  assert.equal(
    rewriteDeclarations("junk; : red; color: ; outline-color: white; background-color: var(--x)"),
    "outline-color: #000000; background-color: var(--x)");
  assert.equal(rewriteDeclarations(""), "");
});

test("matchesPattern", () => {
  assert.equal(matchesPattern("*.Example.com", "https://a.b.example.com/x"), true);
  assert.equal(matchesPattern("*.example.com/", "http://example.com:8080/a"), true);
  assert.equal(matchesPattern("example.com", "https://www.example.com/"), false);
  assert.equal(matchesPattern("example.com/docs/", "https://example.com/docs?q=1#h"), true);
  assert.equal(matchesPattern("example.com/docs", "https://example.com/docsa"), false);
  assert.equal(matchesPattern("example.com/docs", "https://example.com/Docs"), false);
  assert.equal(matchesPattern("*", "file:///tmp/a"), false);
  assert.equal(matchesPattern("*", "not a url"), false);
});

test("resolveSettings specificity and clamping", () => {
  assert.deepEqual(resolveSettings("https://news.example.com/", d, [
    { pattern: "news.example.com", settings: { enabled: false } },
    { pattern: "*.example.com", settings: { enabled: true, contrast: 120 } },
  ]), { enabled: false, brightness: 100, contrast: 120 });
  assert.deepEqual(resolveSettings("https://a.b.com/x/y", d, [
    { pattern: "*.b.com/x", settings: { brightness: 70 } },
    { pattern: "*.b.com", settings: { brightness: 60, contrast: 60 } },
    { pattern: "*.a.b.com", settings: { contrast: 70 } },
    { pattern: "*", settings: { contrast: 80, enabled: false } },
  ]), { enabled: false, brightness: 70, contrast: 70 });
  assert.equal(resolveSettings("https://a.org/", d, [
    { pattern: "a.org", settings: { brightness: 80 } },
    { pattern: "a.org", settings: { brightness: 90 } },
  ]).brightness, 90);
  assert.deepEqual(resolveSettings("https://a.org/", { ...d, contrast: 10 }, [
    { pattern: "*", settings: { brightness: 400 } },
  ]), { enabled: true, brightness: 150, contrast: 50 });
});

test("buildStylesheet", () => {
  const s = (id: string, css: string, patterns = ["a.org"], enabled = true) => ({ id, css, patterns, enabled });
  assert.equal(buildStylesheet("https://a.org/", [
    s("z", " p{} "), s("off", "a{}", ["*"], false), s("blank", "  "),
    s("other", "a{}", ["b.org"]), s("b", "i{}", ["b.org", "*", "a.org"]),
  ]), "/* z */\np{}\n\n/* b */\ni{}");
  assert.equal(buildStylesheet("https://a.org/", []), "");
});

test("isScheduleActive", () => {
  assert.equal(isScheduleActive("23:30", "20:00", "07:00"), true);
  assert.equal(isScheduleActive("07:00", "20:00", "07:00"), false);
  assert.equal(isScheduleActive("09:00", "09:00", "17:00"), true);
  assert.equal(isScheduleActive("03:00", "12:00", "12:00"), true);
  assert.throws(() => isScheduleActive("24:00", "09:00", "17:00"), RangeError);
});
