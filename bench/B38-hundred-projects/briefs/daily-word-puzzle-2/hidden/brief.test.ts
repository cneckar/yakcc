import { test } from "node:test";
import assert from "node:assert/strict";
import { validateGuess, checkHardMode, keyboardState, formatShare, summarizeResults, timeUntilNextPuzzle, mergeResults } from "../src/index.ts";
import type { Mark, Row, Result } from "../src/index.ts";

const M = (s: string) => [...s].map((c) => ({ c: "correct", p: "present", a: "absent" })[c] as Mark);
const row = (word: string, s: string): Row => ({ word, marks: M(s) });
const R = (puzzle: number, solved: boolean, guesses: number): Result => ({ puzzle, solved, guesses });
const share = { puzzleNumber: 1234, rows: [M("apaaa"), M("ccccc")], solved: true, hardMode: false, maxGuesses: 6, highContrast: false };

test("validateGuess", () => {
  assert.deepEqual(validateGuess("  CrAnE ", ["Crane"], []), { ok: true, word: "crane" });
  assert.deepEqual(validateGuess("cr4", ["crane"], []), { ok: false, reason: "characters" });
  assert.deepEqual(validateGuess("", ["crane"], []), { ok: false, reason: "length" });
  assert.deepEqual(validateGuess("cranes", ["cranes"], []), { ok: false, reason: "length" });
  assert.deepEqual(validateGuess("slate", ["crane"], ["slate"]), { ok: false, reason: "unknown" });
  assert.deepEqual(validateGuess("crane", ["crane"], ["CRANE"]), { ok: false, reason: "repeated" });
});

test("checkHardMode positions", () => {
  const h = [row("crane", "capaa")];
  assert.deepEqual(checkHardMode("pasta", h), { type: "position", letter: "c", position: 1 });
  assert.deepEqual(checkHardMode("xxxxx", [row("abcde", "aaaac"), row("fghij", "acaaa")]), { type: "position", letter: "g", position: 2 });
  assert.equal(checkHardMode("coats", h), null);
});

test("checkHardMode counts", () => {
  assert.deepEqual(checkHardMode("cloth", [row("crane", "capaa")]), { type: "missing", letter: "a", required: 1 });
  assert.deepEqual(checkHardMode("bonus", [row("geese", "appaa")]), { type: "missing", letter: "e", required: 2 });
  assert.equal(checkHardMode("bread", [row("exxxx", "paaaa"), row("xxexx", "aapaa")]), null);
  assert.deepEqual(checkHardMode("bbbbb", [row("zaxxx", "ppaaa")]), { type: "missing", letter: "a", required: 1 });
  assert.equal(checkHardMode("crane", [row("crane", "paaaa")]), null);
  assert.equal(checkHardMode("sassy", [row("sxxxx", "aaaaa")]), null);
});

test("keyboardState", () => {
  assert.deepEqual(keyboardState([]), {});
  assert.deepEqual(keyboardState([row("geese", "acpaa")]), { g: "absent", e: "correct", s: "absent" });
  assert.deepEqual(keyboardState([row("abxxx", "pcaaa"), row("abyyy", "capaa")]), { a: "correct", b: "correct", x: "absent", y: "present" });
});

test("formatShare", () => {
  assert.equal(formatShare(share), "Lexigram 1,234 2/6\n\n⬛🟨⬛⬛⬛\n🟩🟩🟩🟩🟩");
  assert.equal(formatShare({ ...share, puzzleNumber: 7, rows: [M("cpaaa")], solved: false, hardMode: true, maxGuesses: 1, highContrast: true }), "Lexigram 7 X/1*\n\n🟧🟦⬛⬛⬛");
  assert.equal(formatShare({ ...share, puzzleNumber: 1234567 }).split("\n")[0], "Lexigram 1,234,567 2/6");
  assert.equal(formatShare({ ...share, puzzleNumber: 999 }).split("\n")[0], "Lexigram 999 2/6");
  assert.throws(() => formatShare({ ...share, rows: [] }), RangeError);
  assert.throws(() => formatShare({ ...share, maxGuesses: 1 }), RangeError);
});

test("summarizeResults", () => {
  assert.deepEqual(summarizeResults([R(1, true, 3), R(2, true, 4), R(3, false, 99)], 6),
    { played: 3, won: 2, winPercent: 67, distribution: [0, 0, 1, 1, 0, 0], averageGuesses: 3.5 });
  assert.deepEqual(summarizeResults([], 4), { played: 0, won: 0, winPercent: 0, distribution: [0, 0, 0, 0], averageGuesses: null });
  const s = summarizeResults([R(1, true, 2), R(2, true, 2), R(3, true, 2), R(4, true, 3)], 6);
  assert.equal(s.averageGuesses, 2.3);
  assert.equal(summarizeResults([R(1, true, 1), ...[2, 3, 4, 5, 6, 7, 8].map((n) => R(n, false, 6))], 6).winPercent, 13);
  assert.throws(() => summarizeResults([R(1, true, 7)], 6), RangeError);
  assert.throws(() => summarizeResults([R(1, true, 0)], 6), RangeError);
  assert.throws(() => summarizeResults([R(1, true, 2.5)], 6), RangeError);
});

test("timeUntilNextPuzzle", () => {
  assert.deepEqual(timeUntilNextPuzzle(0, 0), { hours: 24, minutes: 0, seconds: 0, text: "24:00:00" });
  assert.equal(timeUntilNextPuzzle(3_600_000, 90).text, "21:30:00");
  assert.equal(timeUntilNextPuzzle(0, -60).text, "01:00:00");
  assert.equal(timeUntilNextPuzzle(86_399_500, 0).text, "00:00:01");
  assert.equal(timeUntilNextPuzzle(86_400_005, 0).text, "24:00:00");
});

test("mergeResults", () => {
  assert.deepEqual(mergeResults([R(9, false, 2)], [R(9, false, 4)]), [R(9, false, 4)]);
  assert.deepEqual(mergeResults([R(10, true, 3), R(10, true, 5), R(2, true, 1)], []), [R(2, true, 1), R(10, true, 3)]);
  const a = [R(3, true, 4), R(1, false, 1)];
  assert.deepEqual(mergeResults(a, [R(3, false, 6)]), [R(1, false, 1), R(3, true, 4)]);
  assert.deepEqual(a, [R(3, true, 4), R(1, false, 1)]);
});
