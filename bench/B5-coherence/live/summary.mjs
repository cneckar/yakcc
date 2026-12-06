// SPDX-License-Identifier: Apache-2.0
// B5 live: per-arm summary of three-turn conversations.

/** The share of `before`'s distinct non-blank lines that `after` still has (null on turn 1). */
export function keptShare(before, after) {
  if (before === null || after === null) return null;
  const lines = (s) =>
    new Set(
      s
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    );
  const b = lines(before);
  const a = lines(after);
  if (b.size === 0) return null;
  let k = 0;
  for (const l of b) if (a.has(l)) k++;
  return k / b.size;
}

const mean = (xs) => {
  const v = xs.filter((x) => x !== null && x !== undefined);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
};

/**
 * Per arm: pass rate by turn; conversations passing every turn; regressions (a turn fails after
 * the turn before it passed: B5's context collapse, measured by tests); dollars; how much of each
 * file a later turn kept; and the yakcc calls made after turn 1.
 */
export function summarizeLive(rows) {
  const out = {};
  for (const arm of [...new Set(rows.map((r) => r.arm))]) {
    const rs = rows.filter((r) => r.arm === arm);
    const n = rs.length;
    const k = Math.max(...rs.map((r) => r.turns.length));
    const allPass = rs.filter((r) => r.turns.every((t) => t.pass)).length;
    const dollars = rs.reduce((s, r) => s + r.dollars, 0);
    const later = rs.flatMap((r) => r.turns.slice(1));
    out[arm] = {
      n,
      passByTurn: Array.from(
        { length: k },
        (_, i) => rs.filter((r) => r.turns[i]?.pass).length / n,
      ),
      allTurnsPass: allPass / n,
      regressions: rs.reduce(
        (s, r) => s + r.turns.filter((t, i) => i > 0 && r.turns[i - 1].pass && !t.pass).length,
        0,
      ),
      meanDollars: dollars / n,
      dollarsPerFullPass: allPass ? dollars / allPass : null,
      dollarsByTurn: Array.from({ length: k }, (_, i) => mean(rs.map((r) => r.turns[i]?.dollars))),
      meanKeptLater: mean(later.map((t) => t.kept)),
      reusedTurn1: rs.filter((r) => r.turns[0]?.fetchedTarget).length / n,
      yakccCallsLater: mean(later.map((t) => t.yakccCalls)),
      hookFailures: rs.reduce((s, r) => s + r.turns.reduce((a, t) => a + t.hookFailures, 0), 0),
    };
  }
  return out;
}
