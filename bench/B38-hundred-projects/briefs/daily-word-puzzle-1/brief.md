# Core logic for a daily word puzzle game

Write the pure logic behind a daily word game in TypeScript. Create `src/index.ts` and export the functions below from it (other files under `src/` are fine). Use only the standard library. There is no UI, storage, network, clock or randomness: every function takes values and returns values, and must not modify its arguments.

## Shared types

```ts
type Mark = "correct" | "present" | "absent";
interface ScoredGuess { guess: string; marks: Mark[] }
interface Stats {
  played: number;
  wins: number;
  currentStreak: number;
  maxStreak: number;
  distribution: number[];     // distribution[i] = number of wins that took i + 1 guesses
  lastPuzzle: number | null;  // number of the most recently recorded puzzle
}
```

Except in `validateGuess`, words passed to functions are already lowercase `a`–`z`, and you need not check them.

## 1. `getDailyPuzzle(answers: string[], launchDate: string, date: string): { number: number; answer: string }`

Dates are calendar dates written `YYYY-MM-DD`. The puzzle number is 1 on `launchDate` and goes up by 1 each calendar day (as on the real calendar, including leap years; time zones and daylight saving play no part). Answers are taken from `answers` in order: puzzle 1 gets the first entry, and after the last entry the list starts again from the first.

Throw a `RangeError` if `answers` is empty, if either date is not exactly in the `YYYY-MM-DD` form or is not a real date (such as `2025-02-29`), or if `date` is earlier than `launchDate`.

## 2. `scoreGuess(answer: string, guess: string): Mark[]`

Returns one mark per letter of `guess`. A letter in the same position as in `answer` is `"correct"`. Any other letter is `"present"` if the answer still has an unmatched copy of that letter, otherwise `"absent"`. Each copy of a letter in the answer can account for only one letter of the guess: exact-position matches claim their copies first, then the remaining guess letters claim what is left from left to right.

Throw a `RangeError` if the two words differ in length.

## 3. `validateGuess(input: string, dictionary: string[], length: number)`

Returns `{ ok: true; word: string }` or `{ ok: false; reason: "length" | "characters" | "unknown" }`.

First remove leading and trailing whitespace from `input` and lowercase it. Then check, in this order, reporting only the first failure:

1. `"length"`: the result does not have exactly `length` characters;
2. `"characters"`: it contains anything other than the letters `a`–`z`;
3. `"unknown"`: it is not in `dictionary`. Dictionary entries may be in any letter case, and matching ignores case.

On success `word` is the trimmed, lowercased input.

## 4. `checkHardMode(previous: ScoredGuess[], guess: string)`

In hard mode a new guess must use the clues revealed so far. All words have the same length. Returns one of:

- `{ ok: true }`
- `{ ok: false; rule: "position"; letter: string; position: number }`
- `{ ok: false; rule: "contains"; letter: string; count: number }`

**Position rule:** every letter marked `"correct"` in any previous guess must be at the same position in the new guess. `position` is 1-based.

**Contains rule:** for each letter, the required count is the largest number of times that letter was marked `"correct"` or `"present"` (both together) within any single previous guess. The new guess must contain the letter at least that many times (counting all its occurrences, including those satisfying the position rule). `count` is that required count. `"absent"` marks impose no restriction.

