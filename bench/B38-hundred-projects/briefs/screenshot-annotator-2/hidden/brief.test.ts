import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFilename, normalizeShortcut, fitExportSize, labelTextColor, wrapLabel, numberSteps, pruneLibrary } from "../src/index.ts";

const info = { title: "T", url: "https://www.example.com:8080/a", timestamp: Date.UTC(2026, 2, 5, 14, 7, 9), sequence: 7 };

test("filename placeholders and cleaning", () => {
  assert.equal(buildFilename("{host}_{date}_{time}_{seq}_{foo}", info, "png", []), "example.com_2026-03-05_14-07-09_007_{foo}.png");
  assert.equal(buildFilename("{host} {title}{title}", { ...info, url: "nope", title: "{seq}" }, "pdf", []), "page {seq}{seq}.pdf");
  assert.equal(buildFilename(" ..{title}.. ", { ...info, title: "a\t\n b//:c\u0001d" }, "png", []), "a b-c-d.png");
  assert.equal(buildFilename(" . ", info, "jpeg", []), "screenshot.jpg");
  assert.equal(buildFilename("a".repeat(79) + " bcd", info, "png", []), "a".repeat(79) + ".png");
});

test("filename collisions", () => {
  assert.equal(buildFilename("Shot", info, "png", ["shot.PNG", "Shot (2).png"]), "Shot (3).png");
  assert.equal(buildFilename("a".repeat(85), info, "png", ["a".repeat(80) + ".png"]), "a".repeat(80) + " (2).png");
});

test("shortcuts normalise", () => {
  assert.equal(normalizeShortcut("shift + mod + s", "mac"), "Shift+Meta+S");
  assert.equal(normalizeShortcut("Command+SHIFT+option+control+del", "other"), "Ctrl+Alt+Shift+Meta+Delete");
  assert.equal(normalizeShortcut("shift+f12", "mac"), "Shift+F12");
});

test("shortcut errors", () => {
  for (const bad of ["ctrl++a", "ctrl+foo", "ctrl+f13", "ctrl+control+a", "mod+ctrl+a", "ctrl+shift", "ctrl+a+b", "a+ctrl", "shift+a"]) {
    assert.throws(() => normalizeShortcut(bad, "other"), Error, bad);
  }
});

test("export size", () => {
  assert.deepEqual(fitExportSize({ width: 4000, height: 2000 }, { maxSide: 1000 }), { width: 1000, height: 500, scale: 0.25 });
  assert.deepEqual(fitExportSize({ width: 300, height: 200 }, { maxSide: 1000, maxArea: 15000 }), { width: 150, height: 100, scale: 0.5 });
  assert.deepEqual(fitExportSize({ width: 30, height: 20 }, {}), { width: 30, height: 20, scale: 1 });
  const r = fitExportSize({ width: 1000, height: 1 }, { maxSide: 100 });
  assert.deepEqual([r.width, r.height], [100, 1]);
  assert.throws(() => fitExportSize({ width: 0, height: 5 }, {}), RangeError);
  assert.throws(() => fitExportSize({ width: 5, height: 5 }, { maxArea: 1.5 }), RangeError);
});

test("label colour", () => {
  assert.equal(labelTextColor("#ff0"), "#000000");
  assert.equal(labelTextColor("#767676"), "#000000");
  assert.equal(labelTextColor("#747474"), "#ffffff");
  assert.equal(labelTextColor("#00000000"), "#000000");
  assert.throws(() => labelTextColor("red"), TypeError);
  assert.throws(() => labelTextColor("#ffff"), TypeError);
});

test("wrapping", () => {
  assert.deepEqual(wrapLabel("  the \t quick brown fox ", 10), ["the quick", "brown fox"]);
  assert.deepEqual(wrapLabel("a\r\n\nb", 5), ["a", "", "b"]);
  assert.deepEqual(wrapLabel("", 5), [""]);
  assert.deepEqual(wrapLabel("x abcdefg h", 3), ["x", "abc", "def", "g h"]);
  assert.deepEqual(wrapLabel("😀😀😀", 3), ["😀😀😀"]);
});

test("wrapping truncation and errors", () => {
  assert.deepEqual(wrapLabel("ab\ncd", 5, 1), ["ab…"]);
  assert.deepEqual(wrapLabel("a b cd", 3, 1), ["a…"]);
  assert.throws(() => wrapLabel("a", 0), RangeError);
  assert.throws(() => wrapLabel("a", 3, 0), RangeError);
});

test("step numbering", () => {
  const input = [{ id: "b", createdAt: 1, style: "letter" as const }, { id: "a", createdAt: 1, style: "number" as const }];
  assert.deepEqual(numberSteps(input), [{ id: "a", label: "1" }, { id: "b", label: "B" }]);
  assert.equal(input[0]!.id, "b");
  assert.deepEqual(
    numberSteps([{ id: "x", createdAt: 1, style: "number" }, { id: "y", createdAt: 2, style: "letter", restart: true }]),
    [{ id: "x", label: "1" }, { id: "y", label: "A" }],
  );
  const many = Array.from({ length: 53 }, (_, i) => ({ id: "m" + i, createdAt: i, style: "letter" as const }));
  const labels = numberSteps(many).map((m) => m.label);
  assert.deepEqual([labels[25], labels[26], labels[51], labels[52]], ["Z", "AA", "AZ", "BA"]);
});

const c = [
  { id: "a", bytes: 50, capturedAt: 1, pinned: false },
  { id: "b", bytes: 50, capturedAt: 2, pinned: true },
  { id: "c", bytes: 50, capturedAt: 3, pinned: false },
];

test("pruning", () => {
  assert.deepEqual(pruneLibrary(c, { maxCount: 2 }, 10), { keep: ["c", "b"], remove: ["a"] });
  assert.deepEqual(pruneLibrary(c, { maxBytes: 10 }, 10), { keep: ["b"], remove: ["a", "c"] });
  assert.deepEqual(pruneLibrary(c, { maxAgeMs: 7 }, 10), { keep: ["c", "b"], remove: ["a"] });
  const t = ["y", "x", "z"].map((id) => ({ id, bytes: 1, capturedAt: 5, pinned: false }));
  assert.deepEqual(pruneLibrary(t, { maxCount: 2 }, 10), { keep: ["z", "y"], remove: ["x"] });
});
