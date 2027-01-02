export type Mark = "correct" | "present" | "absent";
export interface Row { word: string; marks: Mark[] }
export interface Result { puzzle: number; solved: boolean; guesses: number }

export function validateGuess(input: string, allowed: readonly string[], previous: readonly string[]):
  { ok: true; word: string } | { ok: false; reason: "characters" | "length" | "unknown" | "repeated" } {
  const raw = input.trim();
  if (!/^[a-zA-Z]*$/.test(raw)) return { ok: false, reason: "characters" };
  if (raw.length !== 5) return { ok: false, reason: "length" };
  const word = raw.toLowerCase();
  const has = (l: readonly string[]) => l.some((w) => w.toLowerCase() === word);
  if (!has(allowed)) return { ok: false, reason: "unknown" };
  if (has(previous)) return { ok: false, reason: "repeated" };
  return { ok: true, word };
}

export function checkHardMode(guess: string, history: readonly Row[]):
  null | { type: "position"; letter: string; position: number } | { type: "missing"; letter: string; required: number } {
  for (let i = 0; i < 5; i++) {
    for (const r of history) {
      if (r.marks[i] === "correct" && guess[i] !== r.word[i]) return { type: "position", letter: r.word[i]!, position: i + 1 };
    }
  }
  const need = new Map<string, number>();
  for (const r of history) {
    const c = new Map<string, number>();
    r.marks.forEach((m, i) => { if (m !== "absent") c.set(r.word[i]!, (c.get(r.word[i]!) ?? 0) + 1); });
    for (const [l, n] of c) need.set(l, Math.max(n, need.get(l) ?? 0));
  }
  for (const letter of [...need.keys()].sort()) {
    const required = need.get(letter)!;
    if (guess.split(letter).length - 1 < required) return { type: "missing", letter, required };
  }
  return null;
}

export function keyboardState(history: readonly Row[]): Record<string, Mark> {
  const rank = { absent: 0, present: 1, correct: 2 };
  const out: Record<string, Mark> = {};
  for (const r of history) r.marks.forEach((m, i) => {
    const l = r.word[i]!;
    const old = out[l];
    if (old === undefined || rank[m] > rank[old]) out[l] = m;
  });
  return out;
}

export function formatShare(game: { puzzleNumber: number; rows: readonly (readonly Mark[])[]; solved: boolean; hardMode: boolean; maxGuesses: number; highContrast: boolean }): string {
  const { rows, maxGuesses } = game;
  if (rows.length === 0 || rows.length > maxGuesses) throw new RangeError("bad row count");
  const sq = { correct: game.highContrast ? "🟧" : "🟩", present: game.highContrast ? "🟦" : "🟨", absent: "⬛" };
  const num = String(game.puzzleNumber).replace(/\B(?=(\d{3})+$)/g, ",");
  const header = `Lexigram ${num} ${game.solved ? rows.length : "X"}/${maxGuesses}${game.hardMode ? "*" : ""}`;
  return [header, "", ...rows.map((r) => r.map((m) => sq[m]).join(""))].join("\n");
}

export function summarizeResults(results: readonly Result[], maxGuesses: number) {
  const distribution: number[] = new Array(maxGuesses).fill(0);
  let won = 0, sum = 0;
  for (const r of results) {
    if (!r.solved) continue;
    if (!Number.isInteger(r.guesses) || r.guesses < 1 || r.guesses > maxGuesses) throw new RangeError("bad guesses");
    won++; sum += r.guesses; distribution[r.guesses - 1]!++;
  }
  const played = results.length;
  return {
    played, won,
    winPercent: played ? Math.round((won * 100) / played) : 0,
    distribution,
    averageGuesses: won ? Math.round((sum * 10) / won) / 10 : null,
  };
}

export function timeUntilNextPuzzle(nowMs: number, utcOffsetMinutes: number) {
  const day = 86_400_000;
  const local = nowMs + utcOffsetMinutes * 60_000;
  const total = Math.ceil((day - (((local % day) + day) % day)) / 1000);
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), seconds = total % 60;
  const text = [hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":");
  return { hours, minutes, seconds, text };
}

export function mergeResults(a: readonly Result[], b: readonly Result[]): Result[] {
  const best = new Map<number, Result>();
  for (const r of [...a, ...b]) {
    const o = best.get(r.puzzle);
    const better = !o || (r.solved !== o.solved ? r.solved : r.solved ? r.guesses < o.guesses : r.guesses > o.guesses);
    if (better) best.set(r.puzzle, { ...r });
  }
  return [...best.values()].sort((x, y) => x.puzzle - y.puzzle);
}
