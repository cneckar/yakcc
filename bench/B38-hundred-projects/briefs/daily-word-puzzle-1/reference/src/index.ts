export type Mark = "correct" | "present" | "absent";
export interface ScoredGuess { guess: string; marks: Mark[] }
export interface Stats {
  played: number; wins: number; currentStreak: number; maxStreak: number;
  distribution: number[]; lastPuzzle: number | null;
}

function day(s: string): number {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(s + "T00:00:00Z") : NaN;
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw new RangeError("bad date");
  return t / 86_400_000;
}

export function getDailyPuzzle(answers: string[], launchDate: string, date: string) {
  const diff = day(date) - day(launchDate);
  if (answers.length === 0 || diff < 0) throw new RangeError("no puzzle");
  return { number: diff + 1, answer: answers[diff % answers.length]! };
}

export function scoreGuess(answer: string, guess: string): Mark[] {
  if (answer.length !== guess.length) throw new RangeError("length mismatch");
  const left: Record<string, number> = {};
  [...answer].forEach((c, i) => { if (guess[i] !== c) left[c] = (left[c] ?? 0) + 1; });
  return [...guess].map((c, i): Mark => {
    if (answer[i] === c) return "correct";
    if ((left[c] ?? 0) > 0) { left[c]!--; return "present"; }
    return "absent";
  });
}

export function validateGuess(input: string, dictionary: string[], length: number) {
  const word = input.trim().toLowerCase();
  const fail = (reason: "length" | "characters" | "unknown") => ({ ok: false as const, reason });
  if (word.length !== length) return fail("length");
  if (!/^[a-z]*$/.test(word)) return fail("characters");
  if (!dictionary.some((d) => d.toLowerCase() === word)) return fail("unknown");
  return { ok: true as const, word };
}

export function checkHardMode(previous: ScoredGuess[], guess: string) {
  const fixed: string[] = [];
  const need: Record<string, number> = {};
  for (const p of previous) {
    const here: Record<string, number> = {};
    p.marks.forEach((m, i) => {
      const c = p.guess[i]!;
      if (m === "correct") fixed[i] = c;
      if (m !== "absent") here[c] = (here[c] ?? 0) + 1;
    });
    for (const [c, n] of Object.entries(here)) need[c] = Math.max(need[c] ?? 0, n);
  }
  for (let i = 0; i < fixed.length; i++) {
    const letter = fixed[i];
    if (letter && guess[i] !== letter) return { ok: false as const, rule: "position" as const, letter, position: i + 1 };
  }
  for (const letter of Object.keys(need).sort()) {
    const count = need[letter]!;
    if (guess.split(letter).length - 1 < count) return { ok: false as const, rule: "contains" as const, letter, count };
  }
  return { ok: true as const };
}

export function keyboardState(previous: ScoredGuess[]): Record<string, Mark> {
  const rank = { absent: 0, present: 1, correct: 2 };
  const out: Record<string, Mark> = {};
  for (const p of previous) p.marks.forEach((m, i) => {
    const c = p.guess[i]!;
    const old = out[c];
    if (!old || rank[m] > rank[old]) out[c] = m;
  });
  return out;
}

export function recordResult(stats: Stats, result: { puzzle: number; won: boolean; guesses: number }): Stats {
  const { puzzle, won, guesses } = result;
  const distribution = [...stats.distribution];
  const last = stats.lastPuzzle;
  if (puzzle === last) return { ...stats, distribution };
  if (last !== null && puzzle < last) throw new RangeError("old puzzle");
  if (won) {
    if (!Number.isInteger(guesses) || guesses < 1 || guesses > distribution.length) throw new RangeError("bad guesses");
    distribution[guesses - 1]!++;
  }
  const currentStreak = !won ? 0 : last === puzzle - 1 ? stats.currentStreak + 1 : 1;
  return {
    played: stats.played + 1, wins: stats.wins + (won ? 1 : 0), currentStreak,
    maxStreak: Math.max(stats.maxStreak, currentStreak), distribution, lastPuzzle: puzzle,
  };
}

export function activeStreak(stats: Stats, todayPuzzle: number): number {
  const l = stats.lastPuzzle;
  return l === todayPuzzle || l === todayPuzzle - 1 ? stats.currentStreak : 0;
}

export function shareText(o: { title: string; puzzle: number; rows: Mark[][]; maxGuesses: number; hardMode: boolean }): string {
  const square = { correct: "🟩", present: "🟨", absent: "⬛" };
  const won = o.rows.at(-1)!.every((m) => m === "correct");
  const head = `${o.title} ${o.puzzle} ${won ? o.rows.length : "X"}/${o.maxGuesses}${o.hardMode ? "*" : ""}`;
  return [head, "", ...o.rows.map((r) => r.map((m) => square[m]).join(""))].join("\n");
}
