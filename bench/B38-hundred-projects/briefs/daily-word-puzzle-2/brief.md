# Daily word puzzle: rules, sharing and statistics

Implement the logic below in TypeScript in `src/index.ts` (you may add other files under `src/`). Use only the standard library. Every function is pure: it takes values, returns values, and does not modify its arguments.

## Shared types

```ts
export type Mark = "correct" | "present" | "absent";
export interface Row { word: string; marks: Mark[] }   // an already-scored guess
export interface Result { puzzle: number; solved: boolean; guesses: number }
```

A `Row` has a 5-letter lowercase `word` and 5 `marks`, one per letter, in order. `correct` means right letter in the right place, `present` means the letter is in the answer elsewhere, and `absent` means this occurrence is not matched. Scoring guesses is not part of this task. A `Result` is the outcome of one day's puzzle.

## 1. Accepting typed input

`validateGuess(input: string, allowed: readonly string[], previous: readonly string[]): { ok: true; word: string } | { ok: false; reason: "characters" | "length" | "unknown" | "repeated" }`

Surrounding whitespace is removed from `input` and it is compared without regard to case (entries in `allowed` and `previous` may be in any case). The checks run in this order, and the first failure is reported:

1. `characters`: it contains anything other than the letters a–z, in either case (after trimming).
2. `length`: it is not exactly 5 letters. Empty input fails here.
3. `unknown`: it is not in `allowed`.
4. `repeated`: it is already in `previous`.

On success `word` is the trimmed, lowercase guess.

Examples:
- `validateGuess("  CrAnE ", ["crane"], [])` → `{ ok: true, word: "crane" }`
- `validateGuess("cr4ne!", ["crane"], [])` → `{ ok: false, reason: "characters" }`

## 2. Hard mode

`checkHardMode(guess: string, history: readonly Row[]): null | { type: "position"; letter: string; position: number } | { type: "missing"; letter: string; required: number }`

`guess` is a 5-letter lowercase word. Returns `null` if it respects every revealed hint, otherwise one violation.

- **Positions** are checked first. Wherever any earlier row has a `correct` mark, the guess must have that letter in that place. Report the leftmost broken position, numbered from 1.
- **Letter counts** are checked next. For each letter, the required number is the largest number of `correct` plus `present` marks that letter received within any single row (counts are not added across rows). The guess must contain the letter at least that many times, anywhere. If several letters fall short, report the alphabetically first, with `required` being the required number.
- `absent` marks impose no restriction. A `present` letter may be reused in the same place.

Examples, with `h = [{ word: "crane", marks: ["correct","absent","present","absent","absent"] }]`:
- `checkHardMode("pasta", h)` → `{ type: "position", letter: "c", position: 1 }`
- `checkHardMode("cloth", h)` → `{ type: "missing", letter: "a", required: 1 }`
- `checkHardMode("coats", h)` → `null`

## 3. On-screen keyboard

`keyboardState(history: readonly Row[]): Record<string, Mark>`

Gives each guessed letter the best mark it has received in any position of any row, where `correct` beats `present`, which beats `absent`. Letters never guessed have no key in the object.

Examples:
- `keyboardState([])` → `{}`
- `keyboardState([{ word: "geese", marks: ["absent","correct","present","absent","absent"] }])` → `{ g: "absent", e: "correct", s: "absent" }`

## 4. Share text

`formatShare(game: { puzzleNumber: number; rows: readonly (readonly Mark[])[]; solved: boolean; hardMode: boolean; maxGuesses: number; highContrast: boolean }): string`

The text is a header line, one empty line, then one line per row of marks, joined with `\n`, with no trailing newline.

