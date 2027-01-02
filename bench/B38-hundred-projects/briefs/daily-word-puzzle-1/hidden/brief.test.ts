import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getDailyPuzzle, scoreGuess, validateGuess, checkHardMode,
  keyboardState, recordResult, activeStreak, shareText,
} from "../src/index.ts";

const words = ["apple", "berry", "cocoa"];
const C = "correct", P = "present", A = "absent";
const stats = (o = {}) => ({ played: 5, wins: 4, currentStreak: 2, maxStreak: 3, distribution: [0, 1, 2, 1, 0, 0], lastPuzzle: 10 as number | null, ...o });

test("daily puzzle numbering, cycling and errors", () => {
  assert.deepEqual(getDailyPuzzle(words, "2024-02-28", "2024-02-28"), { number: 1, answer: "apple" });
  assert.deepEqual(getDailyPuzzle(words, "2024-02-28", "2024-03-01"), { number: 3, answer: "cocoa" });
  assert.deepEqual(getDailyPuzzle(words, "2024-12-31", "2025-01-03"), { number: 4, answer: "apple" });
  assert.throws(() => getDailyPuzzle([], "2025-01-01", "2025-01-01"), RangeError);
  assert.throws(() => getDailyPuzzle(words, "2025-01-02", "2025-01-01"), RangeError);
  assert.throws(() => getDailyPuzzle(words, "2025-01-01", "2025-02-29"), RangeError);
  assert.throws(() => getDailyPuzzle(words, "2025-1-1", "2025-02-01"), RangeError);
});

test("scoring with repeated letters", () => {
  assert.deepEqual(scoreGuess("apple", "paper"), [P, P, C, P, A]);
  assert.deepEqual(scoreGuess("crane", "eerie"), [A, A, P, A, C]);
  assert.deepEqual(scoreGuess("abcde", "xaaxx"), [A, P, A, A, A]);
  assert.throws(() => scoreGuess("apple", "app"), RangeError);
});

test("guess validation", () => {
  assert.deepEqual(validateGuess("  CrAnE ", ["slate", "Crane"], 5), { ok: true, word: "crane" });
  assert.deepEqual(validateGuess("cr4n", ["crane"], 5), { ok: false, reason: "length" });
  assert.deepEqual(validateGuess("cr4ne", ["crane"], 5), { ok: false, reason: "characters" });
  assert.deepEqual(validateGuess("slate", ["crane"], 5), { ok: false, reason: "unknown" });
});

test("hard mode", () => {
  const prev = [{ guess: "crane", marks: [C, P, A, A, A] as any }];
  assert.deepEqual(checkHardMode(prev, "moist"), { ok: false, rule: "position", letter: "c", position: 1 });
  assert.deepEqual(checkHardMode(prev, "chirp"), { ok: true });
  assert.deepEqual(checkHardMode([], "moist"), { ok: true });
  const dup = [{ guess: "geese", marks: [A, C, P, A, A] as any }];
  assert.deepEqual(checkHardMode(dup, "terms"), { ok: false, rule: "contains", letter: "e", count: 2 });
  const two = [{ guess: "zebra", marks: [P, A, P, A, A] as any }, { guess: "cloth", marks: [A, A, A, A, C] as any }];
  assert.deepEqual(checkHardMode(two, "mound"), { ok: false, rule: "position", letter: "h", position: 5 });
  assert.deepEqual(checkHardMode(two, "mouth"), { ok: false, rule: "contains", letter: "b", count: 1 });
});

test("keyboard state", () => {
  assert.deepEqual(keyboardState([{ guess: "ab", marks: [C, P] }, { guess: "ab", marks: [A, A] }, { guess: "cd", marks: [A, A] }]), { a: C, b: P, c: A, d: A });
  assert.deepEqual(keyboardState([{ guess: "ab", marks: [A, P] }, { guess: "ab", marks: [P, C] }]), { a: P, b: C });
  assert.deepEqual(keyboardState([]), {});
});

test("recording results", () => {
  const input = stats();
  assert.deepEqual(recordResult(input, { puzzle: 11, won: true, guesses: 4 }),
    stats({ played: 6, wins: 5, currentStreak: 3, distribution: [0, 1, 2, 2, 0, 0], lastPuzzle: 11 }));
  assert.deepEqual(input, stats());
  assert.deepEqual(recordResult(stats(), { puzzle: 12, won: true, guesses: 1 }),
    stats({ played: 6, wins: 5, currentStreak: 1, distribution: [1, 1, 2, 1, 0, 0], lastPuzzle: 12 }));
  assert.deepEqual(recordResult(stats(), { puzzle: 11, won: false, guesses: 99 }),
    stats({ played: 6, currentStreak: 0, lastPuzzle: 11 }));
  assert.deepEqual(recordResult(stats({ currentStreak: 3 }), { puzzle: 11, won: true, guesses: 6 }),
    stats({ played: 6, wins: 5, currentStreak: 4, maxStreak: 4, distribution: [0, 1, 2, 1, 0, 1], lastPuzzle: 11 }));
  assert.deepEqual(recordResult(stats(), { puzzle: 10, won: true, guesses: 99 }), stats());
  assert.throws(() => recordResult(stats(), { puzzle: 9, won: true, guesses: 2 }), RangeError);
  assert.throws(() => recordResult(stats(), { puzzle: 11, won: true, guesses: 7 }), RangeError);
});

test("active streak", () => {
  assert.equal(activeStreak(stats(), 10), 2);
  assert.equal(activeStreak(stats(), 11), 2);
  assert.equal(activeStreak(stats(), 12), 0);
  assert.equal(activeStreak(stats({ lastPuzzle: null, currentStreak: 0 }), 1), 0);
});

test("share text", () => {
  assert.equal(shareText({ title: "Wordlet", puzzle: 42, maxGuesses: 6, hardMode: false, rows: [[A, P, A], [C, C, C]] }),
    "Wordlet 42 2/6\n\n⬛🟨⬛\n🟩🟩🟩");
  assert.equal(shareText({ title: "Wordlet", puzzle: 43, maxGuesses: 1, hardMode: true, rows: [[A, A, C]] }),
    "Wordlet 43 X/1*\n\n⬛⬛🟩");
});