The position rule takes priority: if any position is violated, report the violation with the lowest position (with that position's required letter), even if the contains rule is also broken. Otherwise, if several letters are short, report the alphabetically first one. With no previous guesses, any guess is ok.

## 5. `keyboardState(previous: ScoredGuess[]): Record<string, Mark>`

Gives the colour of each on-screen key: one property for every letter that appears in any previous guess (and no others). Its value is the best mark that letter has received anywhere, where `"correct"` beats `"present"`, which beats `"absent"`.

## 6. `recordResult(stats: Stats, result: { puzzle: number; won: boolean; guesses: number }): Stats`

Returns new statistics that include a finished game. `guesses` is the number of guesses used.

- `played` goes up by 1, and `lastPuzzle` becomes `result.puzzle`.
- On a win, `wins` goes up by 1 and `distribution[guesses - 1]` goes up by 1. The streak continues (`currentStreak + 1`) if the old `lastPuzzle` is exactly `result.puzzle - 1`; otherwise (first game ever, or one or more puzzles skipped) it becomes 1. A loss leaves `currentStreak` at 0, so a win the next day gives 1.
- On a loss, `currentStreak` becomes 0; `wins` and `distribution` do not change, and `guesses` is ignored.
- `maxStreak` is the larger of its old value and the new `currentStreak`.

If `result.puzzle` equals `stats.lastPuzzle`, the game was already recorded: return statistics equal to the input, whatever the rest of `result` says. Otherwise, throw a `RangeError` if `result.puzzle` is lower than `stats.lastPuzzle`, or if the game was won and `guesses` is not an integer from 1 to `distribution.length`.

## 7. `activeStreak(stats: Stats, todayPuzzle: number): number`

The streak to display today. It is `currentStreak` if `lastPuzzle` is `todayPuzzle` or `todayPuzzle - 1` (the player can still extend it), and 0 otherwise, including when `lastPuzzle` is `null`.

## 8. `shareText(options: { title: string; puzzle: number; rows: Mark[][]; maxGuesses: number; hardMode: boolean }): string`

Builds the spoiler-free text a player copies. The first line is `<title> <puzzle> <score>/<maxGuesses>`, where `score` is the number of rows if the last row is all `"correct"`, and `X` otherwise. In hard mode, `*` is appended directly to that line. Then comes one empty line, then one line per row, with no separators between squares: 🟩 (U+1F7E9) for correct, 🟨 (U+1F7E8) for present, ⬛ (U+2B1B) for absent. Lines are joined with `\n`, with no trailing newline. `rows` always holds at least one row.

## Examples

```ts
getDailyPuzzle(["apple", "berry", "cocoa"], "2024-02-28", "2024-03-01")
// { number: 3, answer: "cocoa" }
getDailyPuzzle(["apple", "berry", "cocoa"], "2024-12-31", "2025-01-03")
// { number: 4, answer: "apple" }

scoreGuess("apple", "paper")
// ["present", "present", "correct", "present", "absent"]
scoreGuess("abbey", "bobby")
// ["present", "absent", "correct", "absent", "correct"]

validateGuess("  CrAnE ", ["crane", "slate"], 5)   // { ok: true, word: "crane" }
validateGuess("cr4ne", ["crane"], 5)               // { ok: false, reason: "characters" }

checkHardMode([{ guess: "crane", marks: ["correct", "present", "absent", "absent", "absent"] }], "moist")
// { ok: false, rule: "position", letter: "c", position: 1 }
checkHardMode([{ guess: "crane", marks: ["correct", "present", "absent", "absent", "absent"] }], "cloud")
// { ok: false, rule: "contains", letter: "r", count: 1 }

keyboardState([{ guess: "paper", marks: ["present", "present", "correct", "present", "absent"] }])
// { p: "correct", a: "present", e: "present", r: "absent" }
keyboardState([])
// {}

recordResult(
  { played: 1, wins: 1, currentStreak: 1, maxStreak: 1, distribution: [0, 0, 1, 0, 0, 0], lastPuzzle: 10 },
  { puzzle: 11, won: true, guesses: 4 })
// { played: 2, wins: 2, currentStreak: 2, maxStreak: 2, distribution: [0, 0, 1, 1, 0, 0], lastPuzzle: 11 }
recordResult(
  { played: 2, wins: 2, currentStreak: 2, maxStreak: 2, distribution: [0, 0, 1, 1, 0, 0], lastPuzzle: 11 },
  { puzzle: 12, won: false, guesses: 6 })
// { played: 3, wins: 2, currentStreak: 0, maxStreak: 2, distribution: [0, 0, 1, 1, 0, 0], lastPuzzle: 12 }

// with stats.currentStreak = 5 and stats.lastPuzzle = 20
activeStreak(stats, 21)   // 5
activeStreak(stats, 22)   // 0

shareText({ title: "Wordlet", puzzle: 42, maxGuesses: 6, hardMode: false,
  rows: [["absent", "present", "absent"], ["correct", "correct", "correct"]] })
// "Wordlet 42 2/6\n\n⬛🟨⬛\n🟩🟩🟩"
shareText({ title: "Wordlet", puzzle: 43, maxGuesses: 1, hardMode: true, rows: [["absent", "absent", "correct"]] })
// "Wordlet 43 X/1*\n\n⬛⬛🟩"
```