- Header: `Lexigram <number> <score>/<maxGuesses>`. The number (a non-negative integer) is written with a comma between each group of three digits (`999`, `1,000`, `1,234,567`). The score is the number of rows if solved, otherwise `X`. In hard mode a `*` follows `maxGuesses` directly.
- Squares, with nothing between them: `correct` is 🟩 (U+1F7E9), `present` is 🟨 (U+1F7E8), `absent` is ⬛ (U+2B1B, no variation selector). With `highContrast`, `correct` is 🟧 (U+1F7E7) and `present` is 🟦 (U+1F7E6).
- Throws `RangeError` if there are no rows or more rows than `maxGuesses`.

Examples:
- `formatShare({ puzzleNumber: 1234, rows: [["absent","present","absent","absent","absent"],["correct","correct","correct","correct","correct"]], solved: true, hardMode: false, maxGuesses: 6, highContrast: false })` → `"Lexigram 1,234 2/6\n\n⬛🟨⬛⬛⬛\n🟩🟩🟩🟩🟩"`
- `formatShare({ puzzleNumber: 7, rows: [["correct","present","absent","absent","absent"]], solved: false, hardMode: true, maxGuesses: 1, highContrast: true })` → `"Lexigram 7 X/1*\n\n🟧🟦⬛⬛⬛"`

## 5. Statistics

`summarizeResults(results: readonly Result[], maxGuesses: number): { played: number; won: number; winPercent: number; distribution: number[]; averageGuesses: number | null }`

Each entry in `results` is a different puzzle.

- `winPercent` is wins as a percentage of games played, rounded to the nearest integer (halves up); 0 if nothing was played.
- `distribution` has length `maxGuesses`; element `i` is the number of wins that took `i + 1` guesses.
- `averageGuesses` is the mean guesses over wins only, rounded to one decimal place (halves up), or `null` if there are no wins.
- Throws `RangeError` if a **solved** result has `guesses` that is not an integer from 1 to `maxGuesses`. The `guesses` of unsolved results is ignored.

Examples:
- `summarizeResults([{puzzle:1,solved:true,guesses:3},{puzzle:2,solved:true,guesses:4},{puzzle:3,solved:false,guesses:6}], 6)` → `{ played: 3, won: 2, winPercent: 67, distribution: [0,0,1,1,0,0], averageGuesses: 3.5 }`
- `summarizeResults([], 4)` → `{ played: 0, won: 0, winPercent: 0, distribution: [0,0,0,0], averageGuesses: null }`

## 6. Countdown to the next puzzle

`timeUntilNextPuzzle(nowMs: number, utcOffsetMinutes: number): { hours: number; minutes: number; seconds: number; text: string }`

A new puzzle starts at each local midnight. `nowMs` is a non-negative integer count of milliseconds since the Unix epoch (UTC); local time is UTC plus `utcOffsetMinutes` (may be negative). Returns the time remaining until the next local midnight strictly after now, with any fraction of a second rounded up. So exactly at midnight, or a few milliseconds after it, the answer is 24 hours. `text` is `HH:MM:SS`, each part padded to two digits.

Examples:
- `timeUntilNextPuzzle(0, 0)` → `{ hours: 24, minutes: 0, seconds: 0, text: "24:00:00" }`
- `timeUntilNextPuzzle(3600000, 90)` → `{ hours: 21, minutes: 30, seconds: 0, text: "21:30:00" }`

## 7. Merging histories from two devices

`mergeResults(a: readonly Result[], b: readonly Result[]): Result[]`

Returns one entry per puzzle number found in either list, sorted by puzzle number ascending. When there are several entries for a puzzle (across the lists or within one list), keep one:

- a solved entry beats an unsolved one;
- between solved entries, fewer guesses wins;
- between unsolved entries, more guesses wins.

Examples:
- `mergeResults([{puzzle:2,solved:false,guesses:6}], [{puzzle:1,solved:true,guesses:2},{puzzle:2,solved:true,guesses:5}])` → `[{puzzle:1,solved:true,guesses:2},{puzzle:2,solved:true,guesses:5}]`
- `mergeResults([{puzzle:9,solved:false,guesses:2}], [{puzzle:9,solved:false,guesses:4}])` → `[{puzzle:9,solved:false,guesses:4}]`
